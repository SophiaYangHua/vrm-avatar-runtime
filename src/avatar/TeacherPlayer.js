import * as THREE from 'three';
import { asset } from '../asset.js';

/**
 * 老师模式：直接播放 SentiAvatar / SuSuInterActs 数据集输出的
 *   body 6D（63 关节，转为每帧世界坐标） + ARKit 51 维表情 + 语音
 *
 * 重定向方式（基于关节位置的“摆动对齐”）：
 *   1. 源数据 Y-up、角色朝 +Z；本项目 VRM 朝 -Z，所以把坐标绕 Y 轴转 180°。
 *   2. hips 用「骨盆→脊柱 + 左右锁骨」构造完整朝向（保住身体扭转）。
 *   3. 其余骨骼按层级做最小摆动：让骨骼当前方向对准源关节方向，
 *      这样既不会继承源骨架 rest pose 的滚转误差，也能保留父级扭转。
 */

// 源坐标 → 模型坐标：绕 Y 轴 180°（x、z 取反）
const AXIS_X = -1;
const AXIS_Z = -1;

// VRM humanoid 骨骼父子关系（归一化骨骼）
const BONE_PARENT = {
  hips: null,
  spine: 'hips', chest: 'spine', upperChest: 'chest', neck: 'upperChest', head: 'neck',
  leftEye: 'head', rightEye: 'head',
  leftShoulder: 'upperChest', leftUpperArm: 'leftShoulder',
  leftLowerArm: 'leftUpperArm', leftHand: 'leftLowerArm',
  leftThumbMetacarpal: 'leftHand', leftThumbProximal: 'leftThumbMetacarpal', leftThumbDistal: 'leftThumbProximal',
  leftIndexProximal: 'leftHand', leftIndexIntermediate: 'leftIndexProximal', leftIndexDistal: 'leftIndexIntermediate',
  leftMiddleProximal: 'leftHand', leftMiddleIntermediate: 'leftMiddleProximal', leftMiddleDistal: 'leftMiddleIntermediate',
  leftRingProximal: 'leftHand', leftRingIntermediate: 'leftRingProximal', leftRingDistal: 'leftRingIntermediate',
  leftLittleProximal: 'leftHand', leftLittleIntermediate: 'leftLittleProximal', leftLittleDistal: 'leftLittleIntermediate',
  leftUpperLeg: 'hips', leftLowerLeg: 'leftUpperLeg', leftFoot: 'leftLowerLeg', leftToes: 'leftFoot',
  rightShoulder: 'upperChest', rightUpperArm: 'rightShoulder',
  rightLowerArm: 'rightUpperArm', rightHand: 'rightLowerArm',
  rightThumbMetacarpal: 'rightHand', rightThumbProximal: 'rightThumbMetacarpal', rightThumbDistal: 'rightThumbProximal',
  rightIndexProximal: 'rightHand', rightIndexIntermediate: 'rightIndexProximal', rightIndexDistal: 'rightIndexIntermediate',
  rightMiddleProximal: 'rightHand', rightMiddleIntermediate: 'rightMiddleProximal', rightMiddleDistal: 'rightMiddleIntermediate',
  rightRingProximal: 'rightHand', rightRingIntermediate: 'rightRingProximal', rightRingDistal: 'rightRingIntermediate',
  rightLittleProximal: 'rightHand', rightLittleIntermediate: 'rightLittleProximal', rightLittleDistal: 'rightLittleIntermediate',
  rightUpperLeg: 'hips', rightLowerLeg: 'rightUpperLeg', rightFoot: 'rightLowerLeg', rightToes: 'rightFoot',
};

