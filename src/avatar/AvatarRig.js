import * as THREE from 'three';
import { isFingerBone, makeHandPose } from './HandPoses.js';

const DEG = THREE.MathUtils.degToRad;

/** A-pose / 动作库可用的骨骼（normalized humanoid 名称） */
export const BONE_LABELS = {
  hips: '髋（根）',
  spine: '脊柱',
  chest: '胸',
  upperChest: '上胸',
  neck: '颈',
  head: '头',
  leftEye: '左眼球',
  rightEye: '右眼球',
  leftShoulder: '左肩',
  rightShoulder: '右肩',
  leftUpperArm: '左上臂',
  rightUpperArm: '右上臂',
  leftLowerArm: '左前臂',
  rightLowerArm: '右前臂',
  leftHand: '左手',
  rightHand: '右手',
  leftUpperLeg: '左大腿',
  rightUpperLeg: '右大腿',
  leftLowerLeg: '左小腿',
  rightLowerLeg: '右小腿',
  leftFoot: '左脚',
  rightFoot: '右脚',
  leftToes: '左脚趾',
  rightToes: '右脚趾',
  leftThumbProximal: '左拇指',
  rightThumbProximal: '右拇指',
  leftIndexProximal: '左食指',
  rightIndexProximal: '右食指',
};

const ALL_HUMAN_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftEye', 'rightEye',
  'leftShoulder', 'rightShoulder',
  'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
  'leftHand', 'rightHand',
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
  'leftFoot', 'rightFoot', 'leftToes', 'rightToes',
  'leftThumbProximal', 'leftThumbIntermediate', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  'rightThumbProximal', 'rightThumbIntermediate', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
];

/**
 * 骨骼层：
 * - 手动层 manual：直接设置的角度（度），会与动作层叠加
 * - 动作层由 MotionPlayer 每帧写入
 * - 所有旋转都写在 normalized humanoid 骨骼上，角度单位=度
 *
 * 本模型朝向 -Z（VRoid/VRM0），约定：
 *   +Y 上，-Z 前，-X 为角色左侧
 *   上臂 z 正 = 左臂放下 / 右臂抬起
 *   上臂 x 正 = 手臂向前摆
 *   大腿 x 正 = 腿向前摆
 *   脊柱 x 负 = 身体前倾
 */
export class AvatarRig {
  constructor(vrm) {
    this.vrm = vrm;
    this.bones = new Map();
    for (const name of ALL_HUMAN_BONES) {
      const node = vrm.humanoid?.getNormalizedBoneNode(name);
      if (node) this.bones.set(name, node);
    }

    this.hipsRest = this.bones.has('hips')
      ? this.bones.get('hips').position.clone()
      : new THREE.Vector3();

    // 前臂/手的旋转顺序：先绕自身长轴扭转（x），再屈肘（y），避免欧拉角互相干扰
    for (const name of ['leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand']) {
      const node = this.bones.get(name);
      if (node) node.rotation.order = 'YXZ';
    }

    this.manual = new Map(); // bone -> {x,y,z} 度
    this.manualRoot = new THREE.Vector3();
    this.handOverride = { left: false, right: false };

    this._acc = new Map();
    this._zero = { x: 0, y: 0, z: 0 };
  }

  hasBone(name) {
    return this.bones.has(name);
  }

  /** 设置手动骨骼角度（度），mode: 'set' | 'add' */
  setBone(name, rotation, { mode = 'set' } = {}) {
    if (!this.bones.has(name)) return this;
    if (isFingerBone(name)) {
      this.handOverride[name.startsWith('left') ? 'left' : 'right'] = true;
    }
    const cur = this.manual.get(name) || { x: 0, y: 0, z: 0 };
    if (mode === 'add') {
      this.manual.set(name, {
        x: cur.x + (rotation.x || 0),
        y: cur.y + (rotation.y || 0),
        z: cur.z + (rotation.z || 0),
      });
    } else {
      this.manual.set(name, {
        x: rotation.x || 0,
        y: rotation.y || 0,
        z: rotation.z || 0,
      });
    }
    return this;
  }

  /** 批量设置：pose = { head: {x: -5}, leftUpperArm: {z: 20} } */
  setPose(pose, opts) {
    for (const [bone, rotation] of Object.entries(pose || {})) this.setBone(bone, rotation, opts);
    return this;
  }

  /** 设置整只手的手型：relax / open / fist / grip / point / thumbsUp */
  setHand(side, presetId) {
    if (side !== 'left' && side !== 'right') return this;
    const handPose = makeHandPose(side, presetId);
    for (const [bone, rot] of Object.entries(handPose)) {
      this.setBone(bone, rot);
    }
    this.handOverride[side] = true;
    return this;
  }

  /** 恢复该手为动作自带手型 */
  clearHand(side) {
    for (const bone of [...this.manual.keys()]) {
      if (bone.startsWith(side) && isFingerBone(bone)) this.manual.delete(bone);
    }
    this.handOverride[side] = false;
    return this;
  }

  clearHands() {
    this.clearHand('left');
    this.clearHand('right');
    return this;
  }

  getManualBone(name) {
    return this.manual.get(name) || { x: 0, y: 0, z: 0 };
  }

  /** 清除手动角度，回到 T-Pose */
  resetPose() {
    this.manual.clear();
    this.manualRoot.set(0, 0, 0);
    this.handOverride.left = false;
    this.handOverride.right = false;
    return this;
  }

  /** 根节点位移（米）：y 上 / x 左右 / z 前后（模型正面为 -Z） */
  setRoot(offset) {
    this.manualRoot.set(offset.x || 0, offset.y || 0, offset.z || 0);
    return this;
  }

  /** 没有 VRM lookAt applier 时的眼球驱动兜底 */
  applyEyeGaze(yawDeg, pitchDeg) {
    for (const name of ['leftEye', 'rightEye']) {
      const node = this.bones.get(name);
      if (node) node.rotation.set(DEG(pitchDeg), DEG(yawDeg), 0);
    }
  }

  /** 每帧：动作层 + 手动层 + 视线 → normalized 骨骼 */
  applyFrame(motionPose = {}, motionRoot = null) {
    for (const node of this.bones.values()) {
      node.rotation.set(0, 0, 0);
    }

    for (const [name, rot] of this.manual) {
      const node = this.bones.get(name);
      if (!node) continue;
      node.rotation.set(DEG(rot.x), DEG(rot.y), DEG(rot.z));
    }

    if (motionPose) {
      for (const [name, rot] of Object.entries(motionPose)) {
        if (isFingerBone(name)) {
          const side = name.startsWith('left') ? 'left' : 'right';
          if (this.handOverride[side]) continue;
        }
        const node = this.bones.get(name);
        if (!node) continue;
        node.rotation.x += DEG(rot.x || 0);
        node.rotation.y += DEG(rot.y || 0);
        node.rotation.z += DEG(rot.z || 0);
      }
    }

    const hips = this.bones.get('hips');
    if (hips) {
      hips.position.copy(this.hipsRest);
      if (motionRoot) hips.position.add(motionRoot);
      hips.position.add(this.manualRoot);
    }
  }
}
