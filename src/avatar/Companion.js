import { extractActions, localReply } from './ChatBrain.js';

/**
 * 对话编排：LLM 流式回复 → 逐句朗读（口型）→ 动作标记驱动身体
 *
 * 会话过程中：
 *   - 用户发消息：点头回应
 *   - 回复开始：说话口型由 Speech 驱动
 *   - 回复带 [wave] / [nod] ... 或命中关键词：播放对应动作，结束后回到待机
 */
const GESTURE_DURATION = {
  wave: 2400,
  nod: 1500,
  shake: 1700,
  bow: 2800,
  clap: 2000,
  point: 2400,
  think: 2600,
  shrug: 2000,
  dance: 3200,
  sit: 3000,
  jump: 1800,
  walk: 2400,
  run: 2000,
};

const TAG_RE = /[\[【(](wave|nod|shake|bow|clap|point|think|shrug|dance|idle|walk|run|sit|jump)[\]】)]/gi;

/**
 * 判断用户这句话是不是在要求角色做身体动作。
 * 命中后不再播固定动作，而是让 DeepSeek 现场生成动作参数。
 */
const MOTION_INTENT_RE = /(握手|握个手|握一下手|握握手|握一握|伸手|跟我握|和我握|蹲下|蹲下来|蹲一下|蹲一蹲|蹲着|半蹲|下蹲|蹲低|转个圈|转一个圈|转一圈|转两圈|转两个圈|转几圈|转半圈|绕个圈|绕一圈|原地转|转一下|转圈|转身|转过身|背过身|转个身|旋转|比心|比个心|比个小心心|爱心|拥抱|抱抱|抱一下|抱住|鞠躬|鞠个躬|弯腰|弯个腰|行礼|敬礼|敬个礼|招手|招招手|挥手|挥挥手|挥个手|挥一下手|打个招呼|鼓掌|拍拍手|拍手|击掌|碰拳|点头|点个头|摇头|摇个头|伸懒腰|伸个懒腰|懒腰|跳个舞|跳支舞|跳段舞|跳舞|舞一段|跳一段|蹦一下|跳一下|蹦一蹦|走两步|走过来|向前走|后退|退后|坐下|坐下来|坐好|叉腰|捂脸|卖萌|亲亲|飞吻|亲一下|举起双手|举起手|把手举起来|手举起来|举起来|双手举起|张开手|张开双臂|抬起手|抬起手臂|抬手|指向|指一下|指一指|指着我|摊手|耸肩|耸个肩|摸头|比耶|剪刀手|握拳|做个动作|做个姿势|摆个姿势|摆个pose|来一段|表演|展示一下)/i;

export function detectMotionIntent(text) {
  const m = String(text || '').match(MOTION_INTENT_RE);
  return m ? m[0] : null;
}

/** 本地必成动作：转圈 / 转身直接走 MotionDirector.play，不依赖 LLM */
export function detectLocalMotion(text) {
  const t = String(text || '');
  if (!t) return null;
  if (/(转身|转过身|转个身|背过身|转过去)/.test(t) && !/圈/.test(t)) return 'turnAround';
  if (/(转|绕|旋).{0,4}(圈|一圈|一个圈|两圈|半圈)/.test(t) || /原地转/.test(t) || /旋转/.test(t)) {
    return 'spin';
  }
  return null;
}

