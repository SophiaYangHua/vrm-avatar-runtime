/**
 * 语音朗读 + 口型同步
 *
 * 优先使用微软神经语音（Edge Read Aloud）：由 vite 的 /tts 接口合成 MP3，
 * 浏览器直接播放，音色自然（默认「晓晓 · 甜美少女」）。
 * 合成失败时自动回退到浏览器内置 speechSynthesis，保证不会「没声音」。
 *
 * 口型按真实音频播放进度（audio.currentTime / duration）推进，
 * 与声音严格对齐；回退路径则按字数估算时长推进。
 */
const VOICE_KEY = 'avatar.tts.voiceId';
const VISEME_CYCLE = ['A', 'O', 'E', 'I', 'U'];
const PUNCT_RE = /[，。！？、,.!?;:…—\n\r]/;
const VOWEL_MAP = { a: 'A', o: 'O', e: 'E', i: 'I', u: 'U', v: 'U' };
const WEIGHT = { A: 1.0, O: 0.9, E: 0.82, I: 0.72, U: 0.82 };

/** 可用的神经音色（微软在线语音，需联网） */
export const NEURAL_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 甜美少女（推荐）', lang: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 温柔甜妹', lang: 'zh-CN' },
  { id: 'zh-CN-XiaoxuanNeural', name: '晓萱 · 活泼女孩', lang: 'zh-CN' },
  { id: 'zh-CN-XiaoniNeural', name: '晓妮 · 软萌少女', lang: 'zh-CN' },
  { id: 'zh-CN-XiaobeiNeural', name: '晓北 · 清亮女孩', lang: 'zh-CN' },
];
const DEFAULT_NEURAL = NEURAL_VOICES[0].id;

// 静态托管（GitHub Pages）没有 Node 后端，改用 Cloudflare Pages 上的微软语音代理
const REMOTE_TTS = 'https://vrm-tts.pages.dev';

function isNeuralId(id) {
  return NEURAL_VOICES.some((v) => v.id === id);
}

