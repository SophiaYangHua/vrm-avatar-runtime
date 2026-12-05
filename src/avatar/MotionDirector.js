import { HAND_PRESETS } from './HandPoses.js';

/**
 * MotionDirector：让 LLM（DeepSeek）输出「关键帧参数」来驱动身体，
 * 而不是只在固定动作库里挑一个。
 *
 * LLM 只负责写参数（骨骼角度 / 手型 / 根位移 / 表情），
 * 这里负责校验、插值、落到 AvatarRig + FaceDriver 上。
 *
 * 语义化参数（比裸欧拉角好写、也不容易左右镜像写反）：
 *   armL/armR.raise   0=自然垂下，60=侧平举，90+=举高
 *   armL/armR.forward 水平面前伸：90=指向正前方（握手/指人用 75~90）
 *   armL/armR.swing   手臂垂下时的前后摆（走路摆臂）
 *   armL/armR.elbow   屈肘（20=自然微屈）
 *   body.headYaw 等   相对自然站姿的增量（度）
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(v, 0, 1);

/** 角度差走最短路径：360° 与 0° 视为同一朝向，插值时不会倒着转回去 */
function shortestAngleDelta(from, to) {
  let d = (to - from) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

const EASINGS = {
  linear: (t) => t,
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2),
  outCubic: (t) => 1 - (1 - t) ** 3,
  inCubic: (t) => t * t * t,
  outBack: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
  },
};

const NUM_KEYS = [
  'raiseL', 'forwardL', 'swingL', 'elbowL', 'twistL',
  'raiseR', 'forwardR', 'swingR', 'elbowR', 'twistR',
  'hipsPitch', 'hipsYaw', 'hipsRoll',
  'spinePitch', 'spineYaw', 'spineRoll',
  'chestPitch', 'chestYaw', 'chestRoll',
  'neckPitch', 'neckYaw',
  'headPitch', 'headYaw', 'headRoll',
  'legForwardL', 'kneeL', 'legForwardR', 'kneeR',
  'rootX', 'rootY', 'rootZ', 'rootYaw',
];

/** 这些是角度通道，插值走最短路径，避免 360°→0° 时倒着转回去 */
const YAW_KEYS = new Set(['hipsYaw', 'spineYaw', 'chestYaw', 'neckYaw', 'headYaw', 'rootYaw']);

const DEFAULTS = {
  raiseL: 0, forwardL: 0, swingL: 0, elbowL: 20, twistL: 0,
  raiseR: 0, forwardR: 0, swingR: 0, elbowR: 20, twistR: 0,
  hipsPitch: 0, hipsYaw: 0, hipsRoll: 0,
  spinePitch: 0, spineYaw: 0, spineRoll: 0,
  chestPitch: 0, chestYaw: 0, chestRoll: 0,
  neckPitch: 0, neckYaw: 0,
  headPitch: 0, headYaw: 0, headRoll: 0,
  legForwardL: 0, kneeL: 0, legForwardR: 0, kneeR: 0,
  rootX: 0, rootY: 0, rootZ: 0, rootYaw: 0,
};

const LIMITS = {
  raiseL: [0, 120], raiseR: [0, 120],
  forwardL: [0, 100], forwardR: [0, 100],
  swingL: [-60, 60], swingR: [-60, 60],
  elbowL: [0, 140], elbowR: [0, 140],
  twistL: [-45, 45], twistR: [-45, 45],
  hipsPitch: [-30, 30], hipsYaw: [-40, 40], hipsRoll: [-25, 25],
  spinePitch: [-35, 35], spineYaw: [-35, 35], spineRoll: [-30, 30],
  chestPitch: [-30, 30], chestYaw: [-30, 30], chestRoll: [-30, 30],
  neckPitch: [-30, 30], neckYaw: [-40, 40],
  headPitch: [-40, 40], headYaw: [-55, 55], headRoll: [-30, 30],
  legForwardL: [-35, 60], legForwardR: [-35, 60],
  kneeL: [0, 100], kneeR: [0, 100],
  rootX: [-1, 1], rootY: [-0.5, 0.5], rootZ: [-1, 1],
  // 整体原地转身：0~360 一圈，负值反向转；允许两圈
  rootYaw: [-720, 720],
};

const MANAGED_BONES = [
  'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
];

