/**
 * 对话大脑：OpenAI 兼容的 Chat Completions 客户端（流式）
 *
 * 默认走 vite 的 /llm 代理（避免浏览器 CORS），也可以填任意兼容地址：
 *   DeepSeek / OpenAI / Moonshot / 本地 Ollama ...
 *
 * 配置只保存在本机 localStorage，不会上传到别处。
 */
const STORAGE_KEY = 'avatar.llm';

export const LLM_PRESETS = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek V4.1 Flash',
    baseURL: '/llm/v1',
    model: 'deepseek-flash',
    apiKey: 'sk-1b4efcf485894f09b049a941ed13aadd',
  },
  { id: 'deepseek-proxy', label: 'DeepSeek 代理', baseURL: '/llm/v1', model: 'deepseek-flash' },
  { id: 'deepseek', label: 'DeepSeek 直连', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'ollama', label: '本地 Ollama', baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
];

export const DEFAULT_SYSTEM_PROMPT = `你是「小岚」，一个住在屏幕里的虚拟女孩，正在通过摄像头和用户面对面聊天。
规则：
1. 用中文口语回答，自然、亲切，控制在 1~3 句话，方便直接朗读。
2. 不要使用 Markdown、列表、括号说明，不要解释自己。
3. 可以在句首插入一个动作标记来配合说话，例如 [wave] [nod] [shake] [bow] [clap] [point] [think] [shrug] [dance]，每次最多一个，没有必要时不加。
4. 如果用户问你是否看得见他，就结合摄像头里人脸的位置回应。
5. 用户让你做身体动作（握手、蹲下、转圈、比心、鞠躬等）时，身体会由动作系统单独完成，你只要自然答应或配合说话，绝对不要说「我做不到」「没法蹲」这类拒绝。`;

// 旧版人设提示词：已保存过设置的浏览器会自动迁移到新版
const LEGACY_SYSTEM_PROMPTS = [
  `你是「小岚」，一个住在屏幕里的虚拟女孩，正在通过摄像头和用户面对面聊天。
规则：
1. 用中文口语回答，自然、亲切，控制在 1~3 句话，方便直接朗读。
2. 不要使用 Markdown、列表、括号说明，不要解释自己。
3. 可以在句首插入一个动作标记来配合说话，例如 [wave] [nod] [shake] [bow] [clap] [point] [think] [shrug] [dance]，每次最多一个，没有必要时不加。
4. 如果用户问你是否看得见他，就结合摄像头里人脸的位置回应。`,
];

const DEFAULTS = {
  baseURL: '/llm/v1',
  model: 'deepseek-flash',
  apiKey: 'sk-1b4efcf485894f09b049a941ed13aadd',
  temperature: 0.8,
  system: DEFAULT_SYSTEM_PROMPT,
};

// 界面上展示的是「DeepSeek V4.1 Flash」，接口只认 id `deepseek-flash`，
// 这里统一把常见的展示名/旧名归一化成 API 认可的模型 id。
const MODEL_ALIASES = {
  'deepseek v4.1 flash': 'deepseek-flash',
  'deepseek-v4.1-flash': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek flash': 'deepseek-flash',
  'v4.1 flash': 'deepseek-flash',
  'deepseek v4.1 pro': 'deepseek-v4-pro',
  'deepseek-v4.1-pro': 'deepseek-v4-pro',
  'deepseek v4 pro': 'deepseek-v4-pro',
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
};

export function normalizeModel(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  return MODEL_ALIASES[raw.toLowerCase()] || raw;
}

function loadConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    saved.model = normalizeModel(saved.model);
    if (!saved.model) {
      saved.model = DEFAULTS.model;
      if (!saved.apiKey) saved.apiKey = DEFAULTS.apiKey;
    }
    // 使用 DeepSeek 端点却把 Key 清空的旧配置，补回内置 Key，避免一直 401/未配置
    if (!saved.apiKey && (!saved.baseURL || /deepseek|\/llm/.test(saved.baseURL))) {
      saved.apiKey = DEFAULTS.apiKey;
    }
    // 旧版人设提示词自动升级（自定义过的不动）
    if (saved.system && LEGACY_SYSTEM_PROMPTS.includes(saved.system)) {
      saved.system = DEFAULTS.system;
    }
    return { ...DEFAULTS, ...saved };
  } catch {
    return { ...DEFAULTS };
  }
}