// 骨骼朝向参考子关节（没有子关节的视为叶子，用「自身-父亲」方向）
const TIP_CHILD = {
  hips: 'spine', spine: 'chest', chest: 'upperChest', upperChest: 'neck', neck: 'head',
  leftShoulder: 'leftUpperArm', leftUpperArm: 'leftLowerArm', leftLowerArm: 'leftHand',
  leftHand: 'leftMiddleProximal',
  leftIndexProximal: 'leftIndexIntermediate', leftIndexIntermediate: 'leftIndexDistal',
  leftMiddleProximal: 'leftMiddleIntermediate', leftMiddleIntermediate: 'leftMiddleDistal',
  leftRingProximal: 'leftRingIntermediate', leftRingIntermediate: 'leftRingDistal',
  leftLittleProximal: 'leftLittleIntermediate', leftLittleIntermediate: 'leftLittleDistal',
  leftThumbMetacarpal: 'leftThumbProximal', leftThumbProximal: 'leftThumbDistal',
  rightShoulder: 'rightUpperArm', rightUpperArm: 'rightLowerArm', rightLowerArm: 'rightHand',
  rightHand: 'rightMiddleProximal',
  rightIndexProximal: 'rightIndexIntermediate', rightIndexIntermediate: 'rightIndexDistal',
  rightMiddleProximal: 'rightMiddleIntermediate', rightMiddleIntermediate: 'rightMiddleDistal',
  rightRingProximal: 'rightRingIntermediate', rightRingIntermediate: 'rightRingDistal',
  rightLittleProximal: 'rightLittleIntermediate', rightLittleIntermediate: 'rightLittleDistal',
  rightThumbMetacarpal: 'rightThumbProximal', rightThumbProximal: 'rightThumbDistal',
  leftUpperLeg: 'leftLowerLeg', leftLowerLeg: 'leftFoot', leftFoot: 'leftToes',
  rightUpperLeg: 'rightLowerLeg', rightLowerLeg: 'rightFoot', rightFoot: 'rightToes',
};

function sideBones(side) {
  const s = side === 'l' ? 'left' : 'right';
  const r = side === 'l' ? 'left' : 'right';
  return {
    [`clavicle_${side}`]: `${s}Shoulder`,
    [`upperarm_${side}`]: `${s}UpperArm`,
    [`lowerarm_${side}`]: `${s}LowerArm`,
    [`hand_${side}`]: `${s}Hand`,
    [`thigh_${side}`]: `${s}UpperLeg`,
    [`calf_${side}`]: `${s}LowerLeg`,
    [`foot_${side}`]: `${s}Foot`,
    [`ball_${side}`]: `${s}Toes`,
    [`thumb_01_${side}`]: `${s}ThumbMetacarpal`,
    [`thumb_02_${side}`]: `${s}ThumbProximal`,
    [`thumb_03_${side}`]: `${s}ThumbDistal`,
    [`index_01_${side}`]: `${s}IndexProximal`,
    [`index_02_${side}`]: `${s}IndexIntermediate`,
    [`index_03_${side}`]: `${s}IndexDistal`,
    [`middle_01_${side}`]: `${s}MiddleProximal`,
    [`middle_02_${side}`]: `${s}MiddleIntermediate`,
    [`middle_03_${side}`]: `${s}MiddleDistal`,
    [`ring_01_${side}`]: `${s}RingProximal`,
    [`ring_02_${side}`]: `${s}RingIntermediate`,
    [`ring_03_${side}`]: `${s}RingDistal`,
    [`pinky_01_${side}`]: `${s}LittleProximal`,
    [`pinky_02_${side}`]: `${s}LittleIntermediate`,
    [`pinky_03_${side}`]: `${s}LittleDistal`,
  };
}

/** 源关节 → 目标骨骼；srcTip 为空表示叶子，用「自身-父亲」方向 */
const JOINT_TABLE = [
  { src: 'pelvis', tgt: 'hips', srcTip: 'spine_01', tgtTip: 'spine' },
  { src: 'spine_01', tgt: 'spine', srcTip: 'spine_02', tgtTip: 'chest' },
  { src: 'spine_03', tgt: 'chest', srcTip: 'spine_04', tgtTip: 'upperChest' },
  { src: 'spine_05', tgt: 'upperChest', srcTip: 'neck_01', tgtTip: 'neck' },
  { src: 'neck_02', tgt: 'neck', srcTip: 'head', tgtTip: 'head' },
  { src: 'head', tgt: 'head', srcTip: null, srcParent: 'neck_02', tgtTip: null },
];

