import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { asset } from '../asset.js';

/**
 * Mixamo 动作播放器：
 * - 导入 mixamo.com 下载的 FBX / GLB，自动重定向到 VRM normalized 骨骼
 * - 只在导入时采样一次（30fps），播放时按四元数插值写骨骼，开销极小
 * - 动作保存在 IndexedDB，刷新后自动恢复
 */

const FPS = 30;
const MAX_FRAMES = 4000;
const DB_NAME = 'vrm-avatar-mixamo';
const DB_STORE = 'clips';

/* ---------------- Mixamo 骨骼名 → VRM humanoid 骨骼名 ---------------- */
const MIXAMO_MAP = {
  hips: 'hips',
  spine: 'spine',
  spine1: 'chest',
  spine2: 'upperChest',
  neck: 'neck',
  head: 'head',
  leftshoulder: 'leftShoulder',
  leftarm: 'leftUpperArm',
  leftforearm: 'leftLowerArm',
  lefthand: 'leftHand',
  rightshoulder: 'rightShoulder',
  rightarm: 'rightUpperArm',
  rightforearm: 'rightLowerArm',
  righthand: 'rightHand',
  leftupleg: 'leftUpperLeg',
  leftleg: 'leftLowerLeg',
  leftfoot: 'leftFoot',
  lefttoebase: 'leftToes',
  rightupleg: 'rightUpperLeg',
  rightleg: 'rightLowerLeg',
  rightfoot: 'rightFoot',
  righttoebase: 'rightToes',
};

const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const FINGER_VRM = { Thumb: 'Thumb', Index: 'Index', Middle: 'Middle', Ring: 'Ring', Pinky: 'Little' };
const SEGMENTS = ['Proximal', 'Intermediate', 'Distal'];
for (const side of ['Left', 'Right']) {
  for (const finger of FINGERS) {
    for (let i = 1; i <= 3; i += 1) {
      MIXAMO_MAP[`${side}Hand${finger}${i}`.toLowerCase()] =
        `${side.toLowerCase()}${FINGER_VRM[finger]}${SEGMENTS[i - 1]}`;
    }
  }
}

/* ---------------- VRM 骨骼层级（用于把世界旋转换算成局部旋转） ---------------- */
const TARGET_PARENT = {
  hips: null,
  spine: 'hips',
  chest: 'spine',
  upperChest: 'chest',
  neck: 'upperChest',
  head: 'neck',
  leftShoulder: 'upperChest',
  leftUpperArm: 'leftShoulder',
  leftLowerArm: 'leftUpperArm',
  leftHand: 'leftLowerArm',
  rightShoulder: 'upperChest',
  rightUpperArm: 'rightShoulder',
  rightLowerArm: 'rightUpperArm',
  rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips',
  leftLowerLeg: 'leftUpperLeg',
  leftFoot: 'leftLowerLeg',
  leftToes: 'leftFoot',
  rightUpperLeg: 'hips',
  rightLowerLeg: 'rightUpperLeg',
  rightFoot: 'rightLowerLeg',
  rightToes: 'rightFoot',
};
for (const side of ['left', 'right']) {
  for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
    TARGET_PARENT[`${side}${finger}Proximal`] = side === 'left' ? 'leftHand' : 'rightHand';
    TARGET_PARENT[`${side}${finger}Intermediate`] = `${side}${finger}Proximal`;
    TARGET_PARENT[`${side}${finger}Distal`] = `${side}${finger}Intermediate`;
  }
}

const TARGET_ORDER = (() => {
  const order = [];
  const walk = (name) => {
    order.push(name);
    for (const [child, parent] of Object.entries(TARGET_PARENT)) {
      if (parent === name) walk(child);
    }
  };
  walk('hips');
  return order;
})();

const normalizeName = (name) =>
  String(name || '')
    .replace(/^mixamorig:?/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------------- IndexedDB ---------------- */
function openDB(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbRequest(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const store = db.transaction(DB_STORE, mode).objectStore(DB_STORE);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/* ---------------- 工具 ---------------- */
const _qWorld = new THREE.Quaternion();
const _qRestInv = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qLocal = new THREE.Quaternion();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qTarget = new THREE.Quaternion();
const IDENTITY = new THREE.Quaternion();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _qFixInv = new THREE.Quaternion();

function disposeObject(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.geometry?.dispose?.();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap']) {
        mat[key]?.dispose?.();
      }
      mat.dispose?.();
    }
  });
}

