import { makeHandPose } from './HandPoses.js';

/**
 * 程序化动作库
 *
 * 坐标系（模型朝 -Z，Y 上）：
 *   肩部：z 控制手臂放下/抬起（lower 正数=放下），y 控制水平前摆（horizontal），x 控制垂下后的前后摆动（forward）
 *   肘部：y 屈肘（自动分左右手）
 *   腕部/手指：手型由 HandPoses 提供，手指绕 z 弯曲
 *
 * 每个动作返回 { pose: {骨骼: {x,y,z}}, root: {x,y,z} }，角度单位为度。
 */

const TAU = Math.PI * 2;
const sin = Math.sin;
const cos = Math.cos;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => {
  const x = clamp01(v);
  return x * x * (3 - 2 * x);
};
const pulse = (t, duration, fadeIn = 0.22, hold = 0.5) => {
  const x = clamp01(t / duration);
  if (x < fadeIn) return smooth(x / fadeIn);
  if (x < fadeIn + hold) return 1;
  return 1 - smooth((x - fadeIn - hold) / (1 - fadeIn - hold));
};

/**
 * 单侧手臂：把解剖学参数换算成 normalized 骨骼的欧拉角
 * lower: 放下角度（0=T-Pose 水平，90=完全垂下，负数=向上抬）
 * horizontal: 水平向前摆（0=侧平举，90=指向正前）
 * forward: 垂下后向前摆（走路摆臂）
 * elbow: 屈肘角度
 * shoulder: 肩胛上提
 * twist: 小臂/手腕绕自身长轴旋转
 */
function arm(side, opts = {}) {
  const s = side === 'left' ? -1 : 1;
  const {
    lower = 76,
    horizontal = 0,
    forward = 0,
    elbow = 10,
    shoulder = 0,
    forearmTwist = 0,
    twist = 0,
    wristY = 0,
    wristZ = 0,
    hand = 'relax',
  } = opts;

  // 这个模型是长裙，手臂完全垂下会插进裙摆里；限制最大下垂角，保证手在裙外
  const lowerSafe = Math.min(lower, 60);

  return {
    [`${side}Shoulder`]: { x: 0, y: 0, z: s * shoulder },
    [`${side}UpperArm`]: { x: forward, y: s * horizontal, z: -s * lowerSafe },
    [`${side}LowerArm`]: { x: forearmTwist, y: s * elbow, z: 0 },
    [`${side}Hand`]: { x: twist, y: wristY, z: wristZ },
    ...makeHandPose(side, hand),
  };
}

/** 自然站姿（手臂垂下、手指微屈） */
function stance() {
  return {
    hips: { x: 0, y: 0, z: 0 },
    spine: { x: 0, y: 0, z: 0 },
    chest: { x: 0, y: 0, z: 0 },
    upperChest: { x: 0, y: 0, z: 0 },
    neck: { x: 0, y: 0, z: 0 },
    head: { x: 0, y: 0, z: 0 },
    leftUpperLeg: { x: 0, y: 0, z: 0 },
    rightUpperLeg: { x: 0, y: 0, z: 0 },
    leftLowerLeg: { x: 0, y: 0, z: 0 },
    rightLowerLeg: { x: 0, y: 0, z: 0 },
    leftFoot: { x: 0, y: 0, z: 0 },
    rightFoot: { x: 0, y: 0, z: 0 },
    ...arm('left', { lower: 60, forward: 10, elbow: 20, hand: 'relax' }),
    ...arm('right', { lower: 60, forward: 10, elbow: 20, hand: 'relax' }),
  };
}

const out = (pose, root = { x: 0, y: 0, z: 0 }) => ({ pose, root });