function normalizeHand(name) {
  const id = String(name || '').trim();
  return Object.prototype.hasOwnProperty.call(HAND_PRESETS, id) ? id : 'relax';
}

/* ---------------- 给 LLM 的编舞提示词 ---------------- */

export const MOTION_SYSTEM_PROMPT = `你是三维虚拟人的动作编舞器。只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。

角色：VRM 女孩，面朝 -Z（正对镜头），Y 轴向上，角度单位是度。
基准姿势：双臂自然垂在身侧（raise=0），肘部微屈（elbow=20）。

JSON 结构：
{"say":"配合动作的一句中文短台词，可为空","hold":false,"frames":[
  {"duration":1.0,"ease":"inOutSine",
   "body":{"spinePitch":-4,"headPitch":-6,"headYaw":10},
   "armL":{"raise":20,"forward":5,"elbow":35,"twist":0,"hand":"relax"},
   "armR":{"raise":70,"forward":10,"elbow":60,"twist":0,"hand":"open"},
   "legL":{"forward":0,"knee":0},
   "legR":{"forward":0,"knee":0},
   "root":{"x":0,"y":0,"z":0},
   "face":{"mouthSmileLeft":0.6,"mouthSmileRight":0.6}}
]}

参数说明：
- duration：过渡到该帧目标姿势所需秒数，0.2~6；ease 可选 linear/inOutSine/inOutQuad/outCubic/inCubic/outBack。
- 没写的字段保持上一帧的值，所以一次只写需要动的部位。
- body（相对自然站姿的增量）：hipsPitch/hipsYaw/hipsRoll、spinePitch/spineYaw/spineRoll、chestPitch/chestYaw/chestRoll、neckPitch/neckYaw、headPitch/headYaw/headRoll。spinePitch 负值=身体前倾，headPitch 负值=低头，headYaw 正值=头转向角色自己左侧。
- armL / armR：raise 0=自然垂下，60=侧平举，90 以上=举高（上限 120）；forward 0=不向前，90=在水平面指向正前方（握手、指人用 raise 50~60 配合 forward 75~90）；swing -60~60=手臂垂下时的前后摆；elbow 0~140 屈肘（前伸时 10~30）；twist -40~40 前臂拧转；hand 取 relax/open/fist/grip/point/thumbsUp。
- legL / legR：forward 正值=腿向前迈（-30~60），knee 0~100 屈膝。
- root：整体位移（米），x 正值=向角色右侧，y 正值=向上，z 正值=向后退；root.yaw 是整体原地转身角度（度，正值=向左/逆时针），用来做转身、转圈。
- face：ARKit 表情权重 0~1，可用 mouthSmileLeft/mouthSmileRight/jawOpen/browInnerUp/browDownLeft/browDownRight/eyeSquintLeft/eyeSquintRight/mouthFrownLeft/mouthFrownRight/mouthPucker/cheekPuff/noseSneerLeft/noseSneerRight。
- 某一帧写 "reset":true 表示回到完全自然的站姿。

规则：
1. 2~20 帧，动作连贯；第一帧用 0.3~0.6 秒做准备工作。
2. 手臂不要插进裙摆：大幅前伸时 raise 要同时增大，避免 raise<10 且 forward>40 停留。
3. 挥手典型参数：armR raise 65~80、elbow 55~75、twist 小幅变化，重复 2~3 个来回。
4. 说话时给 face 加一点 mouthSmile 和 jawOpen。
5. 常见动作示例：
   - 握手：armR raise 58、forward 82、elbow 16、hand open，body.spinePitch -5，root.z -0.12 向镜头靠近，保持 1.2 秒再收回。
   - 蹲下：root.y -0.2，legL/legR forward 55~60、knee 85~100，body.spinePitch -12、headPitch 6（抬头看镜头），手臂 raise 15、forward 10。
   - 转圈 / 转个圈 / 转一圈：必须分多帧递增 root.yaw，每帧跨度不超过 120°，例如 0→90→180→270→360（每段 0.5~0.7 秒、ease linear），同时手臂 raise 15~25 微微张开保持平衡。不要用 body.hipsYaw 转圈。
   - 转半圈看背后：root.yaw 从 0 到 180 保持 0.6 秒，再回到 360（等价于 0）。
   - 起立 / 回到自然：一帧写 "reset":true。
6. 只输出 JSON 对象本身。`;