export class MixamoPlayer {
  constructor({ vrm, rig, dbName = DB_NAME } = {}) {
    this.vrm = vrm;
    this.rig = rig;
    this.clips = new Map();
    this.current = null;

    this.time = 0;
    this.speed = 1;
    this.loop = true;

    this._playing = false;
    this._weight = 0;
    this._wantWeight = 0;
    this._fadeSpeed = 6;

    this.onChange = null;
    /** 播放前让位：停老师模式 / AI 编排 / 语音 */
    this.onBeforePlay = null;

    this._db = openDB(dbName).catch(() => null);
    this._restored = this._restore();

    // 随项目分发的内置动作，首次启动自动导入并写入 IndexedDB
    this._builtins = [{ url: asset('motions/mixamo/start-plank.fbx'), label: '平板支撑' }];
    // 只有直接实例化时才加载；子类 VrmaPlayer 有自己的内置列表，避免误加载 FBX
    if (new.target === MixamoPlayer) {
      this._restored = this._restored.then(() => this._loadBuiltins());
    }
  }

  /** 等 IndexedDB 里的动作恢复完 */
  ready() {
    return this._restored;
  }

  async _loadBuiltins() {
    for (const item of this._builtins) {
      const url = item.url;
      const name = url.split('/').pop();
      const id = name.replace(/\.[^.]+$/, '');
      if (!this.clips.has(id)) {
        try {
          await this.addFromUrl(url, name);
        } catch (err) {
          console.warn('[mixamo] 内置动作加载失败', url, err);
          continue;
        }
      }
      // IndexedDB 恢复出来的 label 是文件名，这里统一改成中文显示名
      const clip = this.clips.get(id);
      if (clip && item.label) clip.label = item.label;
    }
    this.onChange?.();
  }

  list() {
    return [...this.clips.values()].map((c) => ({
      id: c.id,
      label: c.label,
      duration: c.duration,
      frames: c.frames,
    }));
  }

  status() {
    return {
      id: this.current?.id || null,
      label: this.current?.label || '',
      time: this.time,
      duration: this.current?.duration || 0,
      playing: this._playing,
      weight: this._weight,
    };
  }

  /* ---------- 导入 ---------- */

  async importFile(file) {
    const buffer = await file.arrayBuffer();
    const name = file.name || 'mixamo.fbx';
    const clip = await this._build(buffer, name);
    await this._save(buffer, name);
    this.onChange?.();
    return this.list().find((c) => c.id === clip.id);
  }

