/**
 * 手型库：驱动 15 根手指关节（每只手）
 *
 * 实测本模型（VRoid VRM0，T-Pose 掌心向下）：
 *   手指绕局部 Z 轴正方向弯曲 = 朝掌心收拢，左右手一致。
 * 每根手指三节：Proximal / Intermediate / Distal，角度逐节递增。
 */

export const HAND_PRESETS = {
  relax: {
    label: '放松',
    fingers: {
      Index: [10, 12, 6],
      Middle: [12, 14, 7],
      Ring: [14, 15, 8],
      Little: [16, 16, 8],
      Thumb: [8, 6, 4],
    },
    thumbY: [10, 5, 2],
  },
  open: {
    label: '张开',
    fingers: {
      Index: [0, 0, 0],
      Middle: [0, 0, 0],
      Ring: [0, 0, 0],
      Little: [0, 0, 0],
      Thumb: [0, 0, 0],
    },
  },
  fist: {
    label: '握拳',
    fingers: {
      Index: [75, 90, 45],
      Middle: [80, 92, 48],
      Ring: [82, 92, 48],
      Little: [84, 92, 48],
      Thumb: [12, 8, 4],
    },
    thumbY: [90, 45, 20],
  },
  grip: {
    label: '虚握',
    fingers: {
      Index: [45, 55, 25],
      Middle: [48, 58, 26],
      Ring: [50, 58, 26],
      Little: [52, 58, 26],
      Thumb: [10, 6, 3],
    },
    thumbY: [70, 35, 16],
  },
  point: {
    label: '指向',
    fingers: {
      Index: [0, 0, 0],
      Middle: [78, 92, 46],
      Ring: [80, 92, 46],
      Little: [82, 92, 46],
      Thumb: [10, 6, 3],
    },
    thumbY: [80, 40, 18],
  },
  thumbsUp: {
    label: '点赞',
    fingers: {
      Index: [78, 92, 46],
      Middle: [80, 92, 48],
      Ring: [82, 92, 48],
      Little: [84, 92, 48],
      Thumb: [0, 0, 0],
    },
  },
};

const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
const JOINTS = ['Proximal', 'Intermediate', 'Distal'];

export function isFingerBone(name) {
  return /^(left|right)(Thumb|Index|Middle|Ring|Little)(Proximal|Intermediate|Distal)$/.test(name);
}

/** 生成某只手的手型骨骼角度（单位：度） */
export function makeHandPose(side, presetId = 'relax') {
  const preset = HAND_PRESETS[presetId] || HAND_PRESETS.relax;
  // 左右手的骨骼轴向是镜像的：右手向掌心弯曲是 -Z，左手是 +Z
  const curlSign = side === 'right' ? -1 : 1;
  // 拇指对掌的 Y 轴方向同样镜像
  const thumbYSign = side === 'right' ? -1 : 1;
  const pose = {};
  for (const finger of FINGERS) {
    const angles = preset.fingers[finger] || [0, 0, 0];
    const thumbY = finger === 'Thumb' ? preset.thumbY || [0, 0, 0] : [0, 0, 0];
    JOINTS.forEach((joint, i) => {
      pose[`${side}${finger}${joint}`] = {
        x: 0,
        y: (thumbY[i] || 0) * thumbYSign,
        z: angles[i] * curlSign,
      };
    });
  }
  return pose;
}
