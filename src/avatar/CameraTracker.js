import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { asset } from '../asset.js';

/**
 * 摄像头人脸追踪（MediaPipe Face Landmarker）
 *
 * 输出人脸在画面中的位置（归一化），交给 Autonomy 换算成视线方向：
 *   face.nx / ny  已经按“自拍镜像”处理，-1 = 画面左，+1 = 画面右
 *   face.visible  当前帧是否检测到人脸
 *
 * 只做位置追踪，不上传任何画面；模型与 wasm 都在本地 public 目录。
 */
export class CameraTracker {
  constructor({ onUpdate = null } = {}) {
    this.onUpdate = onUpdate;
    this.video = null;
    this.active = false;
    this.ready = false;
    this.stream = null;
    this.landmarker = null;
    this.raf = 0;
    this.lastVideoTime = -1;
    this.lastTs = 0;
    this.fps = 0;
    this._frames = 0;
    this._fpsAt = 0;
    this.error = null;
    this.statusText = '未开启';

    this.face = {
      visible: false,
      nx: 0,
      ny: 0,
      x: 0.5,
      y: 0.5,
      at: 0,
    };
  }

  async start(videoEl) {
    if (this.active) return true;
    if (videoEl) this.video = videoEl;
    if (!this.video) throw new Error('缺少摄像头预览元素');
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前环境不支持摄像头（需要 https 或 localhost）');
    }

    try {
      this.statusText = '正在请求摄像头权限…';
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
          facingMode: 'user',
        },
        audio: false,
      });
      this.video.srcObject = this.stream;
      this.video.muted = true;
      await this.video.play();

      this.statusText = '正在加载人脸模型…';
      const fileset = await FilesetResolver.forVisionTasks(asset('mediapipe/wasm'));
      const options = {
        baseOptions: {
          modelAssetPath: asset('models/face_landmarker.task'),
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numFaces: 1,
      };
      try {
        this.landmarker = await FaceLandmarker.createFromOptions(fileset, options);
      } catch {
        // 某些核显/无头环境没有 GPU delegate，退回 CPU
        options.baseOptions.delegate = 'CPU';
        this.landmarker = await FaceLandmarker.createFromOptions(fileset, options);
      }

      this.active = true;
      this.ready = true;
      this.error = null;
      this.statusText = '人脸追踪中';
      this._frames = 0;
      this._fpsAt = performance.now();
      this._loop();
      return true;
    } catch (err) {
      this.active = false;
      this.ready = false;
      this.error = err;
      this.statusText = `摄像头不可用：${err.message}`;
      this._release();
      throw err;
    }
  }

  stop() {
    this.active = false;
    this.ready = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this._release();
    this.face.visible = false;
    this.face.at = 0;
    this.statusText = '未开启';
    this.onUpdate?.(this.face);
  }

  _release() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      try {
        this.video.pause();
      } catch { /* ignore */ }
      this.video.srcObject = null;
    }
  }

  _loop = () => {
    if (!this.active) return;
    this.raf = requestAnimationFrame(this._loop);

    const v = this.video;
    if (!v || v.readyState < 2 || !this.landmarker) return;
    if (v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;

    const ts = performance.now();
    if (ts <= this.lastTs) return;
    this.lastTs = ts;

    let result;
    try {
      result = this.landmarker.detectForVideo(v, ts);
    } catch (err) {
      this.error = err;
      return;
    }

    const landmark = result?.faceLandmarks?.[0];
    const now = performance.now();
    if (landmark && landmark.length > 2) {
      const nose = landmark[1];
      const eyeL = landmark[33];
      const eyeR = landmark[263];
      // 鼻尖为主、双眼中心为辅，位置更稳且能反映转头
      const x = nose.x * 0.65 + ((eyeL.x + eyeR.x) / 2) * 0.35;
      const y = nose.y * 0.65 + ((eyeL.y + eyeR.y) / 2) * 0.35;

      // 自拍镜像：原始画面左边 → 预览/屏幕右边
      const nx = Math.max(-1, Math.min(1, (0.5 - x) * 2));
      const ny = Math.max(-1, Math.min(1, (y - 0.5) * 2));

      // 平滑，避免检测抖动带着眼球乱颤
      const k = this.face.visible ? 0.35 : 1;
      this.face.nx += (nx - this.face.nx) * k;
      this.face.ny += (ny - this.face.ny) * k;
      this.face.x = x;
      this.face.y = y;
      this.face.visible = true;
      this.face.at = now;
      this.statusText = '检测到人脸';
      this.onUpdate?.(this.face);
    } else {
      // 短暂丢失不立刻归零，让视线自然一点
      if (this.face.visible && now - this.face.at > 700) {
        this.face.visible = false;
        this.statusText = '未检测到人脸';
        this.onUpdate?.(this.face);
      }
    }

    this._frames++;
    if (now - this._fpsAt >= 1000) {
      this.fps = Math.round((this._frames * 1000) / (now - this._fpsAt));
      this._frames = 0;
      this._fpsAt = now;
    }
  };

  /** 测试 / 演示用：不接摄像头也能模拟人脸位置（nx, ny ∈ [-1, 1]） */
  simulate(nx, ny, visible = true) {
    this.face.nx = Math.max(-1, Math.min(1, Number(nx) || 0));
    this.face.ny = Math.max(-1, Math.min(1, Number(ny) || 0));
    this.face.visible = !!visible;
    this.face.at = performance.now();
    this.onUpdate?.(this.face);
    return this;
  }

  status() {
    return {
      active: this.active,
      ready: this.ready,
      visible: this.face.visible,
      fps: this.fps,
      nx: this.face.nx,
      ny: this.face.ny,
      text: this.statusText,
      error: this.error ? String(this.error.message || this.error) : null,
    };
  }
}