  async addFromUrl(url, name) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();
    const fileName = name || url.split('/').pop() || 'mixamo.fbx';
    const clip = await this._build(buffer, fileName);
    await this._save(buffer, fileName);
    this.onChange?.();
    return this.list().find((c) => c.id === clip.id);
  }

  async remove(id) {
    if (this.current?.id === id) {
      this.current = null;
      this._playing = false;
      this._weight = 0;
      this._wantWeight = 0;
    }
    this.clips.delete(id);
    try {
      const db = await this._db;
      if (db) await idbRequest(db, 'readwrite', (s) => s.delete(id));
    } catch {
      /* 忽略持久化失败 */
    }
    this.onChange?.();
  }

  async _save(buffer, fileName) {
    const id = fileName.replace(/\.[^.]+$/, '');
    try {
      const db = await this._db;
      if (!db) return;
      await idbRequest(db, 'readwrite', (s) => s.put({ id, name: fileName, buffer }));
    } catch {
      /* 存不进 IndexedDB 也能在当前会话使用 */
    }
  }

  async _restore() {
    try {
      const db = await this._db;
      if (!db) return;
      const records = await idbRequest(db, 'readonly', (s) => s.getAll());
      for (const rec of records || []) {
        if (!rec?.buffer) continue;
        try {
          const clip = await this._build(rec.buffer, rec.name || `${rec.id}.fbx`);
          this.clips.set(clip.id, clip);
        } catch (err) {
          console.warn('[mixamo] 恢复动作失败', rec.name, err);
        }
      }
      this.onChange?.();
    } catch {
      /* 没有 IndexedDB 就不恢复 */
    }
  }

  /* ---------- 解析 + 重定向 ---------- */

  async _build(buffer, fileName) {
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    let root;
    let animations = [];

    if (ext === 'glb' || ext === 'gltf') {
      const gltf = await new Promise((resolve, reject) => {
        new GLTFLoader().parse(buffer, '', resolve, reject);
      });
      root = gltf.scene;
      animations = gltf.animations || [];
    } else {
      root = new FBXLoader().parse(buffer, '');
      animations = root.animations || [];
    }

    const clip = animations[0];
    if (!clip) throw new Error('文件里没有动画数据');
    if (!this.rig) throw new Error('模型还没加载完');

    /* 找到源骨骼（Mixamo 命名） */
    const nodeByName = new Map();
    const srcBones = new Map(); // VRM 名 -> 源节点
    root.traverse((obj) => {
      if (!obj.name) return;
      const prev = nodeByName.get(obj.name);
      if (!prev || (!prev.isBone && obj.isBone)) nodeByName.set(obj.name, obj);
      const target = MIXAMO_MAP[normalizeName(obj.name)];
      if (!target || !this.rig.hasBone(target)) return;
      const current = srcBones.get(target);
      if (!current || (!current.isBone && obj.isBone)) srcBones.set(target, obj);
    });
    if (srcBones.size < 5) throw new Error('没识别到 Mixamo 骨骼，请确认是 mixamo.com 导出的 FBX');

    /* 顶点姿态（T-pose）世界旋转 */
    root.updateMatrixWorld(true);
    const restWorld = new Map();
    for (const [vrmName, node] of srcBones) {
      restWorld.set(vrmName, node.getWorldQuaternion(new THREE.Quaternion()));
    }

    /* 朝向修正：Mixamo 角色通常朝 +Z，VRM 朝 -Z。
       直接把世界空间的旋转/位移套过去，前倾会变成后仰。
       用 T-pose 左右上臂连线叉乘出模型前方，再算转到 VRM 前方（-Z）的 Y 轴旋转。 */
    const yawFix = new THREE.Quaternion();
    const lArm = srcBones.get('leftUpperArm');
    const rArm = srcBones.get('rightUpperArm');
    if (lArm && rArm) {
      const side = lArm.getWorldPosition(new THREE.Vector3())
        .sub(rArm.getWorldPosition(new THREE.Vector3()));
      side.y = 0;
      // 右手系：模型左侧 × 上 = 前方
      const fwd = new THREE.Vector3().crossVectors(side, new THREE.Vector3(0, 1, 0));
      if (fwd.lengthSq() > 1e-6) {
        fwd.normalize();
        yawFix.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(fwd.x, -fwd.z));
      }
    }
    _qFixInv.copy(yawFix).invert();

    /* 髋部世界位移（root motion）：Mixamo 的趴下/坐下/跳跃都靠它，只重定向旋转会悬空 */
    const hipsSrc = srcBones.get('hips');
    const restHipsWorld = new THREE.Vector3();
    // 0 表示量不出源/目标身高比，此时不做位移重定向，避免按错误单位把角色甩飞
    let hipsScale = 0;
    if (hipsSrc) {
      hipsSrc.getWorldPosition(restHipsWorld);
      const headSrc = srcBones.get('head');
      const tHips = this.rig.bones.get('hips');
      const tHead = this.rig.bones.get('head');
      if (headSrc && tHips && tHead) {
        const srcSpan = headSrc.getWorldPosition(_vA).distanceTo(restHipsWorld);
        tHips.getWorldPosition(_vB);
        tHead.getWorldPosition(_vC);
        const dstSpan = _vB.distanceTo(_vC);
        if (srcSpan > 1e-4 && dstSpan > 1e-4) hipsScale = dstSpan / srcSpan;
      }
    }

    /* 只取四元数轨道，手动采样，避免依赖 AnimationMixer 的名称绑定 */
    const tracks = [];
    const posTracks = [];
    for (const track of clip.tracks) {
      const isQuat = /\.quaternion$/.test(track.name);
      // 位置轨道也要采样：hips 的升降/前后位移决定了趴下、坐下、跳跃是否落地
      if (!isQuat && !/\.position$/.test(track.name)) continue;
      const parsed = THREE.PropertyBinding.parseTrackName(track.name);
      const node = nodeByName.get(parsed.nodeName);
      if (!node) continue;
      if (isQuat) tracks.push({ node, interpolant: track.createInterpolant() });
      else posTracks.push({ node, interpolant: track.createInterpolant() });
    }
    if (!tracks.length) throw new Error('动画里没有骨骼旋转轨道');

    const duration = Math.max(0.1, clip.duration || 1);
    const frames = Math.min(MAX_FRAMES, Math.max(2, Math.round(duration * FPS)));
    const step = duration / frames;
    const boneData = {};
    for (const vrmName of srcBones.keys()) boneData[vrmName] = new Float32Array(frames * 4);
    const hipsData = new Float32Array(frames * 3);

    const deltaWorld = new Map();

    for (let f = 0; f < frames; f += 1) {
      const t = f * step;
      for (const { node, interpolant } of tracks) {
        node.quaternion.fromArray(interpolant.evaluate(t));
      }
      for (const { node, interpolant } of posTracks) {
        node.position.fromArray(interpolant.evaluate(t));
      }
      root.updateMatrixWorld(true);

      deltaWorld.clear();
      for (const [vrmName, node] of srcBones) {
        node.getWorldQuaternion(_qWorld);
        _qRestInv.copy(restWorld.get(vrmName)).invert();
        _qDelta.multiplyQuaternions(_qWorld, _qRestInv);
        // F * delta * F⁻¹：把源模型世界朝向下的旋转换算到 VRM 朝向
        _qDelta.premultiply(yawFix).multiply(_qFixInv);
        deltaWorld.set(vrmName, _qDelta.clone());
      }

      for (const name of TARGET_ORDER) {
        const delta = deltaWorld.get(name);
        if (!delta) continue;

        // 找最近的、已映射的父骨骼，与 three-vrm 的 normalized rig 一致
        let parentName = TARGET_PARENT[name];
        let parentWorld = IDENTITY;
        while (parentName) {
          if (deltaWorld.has(parentName)) {
            parentWorld = deltaWorld.get(parentName);
            break;
          }
          parentName = TARGET_PARENT[parentName];
        }

        _qParentInv.copy(parentWorld).invert();
        _qLocal.multiplyQuaternions(_qParentInv, delta);
        const arr = boneData[name];
        const o = f * 4;
        arr[o] = _qLocal.x;
        arr[o + 1] = _qLocal.y;
        arr[o + 2] = _qLocal.z;
        arr[o + 3] = _qLocal.w;
      }

      if (hipsSrc && hipsScale > 0) {
        hipsSrc.getWorldPosition(_vA);
        _vA.sub(restHipsWorld).multiplyScalar(hipsScale).applyQuaternion(yawFix);
        const po = f * 3;
        hipsData[po] = _vA.x;
        hipsData[po + 1] = _vA.y;
        hipsData[po + 2] = _vA.z;
      }
    }

    disposeObject(root);

    const id = fileName.replace(/\.[^.]+$/, '');
    const result = {
      id,
      label: id,
      duration: frames / FPS,
      fps: FPS,
      frames,
      bones: boneData,
      hips: hipsSrc && hipsScale > 0 ? hipsData : null,
    };
    this.clips.set(id, result);
    return result;
  }

  /* ---------- 播放 ---------- */

  play(id, { loop = true, speed = 1, fade = 0.18 } = {}) {
    const clip = this.clips.get(id);
    if (!clip) throw new Error(`没有这个 Mixamo 动作：${id}`);
    this.onBeforePlay?.();
    this.current = clip;
    this.time = 0;
    this.loop = loop;
    this.speed = speed;
    this._playing = true;
    this._wantWeight = 1;
    this._fadeSpeed = 1 / Math.max(0.05, fade);
    this.onChange?.();
  }

  stop(fade = 0.2) {
    if (!this.current) return;
    this._playing = false;
    this._wantWeight = 0;
    this._fadeSpeed = 1 / Math.max(0.05, fade);
  }

  update(dt) {
    if (!this.current) return;

    if (this._playing) {
      this.time += dt * this.speed;
      const dur = this.current.duration;
      if (this.time >= dur) {
        if (this.loop) {
          this.time %= dur;
        } else {
          this.time = dur;
          this._playing = false;
          this._wantWeight = 0;
          this._fadeSpeed = 1 / 0.25;
        }
      }
    }

    const diff = this._wantWeight - this._weight;
    if (diff !== 0) {
      const stepWeight = dt * this._fadeSpeed;
      this._weight += Math.sign(diff) * Math.min(Math.abs(diff), stepWeight);
    }

    if (this._weight <= 0 && !this._wantWeight && !this._playing) {
      this.current = null;
      this.onChange?.();
      return;
    }
    if (this._weight <= 0.001) return;

    const clip = this.current;
    const frame = clamp(this.time * clip.fps, 0, clip.frames - 1);
    const i0 = Math.floor(frame);
    const i1 = Math.min(clip.frames - 1, i0 + 1);
    const alpha = frame - i0;
    const w = this._weight;

    for (const [name, arr] of Object.entries(clip.bones)) {
      const node = this.rig.bones.get(name);
      if (!node) continue;
      const o0 = i0 * 4;
      const o1 = i1 * 4;
      _qA.fromArray(arr, o0);
      _qB.fromArray(arr, o1);
      _qTarget.slerpQuaternions(_qA, _qB, alpha);
      if (w >= 0.999) node.quaternion.copy(_qTarget);
      else node.quaternion.slerp(_qTarget, w);
    }

    // 髋部升降/前后位移：趴下、坐下、跳跃类动作靠它落地
    if (clip.hips) {
      const hips = this.rig.bones.get('hips');
      if (hips) {
        const p0 = i0 * 3;
        const p1 = i1 * 3;
        _vA.fromArray(clip.hips, p0);
        _vB.fromArray(clip.hips, p1);
        _vC.lerpVectors(_vA, _vB, alpha).multiplyScalar(w);
        hips.position.copy(this.rig.hipsRest).add(_vC);
      }
    }
  }
}
