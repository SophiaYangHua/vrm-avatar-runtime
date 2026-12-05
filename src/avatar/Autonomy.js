import * as THREE from 'three';

/**
 * 自主行为层（参考 AIRI 的 body 模块）
 * - 视线跟随鼠标：把屏幕光标反投影到相机前方，算出角色看向该点的 yaw/pitch
 * - 空闲扫视：一段时间没有鼠标输入时，眼球做缓慢的随机微扫视
 * - 头部微跟随：视线方向按比例带给头部，让动作更“活”
 *
 * 只在程序化动作模式下生效；老师模式直接写入骨骼/ARKit，这里自动让位。
 */
export class Autonomy {
  constructor({ vrm, rig, face, camera, getTeacherActive }) {
    this.vrm = vrm;
    this.rig = rig;
    this.face = face;
    this.camera = camera;
    this.getTeacherActive = getTeacherActive || (() => false);

    this.enabled = true;      // 视线跟随总开关
    this.headFollow = true;   // 头部微跟随
    this.maxYaw = 30;
    this.maxPitch = 20;
    this.headYawRatio = 0.32;
    this.headPitchRatio = 0.24;

    this.pointer = { x: 0, y: 0, inside: false, lastMove: -Infinity };
    // 摄像头人脸位置（由 CameraTracker 写入）：nx/ny ∈ [-1,1]，已做自拍镜像
    this.cameraMode = false;
    this.cameraFace = { visible: false, nx: 0, ny: 0, at: 0 };
    this.cameraGain = 0.9;
    this.target = { yaw: 0, pitch: 0 };
    this.current = { yaw: 0, pitch: 0 };
    this.head = { yaw: 0, pitch: 0 };

    this.idleDelay = 4.0;
    this.idleTimer = 0;
    this.idleTarget = { yaw: 0, pitch: 0 };
    this.idleCurrent = { yaw: 0, pitch: 0 };

    this._ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._point = new THREE.Vector3();
    this._headPos = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._qYaw = new THREE.Quaternion();
    this._qPitch = new THREE.Quaternion();
    this._yAxis = new THREE.Vector3(0, 1, 0);
    this._xAxis = new THREE.Vector3(1, 0, 0);

    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);

    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    window.addEventListener('pointerleave', this._onPointerLeave, { passive: true });
    window.addEventListener('blur', this._onPointerLeave);
  }

  setEnabled(value) {
    this.enabled = !!value;
    if (!this.enabled) {
      this.target.yaw = 0;
      this.target.pitch = 0;
      this.head.yaw = 0;
      this.head.pitch = 0;
    }
    return this;
  }

  setHeadFollow(value) {
    this.headFollow = !!value;
    return this;
  }

  /** 摄像头模式：传入归一化人脸位置（自拍镜像后的 -1~1），视线会跟随镜头里的人 */
  setCameraFace(nx, ny, visible = true) {
    this.cameraMode = true;
    this.cameraFace.nx = THREE.MathUtils.clamp(Number(nx) || 0, -1, 1);
    this.cameraFace.ny = THREE.MathUtils.clamp(Number(ny) || 0, -1, 1);
    this.cameraFace.visible = !!visible;
    this.cameraFace.at = performance.now();
    return this;
  }

  clearCameraFace() {
    this.cameraMode = false;
    this.cameraFace.visible = false;
    this.cameraFace.at = 0;
    return this;
  }

  status() {
    return {
      enabled: this.enabled,
      headFollow: this.headFollow,
      gazeYaw: this.current.yaw,
      gazePitch: this.current.pitch,
      pointerInside: this.pointer.inside,
      cameraMode: this.cameraMode,
      cameraVisible: this.cameraFace.visible,
    };
  }

  _onPointerMove(e) {
    // UI 面板上的移动不算（避免拖滑杆时角色乱瞟）
    const target = e.target;
    if (target?.closest?.('.panel, #topbar')) {
      this.pointer.inside = false;
      return;
    }
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    this.pointer.inside = true;
    this.pointer.lastMove = performance.now();
    this.idleTimer = 0;
  }

  _onPointerLeave() {
    this.pointer.inside = false;
  }

  /** 屏幕坐标 → 相对头部的视线角度（度） */
  _anglesForScreenPoint(clientX, clientY) {
    const cam = this.camera;
    this._ndc.set(
      (clientX / window.innerWidth) * 2 - 1,
      -((clientY / window.innerHeight) * 2 - 1),
    );
    this._ray.setFromCamera(this._ndc, cam);

    // 取相机前方 2.2m 处的一点作为“看向的目标”
    this._ray.ray.at(2.2, this._point);

    const head = this.rig?.bones?.get('head');
    if (head) head.getWorldPosition(this._headPos);
    else this._headPos.copy(cam.position);

    this._dir.subVectors(this._point, this._headPos);
    const horizontal = Math.hypot(this._dir.x, this._dir.z);
    if (horizontal < 1e-6) return { yaw: 0, pitch: 0 };

    return {
      yaw: Math.atan2(-this._dir.x, -this._dir.z) * THREE.MathUtils.RAD2DEG,
      pitch: Math.atan2(this._dir.y, horizontal) * THREE.MathUtils.RAD2DEG,
    };
  }

  _updateTargetFromPointer() {
    const a = this._anglesForScreenPoint(this.pointer.x, this.pointer.y);
    this.target.yaw = THREE.MathUtils.clamp(a.yaw, -this.maxYaw, this.maxYaw);
    this.target.pitch = THREE.MathUtils.clamp(a.pitch, -this.maxPitch, this.maxPitch);
  }

  /**
   * 摄像头模式：把人脸归一化坐标换算成虚拟屏幕点，再用「相对画面中心」的角度差，
   * 抵消相机本身的俯角/侧偏，让「人在画面正中」时角色就是平视镜头。
   */
  _updateTargetFromCameraFace() {
    const nx = this.cameraFace.nx * this.cameraGain;
    const ny = this.cameraFace.ny * this.cameraGain;

    const faceX = ((THREE.MathUtils.clamp(nx, -1, 1) + 1) / 2) * window.innerWidth;
    const faceY = ((THREE.MathUtils.clamp(ny, -1, 1) + 1) / 2) * window.innerHeight;
    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;

    const face = this._anglesForScreenPoint(faceX, faceY);
    const center = this._anglesForScreenPoint(centerX, centerY);

    this.target.yaw = THREE.MathUtils.clamp(face.yaw - center.yaw, -this.maxYaw, this.maxYaw);
    this.target.pitch = THREE.MathUtils.clamp(face.pitch - center.pitch, -this.maxPitch, this.maxPitch);
  }

  _updateIdle(dt) {
    this.idleTimer += dt;
    if (this.idleTimer > 1.4) {
      this.idleTimer = 0;
      this.idleTarget.yaw = (Math.random() * 2 - 1) * 7;
      this.idleTarget.pitch = (Math.random() * 2 - 1) * 4.5;
    }
    const k = 1 - Math.exp(-0.9 * dt);
    this.idleCurrent.yaw += (this.idleTarget.yaw - this.idleCurrent.yaw) * k;
    this.idleCurrent.pitch += (this.idleTarget.pitch - this.idleCurrent.pitch) * k;
  }

  /** 每帧更新视线，写入 FaceDriver 的手动视线层（在 face.update 之前调用） */
  update(dt) {
    if (!this.face) return;
    if (!this.enabled && !this.cameraMode) return;

    const teacherActive = this.getTeacherActive();
    if (teacherActive) {
      // 老师模式：表情/眼动完全由数据集驱动
      this.face.setGaze(0, 0);
      this.current.yaw = 0;
      this.current.pitch = 0;
      this.head.yaw = 0;
      this.head.pitch = 0;
      return;
    }

    const camVisible = this.cameraMode
      && this.cameraFace.visible
      && performance.now() - this.cameraFace.at < 1000;

    if (camVisible) {
      // 摄像头优先：看着镜头里的你
      this._updateTargetFromCameraFace();
    } else if (this.cameraMode) {
      // 摄像头开着但短暂丢失人脸：回到正前方，不跟着鼠标乱瞟
      this.target.yaw = 0;
      this.target.pitch = 0;
    } else if (this.pointer.inside) {
      this._updateTargetFromPointer();
    } else {
      this.target.yaw = 0;
      this.target.pitch = 0;
    }

    const k = 1 - Math.exp(-9 * dt);
    this.current.yaw += (this.target.yaw - this.current.yaw) * k;
    this.current.pitch += (this.target.pitch - this.current.pitch) * k;

    // 空闲扫视叠加（鼠标闲置时更明显；摄像头跟随时不做，避免和真人位置打架）
    this._updateIdle(dt);
    const idleWeight = camVisible
      ? 0
      : (this.pointer.inside && performance.now() - this.pointer.lastMove < this.idleDelay * 1000 ? 0 : 1);

    const gazeYaw = this.current.yaw + idleWeight * this.idleCurrent.yaw;
    const gazePitch = this.current.pitch + idleWeight * this.idleCurrent.pitch;

    this.face.setGaze(gazeYaw, gazePitch);

    const headK = 1 - Math.exp(-6 * dt);
    this.head.yaw += (gazeYaw * this.headYawRatio - this.head.yaw) * headK;
    this.head.pitch += (gazePitch * this.headPitchRatio - this.head.pitch) * headK;
  }

  /** 在动作层写完之后调用：给头部叠加一点跟随角度，不覆盖动作本身 */
  applyHead() {
    if ((!this.enabled && !this.cameraMode) || !this.headFollow) return;
    if (this.getTeacherActive()) return;
    const node = this.rig?.bones?.get('head');
    if (!node) return;
    if (Math.abs(this.head.yaw) < 0.01 && Math.abs(this.head.pitch) < 0.01) return;

    this._qYaw.setFromAxisAngle(this._yAxis, THREE.MathUtils.degToRad(this.head.yaw));
    this._qPitch.setFromAxisAngle(this._xAxis, THREE.MathUtils.degToRad(this.head.pitch));
    node.quaternion.multiply(this._qPitch).multiply(this._qYaw);
  }

  dispose() {
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerleave', this._onPointerLeave);
    window.removeEventListener('blur', this._onPointerLeave);
  }
}