/* ---------------- 本地必成动作 ----------------
 * 少数语义明确的动作（转圈、转身）不依赖 LLM，直接给关键帧，
 * 保证「叫她转个圈」一定转得起来。
 */

const PLAYBOOK = {
  // 原地转一整圈：手臂微微张开保持平衡
  spin: {
    say: '',
    hold: false,
    frames: [
      {
        duration: 0.25,
        ease: 'inOutSine',
        armL: { raise: 16, forward: 6, elbow: 30 },
        armR: { raise: 16, forward: 6, elbow: 30 },
      },
      { duration: 0.55, ease: 'linear', root: { yaw: 90 } },
      { duration: 0.55, ease: 'linear', root: { yaw: 180 } },
      { duration: 0.55, ease: 'linear', root: { yaw: 270 } },
      { duration: 0.55, ease: 'linear', root: { yaw: 360 } },
      {
        duration: 0.35,
        ease: 'outCubic',
        root: { yaw: 360 },
        armL: { raise: 0, forward: 0, elbow: 20 },
        armR: { raise: 0, forward: 0, elbow: 20 },
      },
    ],
  },
  // 转身看背后，停一下再转回来
  turnAround: {
    say: '',
    hold: false,
    frames: [
      {
        duration: 0.25,
        ease: 'inOutSine',
        armL: { raise: 12, forward: 4, elbow: 26 },
        armR: { raise: 12, forward: 4, elbow: 26 },
      },
      { duration: 0.7, ease: 'inOutSine', root: { yaw: 180 } },
      { duration: 0.45, ease: 'linear', root: { yaw: 180 } },
      { duration: 0.7, ease: 'inOutSine', root: { yaw: 360 } },
    ],
  },
};

/* ---------------- 导演 ---------------- */

export class MotionDirector {
  constructor({ rig, face, speech, player, teacher, brain, onStatus, onSay } = {}) {
    this.rig = rig;
    this.face = face;
    this.speech = speech;
    this.player = player;
    this.teacher = teacher;
    this.brain = brain;
    this.onStatus = onStatus || null;
    this.onSay = onSay || null;

    this.state = { ...DEFAULTS, handL: 'relax', handR: 'relax' };
    this.faceState = {};
    this.frames = [];
    this.index = 0;
    this.elapsed = 0;
    this.running = false;
    this.status = 'idle';
    this.plan = null;
    this._seg = null;

    this._faceUsed = new Set();
    this._handCache = { left: null, right: null };
  }

  /** 一句自然语言 → DeepSeek 生成关键帧参数 → 直接播放，返回生成的 plan */
  async perform(instruction, opts = {}) {
    const text = String(instruction || '').trim();
    if (!text) throw new Error('先写一句动作描述');
    if (!this.brain?.requestJSON) throw new Error('LLM 还没接入');
    const { data } = await this.brain.requestJSON({
      system: MOTION_SYSTEM_PROMPT,
      user: text,
      temperature: opts.temperature ?? 0.6,
      maxTokens: 3000,
    });
    return this.apply(data, { speak: opts.speak !== false });
  }

  /** 直接执行本地预设动作（转圈 / 转身），不走 LLM，毫秒级响应 */
  play(id, opts = {}) {
    const preset = PLAYBOOK[id];
    if (!preset) throw new Error(`没有这个本地动作：${id}`);
    const plan = JSON.parse(JSON.stringify(preset));
    return this.apply(plan, opts);
  }

