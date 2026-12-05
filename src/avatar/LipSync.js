/**
 * 音频口型同步（参考 AIRI 的 mouth / lipsync 链路）
 *
 * 用 WebAudio 的 AnalyserNode 实时分析音量与频谱，把结果映射到 ARKit 嘴部参数：
 *   - 音量包络      → jawOpen（张嘴）
 *   - 低频占比高    → mouthPucker / mouthFunnel（U / O）
 *   - 高频占比高    → mouthStretchLeft/Right（I / E）
 *   - 静音          → 全部归零
 *
 * 支持两种音源：
 *   startMic()            麦克风（现场说话）
 *   attachAudio(element)  任意 <audio>/<video> 元素（例如老师片段的配音）
 */
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smoothstep = (edge0, edge1, x) => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

const CONTROLLED = [
  'jawOpen',
  'mouthClose',
  'mouthPucker',
  'mouthFunnel',
  'mouthStretchLeft',
  'mouthStretchRight',
];

export class LipSync {
  constructor({ face, options = {}, getTeacherActive = () => false }) {
    this.face = face;
    this.getTeacherActive = getTeacherActive;
    this.enabled = false;
    this.sensitivity = options.sensitivity ?? 1;
    this.level = 0;
    this.rawLevel = 0;
    this.sourceKind = null; // 'mic' | 'element'
    this.audioEl = null;
    this.statusText = '未开启';

    this.ctx = null;
    this.analyser = null;
    this.source = null;
    this.stream = null;
    this.gainNode = null;

    this.timeData = new Uint8Array(1024);
    this.freqData = new Uint8Array(1024);
    this.bins = { low: [0, 0], mid: [0, 0], high: [0, 0] };
  }

  _ensureContext() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('当前浏览器不支持 WebAudio');
      this.ctx = new Ctx();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.55;
      this.timeData = new Uint8Array(this.analyser.fftSize);
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this._updateBins();
    }
    return this.ctx;
  }

  _updateBins() {
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const idx = (hz) => Math.max(1, Math.min(this.analyser.frequencyBinCount - 1, Math.round(hz / binHz)));
    this.bins.low = [idx(80), idx(420)];
    this.bins.mid = [idx(420), idx(1300)];
    this.bins.high = [idx(1300), idx(3600)];
  }

  _connect(node, toOutput) {
    const ctx = this.ctx;
    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = 1;
    node.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    // 音频元素必须接回 destination 才有声音；麦克风不能接，否则会啸叫
    if (toOutput) this.analyser.connect(ctx.destination);
  }

  async startMic() {
    try {
      this.stop();
      const ctx = this._ensureContext();
      await ctx.resume();
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.source = ctx.createMediaStreamSource(this.stream);
      this._connect(this.source, false);
      this.sourceKind = 'mic';
      this.enabled = true;
      this.statusText = '麦克风监听中';
      return true;
    } catch (err) {
      this.stop();
      this.statusText = `麦克风不可用：${err.message}`;
      throw err;
    }
  }

  attachAudio(el) {
    const ctx = this._ensureContext();
    if (this.audioEl === el && this.enabled) return true;
    this.stop(true);
    this.audioEl = el;
    if (!el.__lipsyncSource) {
      el.__lipsyncSource = ctx.createMediaElementSource(el);
    }
    this.source = el.__lipsyncSource;
    this._connect(this.source, true);
    this.sourceKind = 'element';
    this.enabled = true;
    this.statusText = '音频驱动中';
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  }

  setSensitivity(v) {
    this.sensitivity = Math.max(0.1, Number(v) || 1);
    return this;
  }

  stop(keepElement = false) {
    this.enabled = false;
    this.level = 0;
    this.rawLevel = 0;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    try {
      this.source?.disconnect();
      this.gainNode?.disconnect();
      this.analyser?.disconnect();
    } catch { /* ignore */ }
    this.source = null;
    this.gainNode = null;
    if (!keepElement) this.audioEl = null;
    this.sourceKind = null;
    this.statusText = '未开启';
    // 清空我们控制过的嘴部参数，交还给其他层
    const reset = {};
    for (const name of CONTROLLED) reset[name] = 0;
    this.face?.setARKit(reset);
    return this;
  }

  _bandEnergy(from, to) {
    let sum = 0;
    for (let i = from; i < to; i++) sum += this.freqData[i];
    return sum / Math.max(1, (to - from) * 255);
  }

  update(dt) {
    if (!this.enabled || !this.analyser) return;
    // 老师模式由数据集 ARKit 直接驱动嘴部，这里让位，避免双重叠加
    if (this.getTeacherActive()) return;

    this.analyser.getByteTimeDomainData(this.timeData);
    let sum = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const v = (this.timeData[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this.timeData.length);
    this.rawLevel = rms;

    const target = smoothstep(0.012, 0.16, rms) * this.sensitivity;
    // 起音快、释放慢，口型更像真人
    const rate = target > this.level ? 34 : 9;
    const k = 1 - Math.exp(-rate * Math.max(0, dt));
    this.level += (clamp01(target) - this.level) * k;
    this.level = clamp01(this.level);

    this.analyser.getByteFrequencyData(this.freqData);
    const low = this._bandEnergy(this.bins.low[0], this.bins.low[1]);
    const mid = this._bandEnergy(this.bins.mid[0], this.bins.mid[1]);
    const high = this._bandEnergy(this.bins.high[0], this.bins.high[1]);
    const total = low + mid + high + 1e-6;
    const lowR = low / total;
    const midR = mid / total;
    const highR = high / total;

    const open = this.level;
    const dict = {
      jawOpen: clamp01(open * (0.45 + 0.55 * midR) * 1.15),
      mouthPucker: clamp01(open * lowR * 0.95),
      mouthFunnel: clamp01(open * lowR * 0.55),
      mouthStretchLeft: clamp01(open * highR * 0.4),
      mouthStretchRight: clamp01(open * highR * 0.4),
      mouthClose: clamp01((1 - open) * 0),
    };
    this.face?.setARKit(dict);
  }

  status() {
    return {
      enabled: this.enabled,
      kind: this.sourceKind,
      level: this.level,
      sensitivity: this.sensitivity,
      text: this.statusText,
    };
  }
}