export const ACTIONS = {
  idle: {
    label: '待机',
    hint: '呼吸 / 重心微摆',
    fn(t) {
      const p = (t / 4) * TAU;
      const pose = stance();
      pose.spine.x = -1.2 + 1.3 * sin(p);
      pose.chest.x = -0.5 + 0.9 * sin(p + 0.3);
      pose.neck.x = 0.4 - 0.6 * sin(p + 0.4);
      pose.head.x = 0.8 * sin(p + 1.1);
      pose.head.y = 2.2 * sin(p * 0.5 + 0.7);
      pose.hips.x = 0.4 + 0.5 * sin(p);
      pose.hips.y = 0.8 * sin(p * 0.5);
      pose.leftUpperArm.z += 1.4 * sin(p + 0.5);
      pose.rightUpperArm.z -= 1.4 * sin(p + 0.5);
      pose.leftUpperArm.x += 1.2 * sin(p);
      pose.rightUpperArm.x += 1.2 * sin(p);
      return out(pose, { x: 0, y: 0.004 * sin(p), z: 0 });
    },
  },

  walk: {
    label: '走路',
    hint: '原地循环步态',
    fn(t) {
      const p = (t / 1.05) * TAU;
      const s = sin(p);
      const pose = stance();
      pose.leftUpperLeg.x = 26 * s;
      pose.rightUpperLeg.x = -26 * s;
      pose.leftLowerLeg.x = -8 - 20 * Math.max(0, sin(p + 0.7));
      pose.rightLowerLeg.x = -8 - 20 * Math.max(0, sin(p + Math.PI + 0.7));
      pose.leftFoot.x = 8 * Math.max(0, -s);
      pose.rightFoot.x = 8 * Math.max(0, s);
      pose.hips.y = 5 * s;
      pose.spine.y = -4 * s;
      pose.chest.y = -2 * s;
      pose.head.y = 3 * s;
      pose.head.x = -2;
      Object.assign(pose, arm('left', {
        lower: 76,
        forward: 4 - 22 * s,
        elbow: 12 + 10 * Math.max(0, -s),
        hand: 'relax',
      }));
      Object.assign(pose, arm('right', {
        lower: 76,
        forward: 4 + 22 * s,
        elbow: 12 + 10 * Math.max(0, s),
        hand: 'relax',
      }));
      return out(pose, { x: 0, y: 0.012 * Math.abs(cos(p)) - 0.006, z: 0 });
    },
  },

  run: {
    label: '跑步',
    hint: '前倾大摆臂',
    fn(t) {
      const p = (t / 0.68) * TAU;
      const s = sin(p);
      const pose = stance();
      pose.leftUpperLeg.x = 46 * s;
      pose.rightUpperLeg.x = -46 * s;
      pose.leftLowerLeg.x = -18 - 42 * Math.max(0, sin(p + 0.9));
      pose.rightLowerLeg.x = -18 - 42 * Math.max(0, sin(p + Math.PI + 0.9));
      pose.leftFoot.x = 10 * Math.max(0, -s);
      pose.rightFoot.x = 10 * Math.max(0, s);
      pose.spine.x = -12;
      pose.chest.x = -3;
      pose.neck.x = 4;
      pose.head.x = 7;
      pose.hips.y = 8 * s;
      pose.spine.y = -7 * s;
      Object.assign(pose, arm('left', {
        lower: 70,
        forward: 8 - 38 * s,
        elbow: 78,
        hand: 'fist',
      }));
      Object.assign(pose, arm('right', {
        lower: 70,
        forward: 8 + 38 * s,
        elbow: 78,
        hand: 'fist',
      }));
      return out(pose, { x: 0, y: 0.028 * Math.abs(cos(p)) - 0.014, z: 0 });
    },
  },

  wave: {
    label: '挥手',
    hint: '右臂举起摆动',
    fn(t) {
      const p = (t / 2) * TAU;
      const wave = sin(p * 2);
      const pose = stance();
      Object.assign(pose, arm('right', {
        lower: -55 + 3 * wave,
        horizontal: 10,
        forward: 4,
        elbow: 62 + 12 * wave,
        shoulder: 6,
        forearmTwist: 80,
        hand: 'open',
      }));
      pose.rightHand.y = 6 * wave;
      pose.head.z = -4;
      pose.head.y = -5;
      pose.head.x = 1;
      pose.spine.z = 1.5;
      pose.leftUpperArm.x += 2 * sin(p);
      return out(pose);
    },
  },

  bow: {
    label: '鞠躬',
    hint: '前倾并回正',
    fn(t) {
      const amount = pulse(t, 3.2, 0.25, 0.45);
      const pose = stance();
      pose.spine.x = -24 * amount;
      pose.chest.x = -14 * amount;
      pose.neck.x = -5 * amount;
      pose.head.x = -6 * amount;
      Object.assign(pose, arm('left', {
        lower: 74, forward: 4 + 12 * amount, elbow: 16, hand: 'relax',
      }));
      Object.assign(pose, arm('right', {
        lower: 74, forward: 4 + 12 * amount, elbow: 16, hand: 'relax',
      }));
      return out(pose, { x: 0, y: -0.02 * amount, z: 0 });
    },
  },

  nod: {
    label: '点头',
    hint: '连续点头',
    fn(t) {
      const p = (t / 1.7) * TAU;
      const amount = Math.max(0, sin(p)) ** 1.4;
      const pose = stance();
      pose.neck.x = -6 * amount;
      pose.head.x = -16 * amount;
      return out(pose);
    },
  },

  shake: {
    label: '摇头',
    hint: '左右摇头',
    fn(t) {
      const p = (t / 1.8) * TAU;
      const pose = stance();
      pose.neck.y = 7 * sin(p * 1.5);
      pose.head.y = 16 * sin(p * 1.5);
      pose.head.z = 3 * sin(p * 1.5 + 0.8);
      return out(pose);
    },
  },

  dance: {
    label: '跳舞',
    hint: '律动摆臂',
    fn(t) {
      const p = (t / 2.4) * TAU;
      const s = sin(p);
      const pose = stance();
      pose.hips.y = 12 * s;
      pose.spine.y = -9 * s;
      pose.spine.z = 5 * sin(p * 2);
      pose.chest.y = -5 * s;
      pose.head.y = 9 * s;
      pose.head.z = 5 * sin(p * 2 + 0.4);
      pose.head.x = 2 * sin(p * 2);
      pose.leftUpperLeg.x = 5 * sin(p * 2);
      pose.rightUpperLeg.x = -5 * sin(p * 2);
      pose.leftLowerLeg.x = -8 - 6 * Math.max(0, sin(p * 2));
      pose.rightLowerLeg.x = -8 - 6 * Math.max(0, -sin(p * 2));
      Object.assign(pose, arm('left', {
        lower: 76 - 52 * (0.5 + 0.5 * sin(p)),
        horizontal: 8,
        forward: 6,
        elbow: 30,
        hand: 'relax',
      }));
      Object.assign(pose, arm('right', {
        lower: 76 - 52 * (0.5 + 0.5 * sin(p + Math.PI)),
        horizontal: 8,
        forward: 6,
        elbow: 30,
        hand: 'relax',
      }));
      return out(pose, { x: 0, y: 0.02 * Math.abs(sin(p * 2)) - 0.01, z: 0 });
    },
  },

  sit: {
    label: '坐下',
    hint: '屈膝坐姿',
    fn(t) {
      const p = (t / 2.5) * TAU;
      const pose = stance();
      pose.leftUpperLeg.x = 84;
      pose.rightUpperLeg.x = 84;
      pose.leftUpperLeg.y = 7;
      pose.rightUpperLeg.y = -7;
      pose.leftLowerLeg.x = -86;
      pose.rightLowerLeg.x = -86;
      pose.leftFoot.x = 8;
      pose.rightFoot.x = 8;
      pose.spine.x = -4 + 0.8 * sin(p);
      pose.chest.x = -2;
      pose.head.x = 1.5 * sin(p + 0.5);
      Object.assign(pose, arm('left', {
        lower: 64, forward: 20, elbow: 40, hand: 'relax',
      }));
      Object.assign(pose, arm('right', {
        lower: 64, forward: 20, elbow: 40, hand: 'relax',
      }));
      return out(pose, { x: 0, y: -0.52, z: 0.02 });
    },
  },

  jump: {
    label: '跳跃',
    hint: '起跳 / 腾空',
    fn(t) {
      const p = (t / 1.15) * TAU;
      const air = Math.max(0, sin(p));
      const pose = stance();
      pose.leftUpperLeg.x = 18 * air;
      pose.rightUpperLeg.x = 18 * air;
      pose.leftLowerLeg.x = -44 * air;
      pose.rightLowerLeg.x = -44 * air;
      pose.leftFoot.x = 10 * air;
      pose.rightFoot.x = 10 * air;
      pose.spine.x = -4 * air;
      pose.head.x = 2 * air;
      Object.assign(pose, arm('left', {
        lower: 76 - 30 * air,
        horizontal: 7,
        forward: 6,
        elbow: 18,
        hand: 'fist',
      }));
      Object.assign(pose, arm('right', {
        lower: 76 - 30 * air,
        horizontal: 7,
        forward: 6,
        elbow: 18,
        hand: 'fist',
      }));
      return out(pose, { x: 0, y: 0.026 + 0.2 * air, z: 0 });
    },
  },

  clap: {
    label: '鼓掌',
    hint: '双手合击',
    fn(t) {
      const p = (t / 0.9) * TAU;
      const hit = 0.5 + 0.5 * cos(p * 2);
      const pose = stance();
      pose.head.x = -2;
      pose.spine.x = -2;
      Object.assign(pose, arm('left', {
        lower: 5,
        horizontal: 94 + 5 * hit,
        elbow: 6,
        forearmTwist: -90,
        hand: 'open',
      }));
      Object.assign(pose, arm('right', {
        lower: 5,
        horizontal: 94 + 5 * hit,
        elbow: 6,
        forearmTwist: 90,
        hand: 'open',
      }));
      return out(pose);
    },
  },

  point: {
    label: '指向',
    hint: '右手指向前方',
    fn(t) {
      const p = (t / 3) * TAU;
      const pose = stance();
      Object.assign(pose, arm('right', {
        lower: 4,
        horizontal: 80,
        elbow: 4,
        hand: 'point',
      }));
      pose.spine.y = -6;
      pose.head.y = -8;
      pose.head.x = 1.5 * sin(p);
      pose.leftUpperArm.x += 1.5 * sin(p);
      return out(pose);
    },
  },

  shrug: {
    label: '耸肩',
    hint: '摊手无奈',
    fn(t) {
      const p = (t / 2) * TAU;
      const pose = stance();
      Object.assign(pose, arm('left', {
        lower: 40,
        horizontal: 12,
        elbow: 58,
        shoulder: 8,
        hand: 'open',
      }));
      Object.assign(pose, arm('right', {
        lower: 40,
        horizontal: 12,
        elbow: 58,
        shoulder: 8,
        hand: 'open',
      }));
      pose.head.z = 5;
      pose.head.x = 3;
      pose.head.y = 1.5 * sin(p);
      return out(pose);
    },
  },

  think: {
    label: '思考',
    hint: '手托下巴',
    fn(t) {
      const p = (t / 3) * TAU;
      const pose = stance();
      Object.assign(pose, arm('right', {
        lower: 44,
        horizontal: 18,
        forward: 8,
        elbow: 96,
        hand: 'grip',
      }));
      pose.head.x = 4 + 1.5 * sin(p);
      pose.head.z = 6;
      pose.head.y = -6;
      pose.spine.x = -2;
      pose.leftUpperArm.z = 70;
      return out(pose);
    },
  },
};

export const ACTION_LIST = Object.entries(ACTIONS).map(([id, a]) => ({
  id,
  label: a.label,
  hint: a.hint,
}));
