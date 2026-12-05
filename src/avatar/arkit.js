/**
 * ARKit 52 定义 + VRoid 形态键映射
 *
 * 说明：
 * - 上层代码统一按 ARKit 52 的名字传权重（0~1），与 GWT 的 FACS/AU 输出对齐。
 * - 如果模型本身带原生 ARKit 形态键（Blender + HANA_Tool 导出的 GLB），直接驱动原生键。
 * - 当前 VRoid 模型没有 ARKit 键，则用 FALLBACK 表映射到 VRoid 的 Fcl_* 形态键。
 */

export const ARKIT_BLENDSHAPES = [
  // 眼睛 / 视线
  { name: 'eyeBlinkLeft', group: 'eyes', zh: '左眼眨眼' },
  { name: 'eyeBlinkRight', group: 'eyes', zh: '右眼眨眼' },
  { name: 'eyeLookDownLeft', group: 'gaze', zh: '左眼下看' },
  { name: 'eyeLookDownRight', group: 'gaze', zh: '右眼下看' },
  { name: 'eyeLookInLeft', group: 'gaze', zh: '左眼内看' },
  { name: 'eyeLookInRight', group: 'gaze', zh: '右眼内看' },
  { name: 'eyeLookOutLeft', group: 'gaze', zh: '左眼外看' },
  { name: 'eyeLookOutRight', group: 'gaze', zh: '右眼外看' },
  { name: 'eyeLookUpLeft', group: 'gaze', zh: '左眼上看' },
  { name: 'eyeLookUpRight', group: 'gaze', zh: '右眼上看' },
  { name: 'eyeSquintLeft', group: 'eyes', zh: '左眼眯' },
  { name: 'eyeSquintRight', group: 'eyes', zh: '右眼眯' },
  { name: 'eyeWideLeft', group: 'eyes', zh: '左眼睁大' },
  { name: 'eyeWideRight', group: 'eyes', zh: '右眼睁大' },

  // 眉毛
  { name: 'browDownLeft', group: 'brows', zh: '左眉下压' },
  { name: 'browDownRight', group: 'brows', zh: '右眉下压' },
  { name: 'browInnerUp', group: 'brows', zh: '眉头内上' },
  { name: 'browOuterUpLeft', group: 'brows', zh: '左眉尾上' },
  { name: 'browOuterUpRight', group: 'brows', zh: '右眉尾上' },

  // 下颌
  { name: 'jawForward', group: 'jaw', zh: '下颌前伸' },
  { name: 'jawLeft', group: 'jaw', zh: '下颌左移' },
  { name: 'jawOpen', group: 'jaw', zh: '张嘴' },
  { name: 'jawRight', group: 'jaw', zh: '下颌右移' },

  // 嘴
  { name: 'mouthClose', group: 'mouth', zh: '闭嘴' },
  { name: 'mouthDimpleLeft', group: 'mouth', zh: '左酒窝' },
  { name: 'mouthDimpleRight', group: 'mouth', zh: '右酒窝' },
  { name: 'mouthFrownLeft', group: 'mouth', zh: '左嘴角下' },
  { name: 'mouthFrownRight', group: 'mouth', zh: '右嘴角下' },
  { name: 'mouthFunnel', group: 'mouth', zh: '嘴成漏斗' },
  { name: 'mouthLeft', group: 'mouth', zh: '嘴左移' },
  { name: 'mouthLowerDownLeft', group: 'mouth', zh: '左下唇下' },
  { name: 'mouthLowerDownRight', group: 'mouth', zh: '右下唇下' },
  { name: 'mouthPressLeft', group: 'mouth', zh: '左唇压紧' },
  { name: 'mouthPressRight', group: 'mouth', zh: '右唇压紧' },
  { name: 'mouthPucker', group: 'mouth', zh: '撅嘴' },
  { name: 'mouthRight', group: 'mouth', zh: '嘴右移' },
  { name: 'mouthRollLower', group: 'mouth', zh: '下唇内卷' },
  { name: 'mouthRollUpper', group: 'mouth', zh: '上唇内卷' },
  { name: 'mouthShrugLower', group: 'mouth', zh: '下唇上耸' },
  { name: 'mouthShrugUpper', group: 'mouth', zh: '上唇上耸' },
  { name: 'mouthSmileLeft', group: 'mouth', zh: '左嘴角上' },
  { name: 'mouthSmileRight', group: 'mouth', zh: '右嘴角上' },
  { name: 'mouthStretchLeft', group: 'mouth', zh: '左嘴角拉伸' },
  { name: 'mouthStretchRight', group: 'mouth', zh: '右嘴角拉伸' },
  { name: 'mouthUpperUpLeft', group: 'mouth', zh: '左上唇上' },
  { name: 'mouthUpperUpRight', group: 'mouth', zh: '右上唇上' },

  // 脸颊 / 鼻子 / 舌头
  { name: 'cheekPuff', group: 'cheek', zh: '脸颊鼓起' },
  { name: 'cheekSquintLeft', group: 'cheek', zh: '左颊上提' },
  { name: 'cheekSquintRight', group: 'cheek', zh: '右颊上提' },
  { name: 'noseSneerLeft', group: 'cheek', zh: '左鼻翼上提' },
  { name: 'noseSneerRight', group: 'cheek', zh: '右鼻翼上提' },
  { name: 'tongueOut', group: 'cheek', zh: '伸舌头' },
];

