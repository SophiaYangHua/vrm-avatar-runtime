import * as THREE from 'three';
import { ACTIONS, ACTION_LIST } from './MotionLibrary.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * 动作播放器：支持动作切换交叉淡入淡出、速度、暂停。
 * 所有动作都是程序化生成，不依赖任何关键帧文件。
 */
export class MotionPlayer {
  constructor(rig) {
    this.rig = rig;
    this.speed = 1;
    this.paused = false;
    this.layers = []; // { id, time, weight, target, fadeTime, fadeDur }
    this.currentId = null;
    this.onChange = null;
  }

  get actions() {
    return ACTION_LIST;
  }

  get currentLabel() {
    return this.currentId ? ACTIONS[this.currentId]?.label || this.currentId : '无';
  }

  play(id, { fade = 0.3, speed = null, startAt = 0, restart = false } = {}) {
    const def = ACTIONS[id];
    if (!def) throw new Error(`未知动作: ${id}`);
    if (this.currentId === id && !restart) return this;

    for (const layer of this.layers) {
      layer.target = 0;
      layer.fadeDur = Math.max(0.001, fade);
    }
    this.layers = this.layers.filter((l) => l.weight > 0.001);

    const layer = {
      id,
      time: startAt,
      weight: 0,
      target: 1,
      fadeTime: 0,
      fadeDur: Math.max(0.001, fade),
    };
    this.layers.push(layer);
    this.currentId = id;
    if (speed != null) this.speed = speed;
    this.onChange?.();
    return this;
  }

  stop(fade = 0.25) {
    for (const layer of this.layers) {
      layer.target = 0;
      layer.fadeDur = Math.max(0.001, fade);
    }
    this.currentId = null;
    this.onChange?.();
    return this;
  }

  setSpeed(value) {
    this.speed = value;
    return this;
  }

  setPaused(value) {
    this.paused = value;
    return this;
  }

  /** 调试用：直接设定当前动作的播放时间并暂停 */
  freezeAt(seconds) {
    const layer = this.layers[this.layers.length - 1];
    if (!layer) return this;
    layer.time = seconds;
    this.paused = true;
    return this;
  }

  update(dt) {
    if (!this.paused) {
      for (const layer of this.layers) layer.time += dt * this.speed;
    }

    for (const layer of this.layers) {
      const step = dt / layer.fadeDur;
      if (layer.target > layer.weight) {
        layer.weight = Math.min(layer.target, layer.weight + step);
      } else if (layer.target < layer.weight) {
        layer.weight = Math.max(layer.target, layer.weight - step);
      }
    }

    const pose = {};
    const root = new THREE.Vector3();
    let total = 0;

    for (const layer of this.layers) {
      if (layer.weight <= 0.001) continue;
      const def = ACTIONS[layer.id];
      if (!def) continue;
      const { pose: p, root: r } = def.fn(layer.time);
      const w = layer.weight;
      total += w;
      for (const [bone, rot] of Object.entries(p)) {
        const target = pose[bone] || (pose[bone] = { x: 0, y: 0, z: 0 });
        target.x += rot.x * w;
        target.y += rot.y * w;
        target.z += rot.z * w;
      }
      root.x += r.x * w;
      root.y += r.y * w;
      root.z += r.z * w;
    }

    if (total > 0 && Math.abs(total - 1) > 0.001) {
      const k = 1 / total;
      for (const rot of Object.values(pose)) {
        rot.x *= k;
        rot.y *= k;
        rot.z *= k;
      }
      root.multiplyScalar(k);
    }

    this.rig.applyFrame(pose, root);

    const before = this.layers.length;
    this.layers = this.layers.filter((l) => !(l.target <= 0 && l.weight <= 0.001));
    if (before !== this.layers.length && this.layers.length === 0 && !this.currentId) {
      this.onChange?.();
    }
  }
}