for (const side of ['l', 'r']) {
  const map = sideBones(side);
  const s = side === 'l' ? 'left' : 'right';
  JOINT_TABLE.push(
    { src: `clavicle_${side}`, tgt: map[`clavicle_${side}`], srcTip: `upperarm_${side}`, tgtTip: map[`upperarm_${side}`] },
    { src: `upperarm_${side}`, tgt: map[`upperarm_${side}`], srcTip: `lowerarm_${side}`, tgtTip: map[`lowerarm_${side}`] },
    { src: `lowerarm_${side}`, tgt: map[`lowerarm_${side}`], srcTip: `hand_${side}`, tgtTip: map[`hand_${side}`] },
    { src: `hand_${side}`, tgt: map[`hand_${side}`], srcTip: `middle_01_${side}`, tgtTip: `${s}MiddleProximal` },
    { src: `thigh_${side}`, tgt: map[`thigh_${side}`], srcTip: `calf_${side}`, tgtTip: map[`calf_${side}`] },
    { src: `calf_${side}`, tgt: map[`calf_${side}`], srcTip: `foot_${side}`, tgtTip: map[`foot_${side}`] },
    { src: `foot_${side}`, tgt: map[`foot_${side}`], srcTip: `ball_${side}`, tgtTip: map[`ball_${side}`] },
    { src: `ball_${side}`, tgt: map[`ball_${side}`], srcTip: null, srcParent: `foot_${side}`, tgtTip: null },
  );

  for (const [finger, zh] of [['index', 'Index'], ['middle', 'Middle'], ['ring', 'Ring'], ['pinky', 'Little']]) {
    JOINT_TABLE.push(
      { src: `${finger}_01_${side}`, tgt: map[`${finger}_01_${side}`], srcTip: `${finger}_02_${side}`, tgtTip: `${s}${zh}Intermediate` },
      { src: `${finger}_02_${side}`, tgt: map[`${finger}_02_${side}`], srcTip: `${finger}_03_${side}`, tgtTip: `${s}${zh}Distal` },
      { src: `${finger}_03_${side}`, tgt: map[`${finger}_03_${side}`], srcTip: null, srcParent: `${finger}_02_${side}`, tgtTip: null },
    );
  }

  JOINT_TABLE.push(
    { src: `thumb_01_${side}`, tgt: map[`thumb_01_${side}`], srcTip: `thumb_02_${side}`, tgtTip: `${s}ThumbProximal` },
    { src: `thumb_02_${side}`, tgt: map[`thumb_02_${side}`], srcTip: `thumb_03_${side}`, tgtTip: `${s}ThumbDistal` },
    { src: `thumb_03_${side}`, tgt: map[`thumb_03_${side}`], srcTip: null, srcParent: `thumb_02_${side}`, tgtTip: null },
  );
}

const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();

export class TeacherPlayer {
  constructor(vrm, rig, face) {
    this.vrm = vrm;
    this.rig = rig;
    this.face = face;

    this.clips = [];
    this.clip = null;
    this.ready = false;
    this.active = false;
    this.playing = false;
    this.time = 0;
    this.loop = true;
    this.speed = 1;

    this.audio = null;

    this.nodeByBone = new Map();
    this.restPos = new Map();
    this.restDir = new Map();
    this.entries = [];
    this.byBone = new Map();
    this.order = [];

    this.hipsBase = this.rig?.hipsRest ? this.rig.hipsRest.clone() : V();
    this.scale = 1;

    this._applyFace = {};
    this._tmp = { up: V(), right: V(), back: V(), dir: V(), rest: V(), swing: Q(), world: Q(), inv: Q(), m: new THREE.Matrix4() };

    this._buildTarget();
  }

  _nodeOf(bone) {
    if (this.nodeByBone.has(bone)) return this.nodeByBone.get(bone);
    const node = this.vrm.humanoid?.getNormalizedBoneNode(bone) || null;
    this.nodeByBone.set(bone, node);
    return node;
  }

  _buildTarget() {
    const parentOf = (b) => BONE_PARENT[b] || null;
    const rest = (b) => {
      if (this.restPos.has(b)) return this.restPos.get(b);
      const node = this._nodeOf(b);
      const p = parentOf(b);
      const v = V();
      if (node) v.copy(node.position);
      if (p) v.add(rest(p));
      this.restPos.set(b, v);
      return v;
    };
    for (const bone of Object.keys(BONE_PARENT)) rest(bone);

    for (const bone of Object.keys(BONE_PARENT)) {
      const child = TIP_CHILD[bone];
      let from;
      let to;
      if (child) { from = rest(bone); to = rest(child); }
      else {
        const p = parentOf(bone);
        if (!p) continue;
        from = rest(p); to = rest(bone);
      }
      const dir = V().subVectors(to, from);
      if (dir.lengthSq() < 1e-10) continue;
      this.restDir.set(bone, dir.normalize());
    }

    const depth = (b) => {
      let d = 0;
      let p = parentOf(b);
      while (p) { d++; p = parentOf(p); }
      return d;
    };
    this.boneDepth = new Map(Object.keys(BONE_PARENT).map((b) => [b, depth(b)]));
  }