export const ARKIT_GROUPS = [
  { id: 'eyes', label: '眼睛 / 眨眼' },
  { id: 'gaze', label: '视线（驱动眼球骨骼）' },
  { id: 'brows', label: '眉毛' },
  { id: 'jaw', label: '下颌' },
  { id: 'mouth', label: '嘴部' },
  { id: 'cheek', label: '脸颊 / 鼻 / 舌' },
];

export const ARKIT_BY_NAME = Object.fromEntries(ARKIT_BLENDSHAPES.map((b) => [b.name, b]));

/**
 * ARKit → VRoid Fcl_* 形态键的近似映射。
 * 每项为 [形态键名, 权重缩放]，多个目标会叠加后截断到 1。
 * VRoid 没有单侧细节键（如嘴角单独上扬），这里做整体近似。
 */
export const VRM_TARGET_FALLBACK = {
  eyeBlinkLeft: [['Fcl_EYE_Close_L', 1]],
  eyeBlinkRight: [['Fcl_EYE_Close_R', 1]],

  eyeSquintLeft: [['Fcl_EYE_Joy_L', 0.85]],
  eyeSquintRight: [['Fcl_EYE_Joy_R', 0.85]],
  eyeWideLeft: [['Fcl_EYE_Surprised', 0.7], ['Fcl_EYE_Spread', 0.35]],
  eyeWideRight: [['Fcl_EYE_Surprised', 0.7], ['Fcl_EYE_Spread', 0.35]],

  browDownLeft: [['Fcl_BRW_Angry', 0.8]],
  browDownRight: [['Fcl_BRW_Angry', 0.8]],
  browInnerUp: [['Fcl_BRW_Sorrow', 0.9]],
  browOuterUpLeft: [['Fcl_BRW_Surprised', 0.55]],
  browOuterUpRight: [['Fcl_BRW_Surprised', 0.55]],

  jawOpen: [['Fcl_MTH_A', 1]],
  mouthClose: [['Fcl_MTH_Close', 1]],
  mouthFunnel: [['Fcl_MTH_O', 0.75], ['Fcl_MTH_Small', 0.3]],
  mouthPucker: [['Fcl_MTH_U', 0.85], ['Fcl_MTH_Small', 0.35]],
  mouthDimpleLeft: [['Fcl_MTH_Fun', 0.5]],
  mouthDimpleRight: [['Fcl_MTH_Fun', 0.5]],
  mouthFrownLeft: [['Fcl_MTH_Sorrow', 0.7]],
  mouthFrownRight: [['Fcl_MTH_Sorrow', 0.7]],
  mouthLowerDownLeft: [['Fcl_MTH_Down', 0.8]],
  mouthLowerDownRight: [['Fcl_MTH_Down', 0.8]],
  mouthPressLeft: [['Fcl_MTH_Close', 0.5]],
  mouthPressRight: [['Fcl_MTH_Close', 0.5]],
  mouthSmileLeft: [['Fcl_MTH_Joy', 0.7]],
  mouthSmileRight: [['Fcl_MTH_Joy', 0.7]],
  mouthStretchLeft: [['Fcl_MTH_SkinFung_L', 0.8]],
  mouthStretchRight: [['Fcl_MTH_SkinFung_R', 0.8]],
  mouthUpperUpLeft: [['Fcl_MTH_Up', 0.8]],
  mouthUpperUpRight: [['Fcl_MTH_Up', 0.8]],
  cheekSquintLeft: [['Fcl_EYE_Joy_L', 0.3]],
  cheekSquintRight: [['Fcl_EYE_Joy_R', 0.3]],
};

/** 没有对应形变的目标（视线、脸颊、鼻翼、舌头等由骨骼或其他方式处理） */
export const ARKIT_UNMAPPED = new Set([
  'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight',
  'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight',
  'jawForward', 'jawLeft', 'jawRight', 'mouthLeft', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'cheekPuff', 'noseSneerLeft', 'noseSneerRight', 'tongueOut',
]);

export const EMOTION_PRESETS = [
  { id: 'neutral', label: '平静', morph: 'Fcl_ALL_Neutral' },
  { id: 'joy', label: '开心', morph: 'Fcl_ALL_Joy' },
  { id: 'fun', label: '活泼', morph: 'Fcl_ALL_Fun' },
  { id: 'angry', label: '生气', morph: 'Fcl_ALL_Angry' },
  { id: 'sorrow', label: '难过', morph: 'Fcl_ALL_Sorrow' },
  { id: 'surprised', label: '惊讶', morph: 'Fcl_ALL_Surprised' },
];

export const VISEME_TARGETS = {
  A: 'Fcl_MTH_A',
  I: 'Fcl_MTH_I',
  U: 'Fcl_MTH_U',
  E: 'Fcl_MTH_E',
  O: 'Fcl_MTH_O',
  CLOSE: 'Fcl_MTH_Close',
  SMALL: 'Fcl_MTH_Small',
};

/** 视线类 ARKit 权重 → 眼球偏转（度）的合成方向 */
export function gazeFromARKit(w) {
  const g = (n) => w[n] || 0;
  const yawIn = (g('eyeLookOutLeft') + g('eyeLookInRight')) - (g('eyeLookInLeft') + g('eyeLookOutRight'));
  const pitchIn = (g('eyeLookUpLeft') + g('eyeLookUpRight')) - (g('eyeLookDownLeft') + g('eyeLookDownRight'));
  const yaw = Math.max(-1, Math.min(1, yawIn * 0.6)) * 26;
  const pitch = Math.max(-1, Math.min(1, pitchIn * 0.6)) * 20;
  return { yaw, pitch };
}