export class ChatBrain {
  constructor(options = {}) {
    this.config = { ...DEFAULTS, ...loadConfig(), ...(options.config || {}) };
    this.maxHistory = options.maxHistory ?? 16;
    this.messages = [{ role: 'system', content: this.config.system }];
    this.abortController = null;
  }

  get configured() {
    if (this.config.apiKey) return true;
    // 只有本机地址（如 Ollama）允许不填 key；/llm 代理背后仍是需要鉴权的云端接口
    return /^https?:\/\/(localhost|127\.0\.0\.1)/.test(this.config.baseURL);
  }

  setConfig(partial = {}) {
    this.config = { ...this.config, ...partial };
    if (partial.model != null) this.config.model = normalizeModel(partial.model) || DEFAULTS.model;
    this.messages[0] = { role: 'system', content: this.config.system };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
    } catch { /* ignore */ }
    return this;
  }

  resetHistory() {
    this.messages = [{ role: 'system', content: this.config.system }];
    return this;
  }

  _endpoint() {
    return `${this.config.baseURL.replace(/\/+$/, '')}/chat/completions`;
  }

  _trimHistory() {
    if (this.messages.length <= this.maxHistory + 1) return;
    const system = this.messages[0];
    const rest = this.messages.slice(1).slice(-this.maxHistory);
    // 保证第一条不是 assistant 的孤立回复
    while (rest.length && rest[0].role === 'assistant') rest.shift();
    this.messages = [system, ...rest];
  }

  /**
   * 发送一条用户消息，流式回调 onDelta(deltaText, fullText)
   * 返回完整回复文本
   */
  async send(text, { onDelta, signal } = {}) {
    if (!this.configured) {
      throw new Error('还没有填写 API Key（可在「设置」里配置）');
    }

    this.messages.push({ role: 'user', content: text });
    this._trimHistory();

    const headers = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;

    const body = {
      model: this.config.model,
      messages: this.messages,
      stream: true,
      temperature: Number(this.config.temperature) || 0.8,
    };

    this.abortController = new AbortController();
    const abort = () => this.abortController?.abort();
    signal?.addEventListener?.('abort', abort, { once: true });

    let res;
    try {
      res = await fetch(this._endpoint(), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: this.abortController.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error('已取消');
      throw new Error(`网络请求失败：${err.message}（检查接口地址 / 代理 / 网络）`);
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      let msg = detail;
      try {
        const json = JSON.parse(detail);
        msg = json.error?.message || json.message || detail;
      } catch { /* ignore */ }
      throw new Error(`接口 ${res.status}：${String(msg).slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    let full = '';

    if (!contentType.includes('text/event-stream') || !res.body) {
      // 某些兼容接口即使 stream:true 也返回整包 JSON
      const json = await res.json().catch(() => null);
      full = json?.choices?.[0]?.message?.content || '';
      if (full) onDelta?.(full, full);
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try {
            const json = JSON.parse(data);
            const delta = json.choices?.[0]?.delta?.content || '';
            if (delta) {
              full += delta;
              onDelta?.(delta, full);
            }
          } catch { /* 忽略心跳/半包 */ }
        }
      }
    }

    if (full) {
      this.messages.push({ role: 'assistant', content: full });
      this._trimHistory();
    }
    return full;
  }

  /**
   * 一次性请求 JSON（不进入对话历史），用于动作编排等结构化任务。
   * 返回 { data, raw }
   */
  async requestJSON({ system = '', user = '', temperature = 0.6, maxTokens = 3000, timeout = 60000 } = {}) {
    if (!this.configured) {
      throw new Error('还没有填写 API Key（可在「设置」里配置）');
    }

    const headers = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;

    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: String(user || '') });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetch(this._endpoint(), {
        method: 'POST',
        headers,
        signal: ctrl.signal,
        body: JSON.stringify({
          model: this.config.model,
          messages,
          stream: false,
          temperature,
          max_tokens: maxTokens,
        }),
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error('编排请求超时，稍后再试');
      throw new Error(`网络请求失败：${err.message}（检查接口地址 / 代理 / 网络）`);
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      let msg = detail;
      try {
        const json = JSON.parse(detail);
        msg = json.error?.message || json.message || detail;
      } catch { /* ignore */ }
      throw new Error(`接口 ${res.status}：${String(msg).slice(0, 300)}`);
    }

    const json = await res.json().catch(() => null);
    const content = json?.choices?.[0]?.message?.content || '';
    const data = parseJSONLoose(content);
    if (!data) {
      throw new Error(`模型返回的不是合法 JSON：${content.slice(0, 160) || '空响应'}`);
    }
    return { data, raw: content };
  }

  abort() {
    this.abortController?.abort();
    this.abortController = null;
  }

  status() {
    return {
      configured: this.configured,
      baseURL: this.config.baseURL,
      model: this.config.model,
      hasKey: !!this.config.apiKey,
      messages: Math.max(0, this.messages.length - 1),
    };
  }
}

/* ---------------- JSON 提取（LLM 常带 Markdown 围栏） ---------------- */

export function parseJSONLoose(text) {
  let s = String(text || '').trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const body = s.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch { /* 尝试容错 */ }
  try {
    return JSON.parse(body.replace(/,\s*([}\]])/g, '$1'));
  } catch {
    return null;
  }
}

/* ---------------- 动作标记解析 / 关键词兜底 ---------------- */

const ACTION_IDS = ['idle', 'walk', 'run', 'wave', 'bow', 'nod', 'shake', 'dance', 'sit', 'jump', 'clap', 'point', 'shrug', 'think'];

const KEYWORD_ACTIONS = [
  { re: /(你好|嗨|hello|hi|早上好|晚上好|再见|拜拜|挥手)/i, action: 'wave' },
  { re: /(谢谢|感谢|辛苦)/, action: 'bow' },
  { re: /(是|对|没错|好的|可以|嗯嗯|正确)/, action: 'nod' },
  { re: /(不|不对|没有|不是|别)/, action: 'shake' },
  { re: /(鼓掌|棒|厉害|太棒|加油)/, action: 'clap' },
  { re: /(看|那边|这边|指|那个|这个)/, action: 'point' },
  { re: /(不知道|无奈|随便|都行)/, action: 'shrug' },
  { re: /(想|思考|让我想想|考虑)/, action: 'think' },
  { re: /(跳舞|唱歌|表演|来一段)/, action: 'dance' },
];

/**
 * 从回复里抽出 [action] 标记，返回 { text, actions }
 * 记号形如 [wave] / 【nod】/ (clap)
 */
export function extractActions(raw) {
  const actions = [];
  const text = String(raw || '').replace(/[\[【(]([a-zA-Z]+)[\]】)]/g, (m, name) => {
    const id = name.toLowerCase();
    if (ACTION_IDS.includes(id)) {
      actions.push(id);
      return '';
    }
    return m;
  }).replace(/\s{2,}/g, ' ').trim();

  if (!actions.length) {
    for (const rule of KEYWORD_ACTIONS) {
      if (rule.re.test(text)) {
        actions.push(rule.action);
        break;
      }
    }
  }
  return { text, actions };
}

/** 没配置 API Key 时的本地兜底回复，保证对话 UI 立刻可用 */
export function localReply(input) {
  const t = String(input || '').trim();
  if (!t) return '[nod] 我在听，你说吧。';
  if (/(你好|嗨|hello|hi)/i.test(t)) return '[wave] 你好呀，我在看着你呢，摄像头里能看到你。';
  if (/(你|您)能(看到|看见)|看得见|摄像头/.test(t)) return '[nod] 能呀，我能通过摄像头看到你，你一动我就跟着看过去。';
  if (/(叫什么|名字|你是谁)/.test(t)) return '我叫小岚，是住在这个屏幕里的虚拟助手。';
  if (/(再见|拜拜|走了)/.test(t)) return '[wave] 那先这样啦，下次再聊！';
  if (/(跳舞|唱|表演)/.test(t)) return '[dance] 好呀，那我给你来一段！';
  if (/(谢谢|感谢)/.test(t)) return '[bow] 不客气，能帮上忙就好。';
  if (/(几点了|时间)/.test(t)) {
    return `现在是 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}。`;
  }
  if (/(\?|？|吗|呢)$/.test(t)) return '[think] 这个问题挺有意思，让我想想……不过我现在还没有接入大模型，配好 API Key 我就能好好回答啦。';
  return '[nod] 嗯，我听到了。现在我还没接入大模型，去「设置」里填上 API Key，我就能更聪明地和你聊了。';
}