  /** 直接执行一份关键帧参数（也供代码控制台调用） */
  apply(plan, opts = {}) {
    if (!plan || !Array.isArray(plan.frames) || !plan.frames.length) {
      throw new Error('动作帧为空，无法执行（需要 { frames: [...] }）');
    }

    if (this.teacher?.active) this.teacher.stop();
    this.player?.play?.('idle', { fade: 0.25 });

    this._clearFace();
    this.faceState = {};
    this.state = { ...DEFAULTS, handL: 'relax', handR: 'relax' };
    this._handCache = { left: null, right: null };

    const frames = [];
    for (const raw of plan.frames.slice(0, 24)) {
      if (!raw || typeof raw !== 'object') continue;
      frames.push({ ...raw, duration: clamp(Number(raw.duration) || 0.8, 0.2, 6) });
    }
    if (!frames.length) throw new Error('动作帧为空，无法执行');

    const hold = !!plan.hold;
    if (!hold) {
      // 结束后自动回到自然站姿
      frames.push({ duration: 0.9, ease: 'inOutSine', reset: true, cleanup: true });
    }

    this.frames = frames;
    this.index = 0;
    this.elapsed = 0;
    this.running = true;
    this.status = 'running';
    const say = typeof plan.say === 'string' ? plan.say.trim() : '';
    this.plan = { say, hold, frames };

    this._begin(frames[0]);
    this._apply();

    if (say) {
      this.onSay?.(say);
      if (opts.speak !== false) this.speech?.speak?.(say, { interrupt: true });
    }
    this._emit();
    return this.plan;
  }

  update(dt) {
    if (!this.running || !this._seg) return;
    this.elapsed += dt;

    let seg = this._seg;
    while (seg && this.elapsed >= seg.duration) {
      this.elapsed -= seg.duration;
      for (const k of NUM_KEYS) this.state[k] = seg.target[k];
      this.state.handL = seg.target.handL;
      this.state.handR = seg.target.handR;
      this.faceState = { ...seg.targetFace };
      this._setHandsFrom(this.state);
      this.index += 1;

      if (this.index >= this.frames.length) {
        this._finish();
        return;
      }
      this._begin(this.frames[this.index]);
      seg = this._seg;
    }

    const p = clamp01(this.elapsed / seg.duration);
    const e = seg.ease(p);
    for (const k of NUM_KEYS) {
      const d = YAW_KEYS.has(k)
        ? shortestAngleDelta(seg.from[k], seg.target[k])
        : seg.target[k] - seg.from[k];
      this.state[k] = seg.from[k] + d * e;
    }
    const keys = new Set([...Object.keys(seg.fromFace), ...Object.keys(seg.targetFace)]);
    for (const k of keys) {
      const a = seg.fromFace[k] || 0;
      const b = seg.targetFace[k] || 0;
      this.faceState[k] = a + (b - a) * e;
    }
    this._apply();
  }

  stop({ cleanup = true } = {}) {
    this.running = false;
    this.status = 'idle';
    this._seg = null;
    if (cleanup) this._cleanup();
    this._emit();
    return this;
  }

  statusInfo() {
    return {
      status: this.status,
      running: this.running,
      index: this.index,
      total: this.frames.length,
      say: this.plan?.say || '',
      hold: !!this.plan?.hold,
    };
  }

  /* ---------------- 内部 ---------------- */

  _emit() {
    this.onStatus?.(this.statusInfo());
  }

  _begin(frame) {
    const from = {};
    for (const k of NUM_KEYS) from[k] = this.state[k];
    from.handL = this.state.handL;
    from.handR = this.state.handR;

    const target = this._targetFromFrame(frame, from);
    const fromFace = { ...this.faceState };
    const targetFace = this._faceFromFrame(frame, fromFace);

    this._seg = {
      duration: frame.duration,
      ease: EASINGS[frame.ease] || EASINGS.inOutSine,
      from,
      target,
      fromFace,
      targetFace,
      frame,
    };
    this._setHandsFrom(target);
  }

