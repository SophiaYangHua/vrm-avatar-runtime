import {
  ARKIT_BLENDSHAPES,
  VRM_TARGET_FALLBACK,
  EMOTION_PRESETS,
  VISEME_TARGETS,
  gazeFromARKit,
} from './arkit.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * 面部驱动：
 * - setARKit({ jawOpen: 0.4, ... })   按 ARKit 52 名字传权重，内部自动选原生键或 Fcl_* 映射
 * - setPreset('joy')                  整脸表情预设
 * - setViseme('A', 0.8)               口型
 * - setMorph('Fcl_MTH_A', 0.5)        直接写任意形态键
 */
export class FaceDriver {
  constructor(vrm, options = {}) {
    this.vrm = vrm;
    this.smoothing = options.smoothing ?? 16;
    this.autoBlink = options.autoBlink ?? true;

    this.morphMap = new Map(); // name -> [{ mesh, index }]
    this.nativeARKit = new Set();
    this.controlled = new Set();

    this.arkitTargets = new Map();
    this.arkitValues = new Map();
    this.custom = new Map();
    this.presetTargets = new Map();
    this.presetValues = new Map();
    this.viseme = { shape: null, value: 0, target: 0 };
    this.gaze = { yaw: 0, pitch: 0 };
    this.gazeYaw = 0;
    this.gazePitch = 0;
    this.activePreset = null;

    this.blink = { value: 0, phase: 0, active: false, timer: 2.4 + Math.random() * 2 };

    this._scan();
    this._initARKitState();
    this.apply();
  }