  async loadIndex(url = asset('teacher/index.json')) {
    if (this.clips.length) return this.clips;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`老师数据索引加载失败：${res.status}`);
    this.clips = await res.json();
    return this.clips;
  }

  async select(id) {
    const meta = (this.clips || []).find((c) => c.id === id);
    const res = await fetch(asset(`teacher/${id}.json`));
    if (!res.ok) throw new Error(`片段加载失败：${res.status}`);
    const clip = await res.json();
    this.clip = clip;
    this.meta = meta || { id, label: clip.text, text: clip.text, duration: clip.duration, wav: `${id}.wav` };
    this.time = 0;
    this.playing = false;
    this.active = true;

    this._prepare(clip);

    if (this.audio) {
      this.audio.pause();
      this.audio = null;
    }
    if (this.meta.wav) {
      this.audio = new Audio(asset(`teacher/${this.meta.wav}`));
      this.audio.preload = 'auto';
      this.audio.loop = this.loop;
    }
    return this;
  }

  _prepare(clip) {
    const { joints, pos } = clip;
    const jointIndex = new Map(joints.map((n, i) => [n, i]));
    const leafIndex = new Map((clip.leafNames || []).map((n, i) => [n, i]));

    const entries = [];
    this.byBone.clear();

    for (const def of JOINT_TABLE) {
      const node = this._nodeOf(def.tgt);
      if (!node) continue;
      if (!jointIndex.has(def.src)) continue;
      const tgtDir = this.restDir.get(def.tgt);
      if (!tgtDir) continue;

      const e = {
        tgt: def.tgt,
        node,
        parent: BONE_PARENT[def.tgt] || null,
        srcOff: jointIndex.get(def.src) * 3,
        tipOff: def.srcTip ? jointIndex.get(def.srcTip) * 3 : null,
        parOff: def.srcParent ? jointIndex.get(def.srcParent) * 3 : null,
        leafOff: !def.srcTip && leafIndex.has(def.src) ? leafIndex.get(def.src) * 4 : null,
        dTgt: tgtDir.clone(),
        dir: V(),
        world: Q(),
        local: Q(),
      };
      entries.push(e);
      this.byBone.set(def.tgt, e);
    }

    entries.sort((a, b) => this.boneDepth.get(a.tgt) - this.boneDepth.get(b.tgt));
    this.entries = entries;

    this.pelvisOff = jointIndex.has('pelvis') ? jointIndex.get('pelvis') * 3 : 0;
    this.spineOff = jointIndex.has('spine_01') ? jointIndex.get('spine_01') * 3 : null;
    this.clavLOff = jointIndex.has('clavicle_l') ? jointIndex.get('clavicle_l') * 3 : null;
    this.clavROff = jointIndex.has('clavicle_r') ? jointIndex.get('clavicle_r') * 3 : null;

    this.root0 = [clip.root[0], clip.root[1], clip.root[2]];
    this.scale = this._heightScale();

    this.pos = pos;
    this.leafQuat = clip.leafQuat;
    this.leafCount = (clip.leafNames || []).length;
    this.rootArr = clip.root;
    this.arkit = clip.arkit;
    this.arkitNames = clip.arkitNames;
    this.frames = clip.frames;
    this.fps = clip.fps;
    this.duration = clip.duration;
    this.jointCount = joints.length;
    this.ready = true;
  }

  _heightScale() {
    const hips = this.restPos.get('hips');
    if (!hips) return 1;
    const s = hips.y > 0.05 ? hips.y / 1.02 : 1;
    return Math.min(1.25, Math.max(0.7, s));
  }

  async play(id = null) {
    if (id && this.meta?.id !== id) await this.select(id);
    if (!this.ready) return this;
    this.active = true;
    this.playing = true;
    if (this.audio) {
      this.audio.currentTime = Math.min(this.time, Math.max(0, this.duration - 0.01));
      this.audio.play().catch(() => {});
    }
    return this;
  }

  pause() {
    this.playing = false;
    this.audio?.pause();
    return this;
  }

  stop() {
    this.playing = false;
    this.active = false;
    this.time = 0;
    this.audio?.pause();
    if (this.audio) this.audio.currentTime = 0;
    return this;
  }

  seek(t) {
    if (!this.ready) return this;
    this.time = Math.max(0, Math.min(this.duration - 1e-4, t));
    if (this.audio) {
      try { this.audio.currentTime = this.time; } catch { /* ignore */ }
    }
    this._applyAt(this.time);
    return this;
  }

  update(dt) {
    if (!this.ready || !this.active) return;
    if (this.playing) {
      this.time += dt * this.speed;
      if (this.time >= this.duration) {
        if (this.loop) {
          this.time %= this.duration;
          if (this.audio) this.audio.currentTime = this.time;
        } else {
          this.time = this.duration - 1e-4;
          this.playing = false;
        }
      }
    }
    this._applyAt(this.time);
  }

  _srcDir(entry, base, out) {
    const p = this.pos;
    const o1 = base + entry.srcOff;
    const o2 = entry.tipOff != null ? base + entry.tipOff : base + entry.parOff;
    out.set(
      (p[o2] - p[o1]) * AXIS_X,
      p[o2 + 1] - p[o1 + 1],
      (p[o2 + 2] - p[o1 + 2]) * AXIS_Z,
    );
    const len = out.length();
    if (len < 1e-8) return false;
    out.multiplyScalar(1 / len);
    return true;
  }

  _applyAt(t) {
    const frame = Math.min(this.frames - 1, Math.max(0, Math.floor(t * this.fps)));
    const base = frame * this.jointCount * 3;
    const tmp = this._tmp;

    for (const e of this.entries) {
      const parentEntry = e.parent ? this.byBone.get(e.parent) : null;
      const parentWorld = parentEntry ? parentEntry.world : null;

      if (e.tgt === 'hips') {
        // 用骨盆→脊柱 + 左右锁骨构造完整朝向
        const up = tmp.up.set(
          (this.pos[base + this.spineOff] - this.pos[base + this.pelvisOff]) * AXIS_X,
          this.pos[base + this.spineOff + 1] - this.pos[base + this.pelvisOff + 1],
          (this.pos[base + this.spineOff + 2] - this.pos[base + this.pelvisOff + 2]) * AXIS_Z,
        ).normalize();
        const right = tmp.right.set(
          (this.pos[base + this.clavROff] - this.pos[base + this.clavLOff]) * AXIS_X,
          this.pos[base + this.clavROff + 1] - this.pos[base + this.clavLOff + 1],
          (this.pos[base + this.clavROff + 2] - this.pos[base + this.clavLOff + 2]) * AXIS_Z,
        );
        right.addScaledVector(up, -right.dot(up));
        if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
        right.normalize();
        const back = tmp.back.crossVectors(right, up).normalize();
        tmp.m.makeBasis(right, up, back);
        e.world.setFromRotationMatrix(tmp.m);
        e.local.copy(e.world);
      } else if (e.leafOff != null) {
        // 末端骨骼（头/脚趾/指尖）：直接用相对父级的旋转增量
        const o = frame * this.leafCount * 4 + e.leafOff;
        tmp.swing.set(this.leafQuat[o + 1], this.leafQuat[o + 2], this.leafQuat[o + 3], this.leafQuat[o]);
        const pw = parentWorld || tmp.world.identity();
        e.world.copy(tmp.swing).multiply(pw);
        e.local.copy(pw).invert().multiply(e.world);
      } else {
        if (!this._srcDir(e, base, e.dir)) continue;
        const pw = parentWorld || tmp.world.identity();
        tmp.rest.copy(e.dTgt).applyQuaternion(pw);
        tmp.swing.setFromUnitVectors(tmp.rest, e.dir);
        e.world.copy(tmp.swing).multiply(pw);
        e.local.copy(pw).invert().multiply(e.world);
      }
      e.node.quaternion.copy(e.local);
    }

    // 根位移（源 Y-up，x/z 取反后乘高度比例）
    const r = frame * 3;
    const dx = (-this.rootArr[r] + this.root0[0]) * this.scale;
    const dy = (this.rootArr[r + 1] - this.root0[1]) * this.scale;
    const dz = (-this.rootArr[r + 2] + this.root0[2]) * this.scale;
    const hips = this.byBone.get('hips');
    if (hips) {
      hips.node.position.set(this.hipsBase.x + dx, this.hipsBase.y + dy, this.hipsBase.z + dz);
      hips.node.quaternion.copy(hips.local);
    }

    // ARKit 表情
    const a = frame * 51;
    const dict = this._applyFace;
    for (let i = 0; i < 51; i++) dict[this.arkitNames[i]] = this.arkit[a + i];
    this.face?.setARKit(dict);
  }
}