  _targetFromFrame(frame, base) {
    const t = { ...base };

    if (frame.reset) {
      for (const k of NUM_KEYS) t[k] = DEFAULTS[k];
      t.handL = 'relax';
      t.handR = 'relax';
    }

    if (frame.body && typeof frame.body === 'object') {
      for (const [k, v] of Object.entries(frame.body)) {
        if (k in DEFAULTS && Number.isFinite(Number(v))) t[k] = Number(v);
      }
    }

    for (const side of ['L', 'R']) {
      const arm = frame[`arm${side}`] || frame[side === 'L' ? 'leftArm' : 'rightArm'];
      if (arm && typeof arm === 'object') {
        const map = {
          raise: `raise${side}`,
          forward: `forward${side}`,
          swing: `swing${side}`,
          elbow: `elbow${side}`,
          twist: `twist${side}`,
        };
        for (const [k, key] of Object.entries(map)) {
          if (Number.isFinite(Number(arm[k]))) t[key] = Number(arm[k]);
        }
        if (arm.hand) t[`hand${side}`] = normalizeHand(arm.hand);
      }
      if (frame[`hand${side}`]) t[`hand${side}`] = normalizeHand(frame[`hand${side}`]);

      const leg = frame[`leg${side}`] || frame[side === 'L' ? 'leftLeg' : 'rightLeg'];
      if (leg && typeof leg === 'object') {
        if (Number.isFinite(Number(leg.forward))) t[`legForward${side}`] = Number(leg.forward);
        if (Number.isFinite(Number(leg.knee))) t[`knee${side}`] = Number(leg.knee);
      }
    }

    if (frame.root && typeof frame.root === 'object') {
      for (const axis of ['x', 'y', 'z']) {
        const v = Number(frame.root[axis]);
        if (Number.isFinite(v)) t[`root${axis.toUpperCase()}`] = v;
      }
      const yaw = Number(frame.root.yaw);
      if (Number.isFinite(yaw)) t.rootYaw = yaw;
    }

    for (const k of NUM_KEYS) {
      const lim = LIMITS[k];
      if (lim) t[k] = clamp(t[k], lim[0], lim[1]);
    }
    return t;
  }

  _faceFromFrame(frame, base) {
    if (frame.reset) return {};
    if (!frame.face || typeof frame.face !== 'object') return { ...base };
    const out = { ...base };
    for (const [k, v] of Object.entries(frame.face)) {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = clamp01(n);
    }
    return out;
  }

  _apply() {
    const s = this.state;
    this.rig.setPose({
      leftUpperArm: { x: s.swingL, y: -s.forwardL, z: -s.raiseL },
      rightUpperArm: { x: s.swingR, y: s.forwardR, z: s.raiseR },
      leftLowerArm: { x: s.twistL, y: 20 - s.elbowL, z: 0 },
      rightLowerArm: { x: s.twistR, y: s.elbowR - 20, z: 0 },
      hips: { x: s.hipsPitch, y: s.hipsYaw + s.rootYaw, z: s.hipsRoll },
      spine: { x: s.spinePitch, y: s.spineYaw, z: s.spineRoll },
      chest: { x: s.chestPitch, y: s.chestYaw, z: s.chestRoll },
      neck: { x: s.neckPitch, y: s.neckYaw, z: 0 },
      head: { x: s.headPitch, y: s.headYaw, z: s.headRoll },
      leftUpperLeg: { x: s.legForwardL, y: 0, z: 0 },
      rightUpperLeg: { x: s.legForwardR, y: 0, z: 0 },
      leftLowerLeg: { x: -s.kneeL, y: 0, z: 0 },
      rightLowerLeg: { x: -s.kneeR, y: 0, z: 0 },
    });
    this.rig.setRoot({ x: s.rootX, y: s.rootY, z: s.rootZ });

    this._setHandsFrom(s);

    for (const [k, v] of Object.entries(this.faceState)) {
      this.face.setARKit({ [k]: v });
      this._faceUsed.add(k);
    }
  }

  _setHandsFrom(s) {
    if (this._handCache.left !== s.handL) {
      this.rig.setHand('left', s.handL);
      this._handCache.left = s.handL;
    }
    if (this._handCache.right !== s.handR) {
      this.rig.setHand('right', s.handR);
      this._handCache.right = s.handR;
    }
  }

  _finish() {
    this.running = false;
    const last = this.frames[this.frames.length - 1];
    if (last?.cleanup) {
      this._cleanup();
      this.status = 'idle';
    } else {
      this.status = 'hold';
      this._apply();
    }
    this._emit();
  }

  _cleanup() {
    this.rig.setRoot({ x: 0, y: 0, z: 0 });
    for (const bone of MANAGED_BONES) {
      this.rig.setBone(bone, { x: 0, y: 0, z: 0 });
    }
    this.rig.clearHands();
    this._handCache = { left: null, right: null };
    this._clearFace();
    this.faceState = {};
    this.state = { ...DEFAULTS, handL: 'relax', handR: 'relax' };
  }

  _clearFace() {
    if (!this._faceUsed.size) return;
    const dict = {};
    for (const k of this._faceUsed) dict[k] = 0;
    this.face.setARKit(dict);
    this._faceUsed.clear();
  }
}