function stripTags(text) {
  return String(text || '')
    .replace(TAG_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** 流式展示时，把尚未闭合的 [tag 隐藏掉，避免闪出半截标记 */
function visibleText(raw, done) {
  let t = stripTags(raw);
  if (!done) {
    const open = t.lastIndexOf('[');
    if (open >= 0 && t.indexOf(']', open) < 0) t = t.slice(0, open);
    const openZh = t.lastIndexOf('【');
    if (openZh >= 0 && t.indexOf('】', openZh) < 0) t = t.slice(0, openZh);
  }
  return t.trim();
}

export class Companion {
  constructor({ brain, speech, player, teacher, ai }) {
    this.brain = brain;
    this.speech = speech;
    this.player = player;
    this.teacher = teacher;
    this.ai = ai || null;

    this.thinking = false;
    this._gestureTimer = 0;
    this._spoken = 0;
    this._suppressFixed = false;
    this._motionToken = 0;

    // UI 回调
    this.onUser = null;
    this.onAssistantStart = null;
    this.onAssistantDelta = null;
    this.onAssistantDone = null;
    this.onError = null;
    this.onStatus = null;
    this.onMotionStart = null;
    this.onMotionDone = null;
    this.onMotionError = null;
  }

  /** AI 动作编排是否正在播放 */
  get aiRunning() {
    return !!this.ai?.statusInfo?.().running;
  }

  async send(text) {
    const input = String(text || '').trim();
    if (!input) return '';
    if (this.thinking) throw new Error('上一条还在回复中，稍等一下');

    if (this.teacher.active) {
      this.teacher.stop();
      this.player.play('idle', { fade: 0.3 });
    }

    this.onUser?.(input);
    this.thinking = true;
    this.onStatus?.('thinking');

    // 用户让她做动作：优先本地必成动作（转圈/转身），其余交给 DeepSeek 生成参数
    const wantsMotion = detectMotionIntent(input);
    this._suppressFixed = !!wantsMotion;

    if (wantsMotion) {
      const localId = detectLocalMotion(input);
      if (!(localId && this._startLocalMotion(input, localId))) {
        this._startAiMotion(input);
      }
    } else {
      // 收到消息先点个头
      this._nod();
    }

    let acc = '';
    this._spoken = 0;
    this._explicitAction = false;
    this.onAssistantStart?.();

    try {
      if (!this.brain.configured) {
        // 未配置 LLM：用本地兜底，保证对话/口型/动作链路完整
        acc = localReply(input);
        await new Promise((r) => setTimeout(r, 260));
        this.onAssistantDelta?.(visibleText(acc, false), acc, false);
        this._feedSpeech(acc, true);
        if (!this._explicitAction) this.applyHeuristicGesture(acc);
        this.onAssistantDone?.(visibleText(acc, true));
        return acc;
      }

      await this.brain.send(input, {
        onDelta: (delta, full) => {
          acc = full;
          this.onAssistantDelta?.(visibleText(acc, false), acc, false);
          this._feedSpeech(acc, false);
        },
      });

      this.onAssistantDelta?.(visibleText(acc, true), acc, true);
      this._feedSpeech(acc, true);
      if (!this._explicitAction) this.applyHeuristicGesture(acc);
      this.onAssistantDone?.(visibleText(acc, true));
      return acc;
    } catch (err) {
      this.onError?.(err);
      this.onAssistantDone?.(visibleText(acc, true));
      throw err;
    } finally {
      this.thinking = false;
      this._suppressFixed = false;
      this.onStatus?.('ready');
    }
  }

  /** 本地预设动作：直接给参数并播放，必定成功，不经过 LLM */
  _startLocalMotion(input, id) {
    if (!this.ai?.play) return false;
    const token = ++this._motionToken;
    try {
      this.onMotionStart?.(input, { local: true });
      const plan = this.ai.play(id);
      if (plan) plan.source = 'local';
      if (token === this._motionToken) this.onMotionDone?.(plan);
      return true;
    } catch (err) {
      this.onMotionError?.(err);
      return false;
    }
  }

  /** 让 DeepSeek 现场生成动作参数并执行（与聊天回复并行） */
  _startAiMotion(input) {
    if (!this.ai) return;
    const token = ++this._motionToken;
    if (this.aiRunning) this.ai.stop();

    this.onMotionStart?.(input);
    this.ai.perform(input, { speak: false })
      .then((plan) => {
        if (token !== this._motionToken) return;
        this.onMotionDone?.(plan);
      })
      .catch((err) => {
        if (token !== this._motionToken) return;
        this.onMotionError?.(err);
      });
  }

  /** 把新生成的完整句子送进 TTS，同时提取动作标记 */
  _feedSpeech(raw, flush) {
    const pending = raw.slice(this._spoken);
    const punctRe = /[。！？!?…\n；;]/g;
    let last = -1;
    let match;
    while ((match = punctRe.exec(pending))) last = match.index;

    if (!flush && last < 0) return;

    const cut = last < 0 ? pending.length : last + 1;
    const chunk = pending.slice(0, cut);
    this._spoken += cut;
    if (!chunk.trim()) return;

    this._collectActions(chunk);
    const spoken = stripTags(chunk).replace(/\s+/g, ' ').trim();
    if (spoken) this.speech.speak(spoken);
  }

  _collectActions(chunk) {
    const matches = [...String(chunk || '').matchAll(TAG_RE)];
    for (const m of matches) {
      const id = m[1].toLowerCase();
      if (id && GESTURE_DURATION[id] !== undefined) {
        this._explicitAction = true;
        this.playGesture(id);
        break;
      }
    }
  }

  playGesture(id) {
    if (!GESTURE_DURATION[id]) return;
    if (this.teacher.active) return;
    // 本轮正在做 AI 编排的动作时，不要让固定动作叠加上去
    if (this._suppressFixed || this.aiRunning) return;
    this.player.play(id, { fade: 0.3 });

    clearTimeout(this._gestureTimer);
    this._gestureTimer = setTimeout(() => {
      if (this.teacher.active) return;
      if (this.player.currentId === id) this.player.play('idle', { fade: 0.5 });
    }, GESTURE_DURATION[id]);
  }

  _nod() {
    if (this.teacher.active) return;
    if (this._suppressFixed || this.aiRunning) return;
    this.player.play('nod', { fade: 0.25 });
    clearTimeout(this._gestureTimer);
    this._gestureTimer = setTimeout(() => {
      if (this.teacher.active) return;
      if (this.player.currentId === 'nod') this.player.play('idle', { fade: 0.4 });
    }, GESTURE_DURATION.nod);
  }

  /** 回复结束：若没有显式标记，按关键词兜底补一个动作 */
  applyHeuristicGesture(rawText) {
    const { actions } = extractActions(rawText);
    if (actions.length) this.playGesture(actions[0]);
  }

  stopSpeech() {
    this.speech.stop();
    return this;
  }

  abort() {
    this.brain.abort?.();
    this.speech.stop();
  }

  reset() {
    this.brain.resetHistory?.();
    this.speech.stop();
    return this;
  }

  status() {
    return {
      thinking: this.thinking,
      speaking: this.speech?.speaking || false,
      configured: !!this.brain.configured,
    };
  }
}
