import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
  createVRMAnimationClip,
} from '@pixiv/three-vrm-animation';
import { MixamoPlayer } from './MixamoPlayer.js';
import { asset } from '../asset.js';

const FPS = 30;
const MAX_FRAMES = 4000;

/**
 * VRMA（VRM Animation）播放器：
 * - 读取 .vrma 文件，用 three-vrm-animation 转成 VRM 骨骼轨道
 * - 采样成四元数参数后复用 MixamoPlayer 的播放/淡入淡出/持久化逻辑
 */

export class VrmaPlayer extends MixamoPlayer {
  constructor(opts = {}) {
    super({ ...opts, dbName: opts.dbName || 'vrm-avatar-vrma' });
    // 内置动作来源：
    // - VRMA_sample：three-vrm 官方示例（pixiv/three-vrm, MIT）
    // - idle-maid / idle-sitting / grabbed：Desktop Homunculus 官方素材包 @hmcs/assets（MIT AND CC-BY-4.0）
    this._builtins = opts.builtins || [
      asset('motions/vrma/VRMA_sample.vrma'),
      asset('motions/vrma/idle-maid.vrma'),
      asset('motions/vrma/idle-sitting.vrma'),
      asset('motions/vrma/grabbed.vrma'),
    ];

    // 动画可能带 lookAt 轨道，提前建好代理避免 three-vrm 每次导入都警告
    if (this.vrm?.lookAt && !this.vrm.scene.children.some((o) => o.name === 'VRMLookAtQuaternionProxy')) {
      const proxy = new VRMLookAtQuaternionProxy(this.vrm.lookAt);
      proxy.name = 'VRMLookAtQuaternionProxy';
      this.vrm.scene.add(proxy);
    }

    this._restored = this._restored.then(() => this._loadBuiltins());
  }

  async _loadBuiltins() {
    for (const url of this._builtins) {
      const name = url.split('/').pop();
      const id = name.replace(/\.[^.]+$/, '');
      if (this.clips.has(id)) continue;
      try {
        await this.addFromUrl(url, name);
      } catch (err) {
        console.warn('[vrma] 内置动作加载失败', url, err);
      }
    }
  }

  async _build(buffer, fileName) {
    const gltf = await new Promise((resolve, reject) => {
      new GLTFLoader()
        .register((parser) => new VRMAnimationLoaderPlugin(parser))
        .parse(buffer, '', resolve, reject);
    });
    const animations = gltf.userData?.vrmAnimations || [];
    const animation = animations[0];
    if (!animation) throw new Error('不是 VRM Animation 文件（缺少 VRMC_vrm_animation 扩展）');
    if (!this.vrm) throw new Error('模型还没加载完');

    const clip = createVRMAnimationClip(animation, this.vrm);

    // 轨道名是 normalized 骨骼节点名，反查成 humanoid 名称
    const nodeToBone = new Map();
    for (const [boneName, node] of this.rig.bones) nodeToBone.set(node.name, boneName);

    const tracks = [];
    for (const track of clip.tracks) {
      if (!/\.quaternion$/.test(track.name)) continue;
      const parsed = THREE.PropertyBinding.parseTrackName(track.name);
      const boneName = nodeToBone.get(parsed.nodeName);
      if (!boneName) continue;
      tracks.push({ boneName, interpolant: track.createInterpolant() });
    }
    if (!tracks.length) throw new Error('动作里没有匹配到 VRM 骨骼');

    const duration = Math.max(0.1, clip.duration || animation.duration || 1);
    const frames = Math.min(MAX_FRAMES, Math.max(2, Math.round(duration * FPS) + 1));
    const step = duration / (frames - 1);
    const boneData = {};
    for (const track of tracks) boneData[track.boneName] = new Float32Array(frames * 4);

    for (let f = 0; f < frames; f += 1) {
      const t = Math.min(duration, f * step);
      for (const track of tracks) {
        const v = track.interpolant.evaluate(t);
        const arr = boneData[track.boneName];
        const o = f * 4;
        arr[o] = v[0];
        arr[o + 1] = v[1];
        arr[o + 2] = v[2];
        arr[o + 3] = v[3];
      }
    }

    const id = fileName.replace(/\.[^.]+$/, '');
    const result = { id, label: id, duration, fps: FPS, frames, bones: boneData };
    this.clips.set(id, result);
    return result;
  }
}