function pickViseme(ch) {
  const c = String(ch || '').toLowerCase();
  if (!c || c === ' ') return null;
  if (PUNCT_RE.test(ch)) return null;
  if (VOWEL_MAP[c]) return VOWEL_MAP[c];
  if (c === 'm' || c === 'b' || c === 'p') return 'CLOSE';
  // 汉字：用字符码做一个稳定的伪随机，口型在五个元音间自然变化
  let h = 2166136261;
  for (let i = 0; i < ch.length; i++) {
    h ^= ch.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return VISEME_CYCLE[(h >>> 0) % VISEME_CYCLE.length];
}

function stripForSpeech(text) {
  return String(text || '')
    .replace(/\[[a-zA-Z]+\]/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/[*#`>_~]/g, '')
    .trim();
}

export function splitSentences(text) {
  const clean = stripForSpeech(text).replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const parts = clean.match(/[^。！？!?…；;\n]+[。！？!?…；;\n]?/g) || [clean];
  const out = [];
  for (const part of parts) {
    const s = part.trim();
    if (!s) continue;
    // 太长的句子按逗号再切一刀，朗读节奏更自然
    if (s.length > 42) {
      out.push(...s.split(/[，,、]/).map((x) => x.trim()).filter(Boolean));
    } else {
      out.push(s);
    }
  }
  return out;
}

export class Speech {
  constructor({ face, lang = 'zh-CN', rate = 1.0, pitch = 1.0, endpoint = '/tts' } = {}) {
    this.face = face;
    this.lang = lang;
    this.rate = rate;
    this.pitch = pitch;
    this.endpoint = endpoint;

    this.supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
    this.neuralSupported = typeof window !== 'undefined' && typeof fetch === 'function' && typeof Audio !== 'undefined';
    this.neuralVoice = DEFAULT_NEURAL;
    this.neuralOk = this.neuralSupported;
    // 静态托管（GitHub Pages）没有 /tts 后端时，改用百度翻译的免费女声兜底
    this.baiduOk = this.neuralSupported;

    // 回退用的浏览器语音
    this.voice = null;
    this.voiceName = '';
    this._voices = [];
    this.lastError = '';
    this.engine = 'idle';

    this.queue = [];
    this.speaking = false;
    this.currentText = '';
    this.units = [];
    this.unitIndex = 0;
    this.unitElapsed = 0;
    this.estimate = 0;
    this.startedAt = 0;
    this.utterance = null;
    this._keepAlive = [];
    this._finished = true;
    this._watchdog = 0;
    this._nextTimer = 0;
    this._token = 0;
    this.audio = null;
    this._audioUrl = '';
    this._duration = 0;

    // 用 WebAudio 分析正在播放的 TTS 音频，让口型跟着真实声音走
    this._audioCtx = null;
    this._analyser = null;
    this._audioSrc = null;
    this._audioAnalysed = false;
    this._mouthLevel = 0;
    this._timeData = null;
    this._freqData = null;
    this._bins = { low: [1, 2], mid: [2, 3], high: [3, 4] };
    this._synthStart = 0;

    this._loadVoice();
    this._pickVoice();
  }

  _loadVoice() {
    try {
      const stored = localStorage.getItem(VOICE_KEY) || '';
      if (stored) {
        if (isNeuralId(stored)) this.neuralVoice = stored;
        else this.voiceName = stored; // 旧版本存的是系统语音名
      }
    } catch { /* ignore */ }
  }

  _pickVoice() {
    if (!this.supported) return;
    const pick = () => {
      const voices = window.speechSynthesis.getVoices?.() || [];
      this._voices = voices;
      if (!voices.length) return;
      if (this.voiceName && voices.some((v) => v.name === this.voiceName)) {
        this.voice = voices.find((v) => v.name === this.voiceName);
        return;
      }
      this.voice = voices.find((v) => /^zh([-_]CN)?/i.test(v.lang) && /Yaoyao|Huihui|Xiaoxiao|Xiaoyi/i.test(v.name))
        || voices.find((v) => /^zh/i.test(v.lang))
        || voices.find((v) => /Chinese|中文|普通话/i.test(v.name))
        || null;
      this.voiceName = this.voice?.name || '';
    };
    pick();
    try {
      window.speechSynthesis.addEventListener?.('voiceschanged', pick);
    } catch { /* ignore */ }
  }

  /** 可选音色：神经语音在前，浏览器内置语音在后 */
  listVoices() {
    const list = NEURAL_VOICES.map((v) => ({ id: v.id, name: v.name, lang: v.lang, engine: 'neural' }));
    if (this.supported) {
      for (const v of window.speechSynthesis.getVoices?.() || []) {
        list.push({ id: v.name, name: v.name, lang: v.lang, engine: 'system' });
      }
    }
    return list;
  }

  /** 当前音色显示名 */
  get voiceLabel() {
    if (this.neuralOk && isNeuralId(this.neuralVoice)) {
      return NEURAL_VOICES.find((v) => v.id === this.neuralVoice)?.name || this.neuralVoice;
    }
    return this.voiceName || '默认语音';
  }

  /** 手动指定音色并落盘，返回音色 id */
  setVoice(id) {
    if (!id) return this.voiceLabel;
    try {
      localStorage.setItem(VOICE_KEY, id);
    } catch { /* ignore */ }
    if (isNeuralId(id)) {
      this.neuralVoice = id;
      this.neuralOk = true;
    } else {
      this.voiceName = id;
      this.voice = (window.speechSynthesis?.getVoices?.() || []).find((v) => v.name === id) || this.voice;
    }
    return this.voiceLabel;
  }

  speak(text, { interrupt = false } = {}) {
    if (!this.face) return this;
    const sentences = splitSentences(text);
    if (!sentences.length) return this;
    if (interrupt) this.stop();
    this.queue.push(...sentences);
    this._kick();
    return this;
  }

  /**
   * 启动朗读。Chromium 在 cancel() 之后同一 tick 立刻 speak() 可能静默丢弃，
   * 所以引擎忙时延后一点点再开始。
   */
  _kick() {
    clearTimeout(this._nextTimer);
    this._nextTimer = 0;
    if (this.speaking) return this;
    const synth = this.supported ? window.speechSynthesis : null;
    const busy = !!synth && (synth.speaking || synth.pending);
    if (!busy) {
      this._next();
      return this;
    }
    this._nextTimer = setTimeout(() => {
      this._nextTimer = 0;
      if (!this.speaking) this._next();
    }, 260);
    return this;
  }

  /** 在用户点击的同步调用链里唤醒引擎（部分浏览器暂停时不会朗读） */
  resume() {
    // 音频分析用的 AudioContext 必须在用户手势里创建/恢复，
    // 否则处于 suspended 时接上 Analyser 会导致完全没声音。
    const ctx = this._ensureAudioContext();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (!this.supported) return this;
    try {
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    } catch { /* ignore */ }
    return this;
  }

  _ensureAudioContext() {
    if (this._audioCtx) return this._audioCtx;
    if (typeof window === 'undefined') return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      const ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.55;
      analyser.connect(ctx.destination);
      this._audioCtx = ctx;
      this._analyser = analyser;
      this._timeData = new Uint8Array(analyser.fftSize);
      this._freqData = new Uint8Array(analyser.frequencyBinCount);
      const binHz = ctx.sampleRate / analyser.fftSize;
      const idx = (hz) => Math.max(1, Math.min(analyser.frequencyBinCount - 1, Math.round(hz / binHz)));
      this._bins.low = [idx(70), idx(350)];
      this._bins.mid = [idx(350), idx(1100)];
      this._bins.high = [idx(1100), idx(3200)];
      return ctx;
    } catch {
      return null;
    }
  }

  _disconnectSource() {
    if (this._audioSrc) {
      try { this._audioSrc.disconnect(); } catch { /* ignore */ }
      this._audioSrc = null;
    }
    this._audioAnalysed = false;
    this._mouthLevel = 0;
  }

  _buildUnits(sentence) {
    const units = [];
    let charIndex = 0;
    for (const ch of sentence) {
      const viseme = pickViseme(ch);
      let dur = 0.075;
      if (/[\u4e00-\u9fa5]/.test(ch)) dur = 0.19;
      else if (/[a-zA-Z0-9]/.test(ch)) dur = 0.09;
      else if (/\s/.test(ch)) dur = 0.03;
      else dur = 0.08;
      units.push({ viseme, dur, charIndex });
      charIndex += ch.length;
    }
    return units;
  }

  _next() {
    const sentence = this.queue.shift();
    if (!sentence) {
      this.speaking = false;
      this.currentText = '';
      this.engine = 'idle';
      this.face?.setViseme(null, 0);
      return;
    }
    this._startSentence(sentence);
  }

  _startSentence(sentence) {
    this.speaking = true;
    this.currentText = sentence;
    this.units = this._buildUnits(sentence);
    this.unitIndex = 0;
    this.unitElapsed = 0;
    this.estimate = this.units.reduce((sum, u) => sum + u.dur, 0) || 0.5;
    this.startedAt = performance.now();
    this._synthStart = this.startedAt;
    this._finished = false;
    this.lastError = '';

    if (this.neuralOk) {
      this._startNeural(sentence);
      return;
    }
    this._startSystem(sentence);
  }

  /** 微软神经语音：先合成 MP3，再按真实音频进度驱动口型 */
  _startNeural(sentence) {
    const token = ++this._token;
    // 静态部署没有本地 /tts，改走 Cloudflare Pages 上的微软语音代理（同样是晓晓音色）
    const endpoint = this.endpoint === '/tts' && import.meta.env.PROD ? REMOTE_TTS : this.endpoint;
    const url = `${endpoint}?text=${encodeURIComponent(sentence)}&voice=${encodeURIComponent(this.neuralVoice)}&rate=${this.rate}`;
    this.engine = 'neural';

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`tts ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (token !== this._token || this._finished) return;
        if (blob.size < 400) throw new Error('empty audio');
        this._playBlob(blob, token);
      })
      .catch((err) => {
        if (token !== this._token || this._finished) return;
        this.lastError = err.message;
        // 本地 /tts 不存在（静态部署）时先换百度女声，仍然失败再回退系统语音
        if (this.baiduOk) {
          this._startBaidu(sentence, token);
          return;
        }
        this.neuralOk = false;
        this._startSystem(sentence, { fromFail: true });
      });
  }

  /**
   * 百度翻译的免费合成接口：audio 直接播放不受 CORS 限制。
   * 音色是标准中文女声，比系统 SAPI 自然；代价是不能接 Analyser，口型退回按文字估算。
   */
  _startBaidu(sentence, token) {
    this.engine = 'baidu';
    const text = sentence.slice(0, 180);
    const url = `https://fanyi.baidu.com/gettts?lan=zh&text=${encodeURIComponent(text)}&spd=5&source=web`;
    this._playCrossOrigin(url, token, () => {
      this.baiduOk = false;
      this._startSystem(sentence, { fromFail: true });
    });
  }

  _playBlob(blob, token) {
    this._releaseAudio();
    const url = URL.createObjectURL(blob);
    this._audioUrl = url;
    const audio = new Audio(url);
    audio.preload = 'auto';
    this._playAudio(audio, token, true, null);
  }

  /** 跨域音频源（百度 TTS）：不接 Analyser，否则 CORS 会让整段静音 */
  _playCrossOrigin(url, token, onFail) {
    this._releaseAudio();
    const audio = new Audio();
    audio.preload = 'auto';
    // 百度接口会按 Referer 拒绝外站请求，必须让浏览器不发送它
    audio.referrerPolicy = 'no-referrer';
    audio.src = url;
    this._playAudio(audio, token, false, onFail);
  }

  _playAudio(audio, token, analysable, onFail) {
    audio.volume = 1;

    // AudioContext 处于运行状态时才接分析节点：
    // 挂到 suspended 的上下文里会让整段音频静音，宁可退回按文字估算口型。
    const ctx = this._audioCtx;
    if (analysable && ctx && this._analyser && ctx.state === 'running') {
      try {
        this._audioSrc = ctx.createMediaElementSource(audio);
        this._audioSrc.connect(this._analyser);
        this._audioAnalysed = true;
      } catch {
        this._disconnectSource();
      }
    }

    const fail = (msg) => {
      if (token !== this._token) return;
      this.lastError = msg;
      this._releaseAudio();
      if (onFail) {
        onFail();
      } else {
        this.neuralOk = false;
        this._startSystem(this.currentText, { fromFail: true });
      }
    };

    audio.onloadedmetadata = () => {
      if (token !== this._token) return;
      this.startedAt = performance.now();
      this._duration = audio.duration || this.estimate;
    };
    audio.onended = () => {
      if (token === this._token) this._endSentence();
    };
    audio.onerror = () => fail('audio error');

    this.audio = audio;
    audio.play().catch((err) => fail(err.message || 'play blocked'));
  }

  _releaseAudio() {
    this._disconnectSource();
    if (this.audio) {
      try { this.audio.pause(); } catch { /* ignore */ }
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.onloadedmetadata = null;
      this.audio = null;
    }
    if (this._audioUrl) {
      try { URL.revokeObjectURL(this._audioUrl); } catch { /* ignore */ }
      this._audioUrl = '';
    }
    this._duration = 0;
  }

  /** 回退：浏览器内置 speechSynthesis */
  _startSystem(sentence, { fromFail = false } = {}) {
    this.engine = 'system';
    if (!this.supported) {
      this.engine = 'silent';
      this._watchdog = setTimeout(() => this._endSentence(), Math.max(900, this.estimate * 1000));
      return;
    }
    if (fromFail) {
      this.face?.setViseme(null, 0);
      this._resetMouth();
    }
    this.startedAt = performance.now();

    const utter = new SpeechSynthesisUtterance(sentence);
    utter.lang = this.lang;
    utter.rate = this.rate;
    utter.pitch = this.pitch;
    utter.volume = 1;
    if (!this.voice) {
      const voices = window.speechSynthesis.getVoices?.() || [];
      if (voices.length) {
        this._voices = voices;
        this.voice = voices.find((v) => /^zh/i.test(v.lang)) || null;
        this.voiceName = this.voice?.name || '';
      }
    }
    if (this.voice) utter.voice = this.voice;
    utter.onstart = () => { this.startedAt = performance.now(); };
    utter.onend = () => this._endSentence();
    utter.onerror = (event) => {
      this.lastError = event?.error || 'error';
      this._endSentence();
    };
    utter.onboundary = (event) => {
      if (typeof event.charIndex === 'number') this._seekToChar(event.charIndex);
    };
    // 保持引用，避免 Chromium 下 utterance 被提前回收导致静默不出声
    this.utterance = utter;
    this._keepAlive.push(utter);
    if (this._keepAlive.length > 4) this._keepAlive.shift();

    try {
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      // 清掉可能卡住的旧任务，否则新句子会被堵住
      if (window.speechSynthesis.speaking && fromFail) window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    } catch {
      this._watchdog = setTimeout(() => this._endSentence(), Math.max(900, this.estimate * 1000));
    }
  }

  _seekToChar(charIndex) {
    if (!this.units.length) return;
    let acc = 0;
    for (let i = 0; i < this.units.length; i++) {
      if (this.units[i].charIndex >= charIndex) {
        this.unitIndex = i;
        this.unitElapsed = 0;
        this.startedAt = performance.now() - acc * 1000;
        return;
      }
      acc += this.units[i].dur;
    }
  }

  _endSentence() {
    if (this._finished) return;
    this._finished = true;
    clearTimeout(this._watchdog);
    this._watchdog = 0;
    this.face?.setViseme(null, 0);
    this._resetMouth();
    this._releaseAudio();
    if (this.queue.length) {
      // 下一句延后启动，避免 Chromium 在 onend 里同步 speak 导致整队卡死
      this.speaking = false;
      this._kick();
    } else {
      this.speaking = false;
      this.currentText = '';
      this.engine = 'idle';
      this.utterance = null;
    }
  }

  update(dt) {
    if (!this.speaking) return;

    // 正在等神经语音合成 / 音频元数据：先保持闭嘴，避免声音还没出来嘴就在动
    if (this.engine === 'neural' && (!this.audio || this._duration <= 0)) {
      this.face?.setViseme(null, 0);
      if (performance.now() - this._synthStart > 15000) {
        this.lastError = this.lastError || 'tts timeout';
        this.neuralOk = false;
        this._startSystem(this.currentText, { fromFail: true });
      }
      return;
    }

    // 神经语音：用音频播放进度 + 真实频谱驱动口型，与声音严格对齐
    if (this.audio && this._duration > 0) {
      const p = Math.min(1, Math.max(0, this.audio.currentTime / this._duration));
      if (this._audioAnalysed) this._applyAudioViseme(dt);
      else this._applyProgress(p);
      // 兜底：音频卡住 / 未触发 ended
      const budget = this._duration * 1000 + 3000;
      if (performance.now() - this.startedAt > budget) {
        this.lastError = this.lastError || 'audio timeout';
        this._endSentence();
      }
      return;
    }

    // 回退路径：按字数估算时长推进
    const budget = (this.estimate * 1000) / Math.max(0.5, this.rate) + 3500;
    if (performance.now() - this.startedAt > budget) {
      if (this.supported) {
        try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
      }
      if (!this.lastError) this.lastError = 'timeout';
      this._endSentence();
      return;
    }

    this.unitElapsed += dt;
    while (this.unitIndex < this.units.length && this.unitElapsed >= this.units[this.unitIndex].dur) {
      this.unitElapsed -= this.units[this.unitIndex].dur;
      this.unitIndex++;
    }

    if (this.unitIndex >= this.units.length) {
      this.face?.setViseme(null, 0);
      return;
    }

    const unit = this.units[this.unitIndex];
    const phase = unit.dur > 0 ? this.unitElapsed / unit.dur : 1;
    this._setVisemeForUnit(unit, phase);
  }

  /** 用真实音频的响度/频谱驱动口型（比按文字估算更贴合声音本身） */
  _applyAudioViseme(dt) {
    const analyser = this._analyser;
    if (!analyser) return;
    analyser.getByteTimeDomainData(this._timeData);
    let sum = 0;
    for (let i = 0; i < this._timeData.length; i++) {
      const v = (this._timeData[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this._timeData.length);
    const target = Math.min(1, Math.max(0, (rms - 0.012) / 0.14));
    // 起音快、收尾慢，口型更像真人
    const rate = target > this._mouthLevel ? 36 : 12;
    const k = 1 - Math.exp(-rate * Math.max(0, dt));
    this._mouthLevel += (target - this._mouthLevel) * k;

    if (this._mouthLevel < 0.03) {
      this._resetMouth();
      return;
    }

    analyser.getByteFrequencyData(this._freqData);
    const band = ([from, to]) => {
      let s = 0;
      for (let i = from; i < to; i++) s += this._freqData[i];
      return s / Math.max(1, (to - from) * 255);
    };
    const low = band(this._bins.low);
    const mid = band(this._bins.mid);
    const high = band(this._bins.high);
    const total = low + mid + high + 1e-6;
    const lowR = low / total;
    const midR = mid / total;
    const highR = high / total;

    const open = this._mouthLevel;
    // 与 AIRI / LipSync 一致的映射：音量→张嘴，低频→圆唇，高频→咧唇
    this.face?.setARKit({
      jawOpen: open * (0.5 + 0.5 * midR) * 1.1,
      mouthPucker: open * lowR * 0.95,
      mouthFunnel: open * lowR * 0.55,
      mouthStretchLeft: open * highR * 0.45,
      mouthStretchRight: open * highR * 0.45,
    });
  }

  /** 复位音频驱动的嘴部参数，避免朗读结束后嘴僵在半开 */
  _resetMouth() {
    this._mouthLevel = 0;
    this.face?.setARKit({
      jawOpen: 0,
      mouthPucker: 0,
      mouthFunnel: 0,
      mouthStretchLeft: 0,
      mouthStretchRight: 0,
    });
  }

  /** 按整体进度 p（0~1）取当前字并设置口型 */
  _applyProgress(p) {
    if (!this.units.length) return;
    const total = this.estimate || 1;
    let acc = 0;
    for (const unit of this.units) {
      const start = acc;
      acc += unit.dur;
      if (p * total <= acc) {
        const phase = (p * total - start) / (unit.dur || 1);
        this._setVisemeForUnit(unit, phase);
        return;
      }
    }
    this.face?.setViseme(null, 0);
  }

  _setVisemeForUnit(unit, phase) {
    if (!unit.viseme || unit.viseme === 'CLOSE') {
      this.face?.setViseme(null, 0);
      return;
    }
    // 起音快、收尾快，中间张到最大
    const envelope = Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, phase))), 0.65);
    const weight = (WEIGHT[unit.viseme] || 0.8) * envelope;
    this.face?.setViseme(unit.viseme, weight);
  }

  stop() {
    this._token += 1;
    this.queue.length = 0;
    clearTimeout(this._watchdog);
    this._watchdog = 0;
    clearTimeout(this._nextTimer);
    this._nextTimer = 0;
    this._finished = true;
    this.speaking = false;
    this.currentText = '';
    this.engine = 'idle';
    this.utterance = null;
    this.face?.setViseme(null, 0);
    this._resetMouth();
    this._releaseAudio();
    if (this.supported) {
      try {
        window.speechSynthesis.cancel();
      } catch { /* ignore */ }
    }
    return this;
  }

  status() {
    const synth = this.supported ? window.speechSynthesis : null;
    return {
      supported: !!this.supported,
      speaking: this.speaking,
      queued: this.queue.length,
      text: this.currentText,
      voice: this.voiceLabel,
      voiceId: this.neuralOk ? this.neuralVoice : this.voiceName,
      engine: this.engine,
      neural: this.neuralOk,
      voices: this.listVoices().length,
      engineSpeaking: !!synth?.speaking,
      paused: !!synth?.paused,
      error: this.lastError,
    };
  }
}