  _scan() {
    this.vrm.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.morphTargetDictionary) return;
      for (const [name, index] of Object.entries(obj.morphTargetDictionary)) {
        if (!this.morphMap.has(name)) this.morphMap.set(name, []);
        this.morphMap.get(name).push({ mesh: obj, index });
        this.controlled.add(name);
      }
    });
    for (const b of ARKIT_BLENDSHAPES) {
      if (this.morphMap.has(b.name)) this.nativeARKit.add(b.name);
    }
  }

  _initARKitState() {
    for (const b of ARKIT_BLENDSHAPES) {
      this.arkitTargets.set(b.name, 0);
      this.arkitValues.set(b.name, 0);
    }
  }

  get morphCount() {
    return this.morphMap.size;
  }

  get status() {
    const native = [...this.nativeARKit];
    const mapped = [];
    const gaze = [];
    const unsupported = [];
    for (const b of ARKIT_BLENDSHAPES) {
      if (this.nativeARKit.has(b.name)) continue;
      if (b.group === 'gaze') {
        gaze.push(b.name);
        continue;
      }
      const fallback = VRM_TARGET_FALLBACK[b.name] || [];
      const usable = fallback.filter(([target]) => this.morphMap.has(target));
      if (usable.length) mapped.push(b.name);
      else unsupported.push(b.name);
    }
    return {
      morphCount: this.morphMap.size,
      native,
      mapped,
      gaze,
      unsupported,
      hasNativeARKit: native.length > 0,
    };
  }

  /** 设置 ARKit 权重（合并到已有状态），值是 0~1 */
  setARKit(dict) {
    for (const [name, value] of Object.entries(dict)) {
      if (!this.arkitTargets.has(name)) continue;
      this.arkitTargets.set(name, clamp01(Number(value) || 0));
    }
    return this;
  }

  /** 在已有权重上叠加 */
  addARKit(dict) {
    for (const [name, value] of Object.entries(dict)) {
      if (!this.arkitTargets.has(name)) continue;
      this.arkitTargets.set(name, clamp01((this.arkitTargets.get(name) || 0) + Number(value)));
    }
    return this;
  }

  clearARKit() {
    for (const name of this.arkitTargets.keys()) this.arkitTargets.set(name, 0);
    return this;
  }

  /** 整脸表情预设；传 null 关闭 */
  setPreset(id) {
    const preset = EMOTION_PRESETS.find((p) => p.id === id);
    this.activePreset = preset ? preset.id : null;
    for (const p of EMOTION_PRESETS) {
      this.presetTargets.set(p.morph, preset && p.id === id ? 1 : 0);
    }
    return this;
  }

  /** 口型，shape: A / I / U / E / O / CLOSE / SMALL */
  setViseme(shape, weight = 1) {
    this.viseme.shape = shape && VISEME_TARGETS[shape] ? shape : null;
    this.viseme.target = this.viseme.shape ? clamp01(weight) : 0;
    return this;
  }

  /** 直接控制任意形态键（如 Fcl_MTH_A），value=0 即清除 */
  setMorph(name, value) {
    if (value <= 0.0001) this.custom.delete(name);
    else this.custom.set(name, clamp01(value));
    return this;
  }

  clearAll() {
    this.clearARKit();
    this.setPreset(null);
    this.setViseme(null, 0);
    this.custom.clear();
    this.gaze.yaw = 0;
    this.gaze.pitch = 0;
    return this;
  }

  setGaze(yawDeg, pitchDeg) {
    this.gaze.yaw = yawDeg;
    this.gaze.pitch = pitchDeg;
    return this;
  }

  update(dt) {
    const k = 1 - Math.exp(-this.smoothing * Math.max(0, dt));

    for (const [name, target] of this.arkitTargets) {
      const v = this.arkitValues.get(name) || 0;
      this.arkitValues.set(name, v + (target - v) * k);
    }

    for (const [morph, target] of this.presetTargets) {
      const v = this.presetValues.get(morph) || 0;
      this.presetValues.set(morph, v + (target - v) * k);
    }

    this.viseme.value += (this.viseme.target - this.viseme.value) * k;

    if (this.autoBlink) this._updateBlink(dt);

    // 视线：ARKit 视线权重 + 手动 setGaze 叠加
    const g = gazeFromARKit(Object.fromEntries(this.arkitValues));
    this.gazeYaw = g.yaw + this.gaze.yaw;
    this.gazePitch = g.pitch + this.gaze.pitch;

    this.apply();
  }

  _updateBlink(dt) {
    const manualBlink = Math.max(
      this.arkitTargets.get('eyeBlinkLeft') || 0,
      this.arkitTargets.get('eyeBlinkRight') || 0,
    );
    if (!this.blink.active) {
      if (manualBlink > 0.05) return;
      this.blink.timer -= dt;
      if (this.blink.timer <= 0) {
        this.blink.active = true;
        this.blink.phase = 0;
      }
      return;
    }
    this.blink.phase += dt / 0.17;
    if (this.blink.phase >= 1) {
      this.blink.active = false;
      this.blink.value = 0;
      this.blink.timer = 2.2 + Math.random() * 4.5;
      return;
    }
    this.blink.value = Math.sin(Math.PI * Math.min(1, this.blink.phase));
  }

  /** 汇总所有来源并写入形态键 */
  apply() {
    const values = new Map();
    const add = (name, v) => {
      if (!this.morphMap.has(name) || v <= 0) return;
      values.set(name, (values.get(name) || 0) + v);
    };

    for (const b of ARKIT_BLENDSHAPES) {
      const w = this.arkitValues.get(b.name) || 0;
      if (w < 0.0005) continue;
      if (this.nativeARKit.has(b.name)) {
        add(b.name, w);
      } else {
        for (const [target, scale] of VRM_TARGET_FALLBACK[b.name] || []) {
          add(target, w * scale);
        }
      }
    }

    for (const [morph, w] of this.presetValues) {
      if (w > 0.0005) add(morph, w);
    }

    if (this.viseme.shape && this.viseme.value > 0.0005) {
      add(VISEME_TARGETS[this.viseme.shape], this.viseme.value);
    }

    if (this.blink.value > 0.0005) {
      add('Fcl_EYE_Close_L', this.blink.value);
      add('Fcl_EYE_Close_R', this.blink.value);
    }

    for (const [name, v] of this.custom) add(name, v);

    for (const name of this.controlled) {
      const v = clamp01(values.get(name) || 0);
      const refs = this.morphMap.get(name);
      for (const { mesh, index } of refs) {
        if (!mesh.morphTargetInfluences) continue;
        mesh.morphTargetInfluences[index] = v;
      }
    }
  }
}
