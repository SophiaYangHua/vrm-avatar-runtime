import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';
import { AvatarRig } from './avatar/AvatarRig.js';
import { FaceDriver } from './avatar/FaceDriver.js';
import { MotionPlayer } from './avatar/MotionPlayer.js';
import { TeacherPlayer } from './avatar/TeacherPlayer.js';
import { Autonomy } from './avatar/Autonomy.js';
import { LipSync } from './avatar/LipSync.js';
import { CameraTracker } from './avatar/CameraTracker.js';
import { ChatBrain } from './avatar/ChatBrain.js';
import { Speech } from './avatar/Speech.js';
import { Companion } from './avatar/Companion.js';
import { MotionDirector } from './avatar/MotionDirector.js';
import { MixamoPlayer } from './avatar/MixamoPlayer.js';
import { VrmaPlayer } from './avatar/VrmaPlayer.js';
import { ACTIONS } from './avatar/MotionLibrary.js';
import { initUI } from './ui.js';
import { asset } from './asset.js';

// 桌宠模式：?pet=1 时透明背景、隐藏全部界面，由桌面外壳负责窗口与拖拽
const PET_MODE = new URLSearchParams(location.search).get('pet') === '1';
if (PET_MODE) document.documentElement.classList.add('pet-mode');

const canvas = document.getElementById('view');
const loadingEl = document.getElementById('loading');
const loadingText = document.getElementById('loading-text');
const loadingBar = document.getElementById('loading-bar');
const statsEl = document.getElementById('stats');
const toastEl = document.getElementById('toast');

window.__APP_READY = false;
window.__APP_ERRORS = [];

function showToast(message, duration = 4200, kind = 'error') {
  toastEl.textContent = message;
  toastEl.classList.toggle('info', kind === 'info');
  toastEl.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.remove('show'), duration);
}
window.__showToast = showToast;

window.addEventListener('error', (e) => {
  window.__APP_ERRORS.push(String(e.message || e.error || 'unknown error'));
});
window.addEventListener('unhandledrejection', (e) => {
  window.__APP_ERRORS.push(String(e.reason || 'unhandled rejection'));
});

/* ---------------- 渲染器 / 场景 ---------------- */
const isMobileDevice = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.innerWidth < 768;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: PET_MODE, powerPreference: 'high-performance' });
// 高分屏按 2 倍渲染会让填充率翻四倍；限制上限后画质几乎无差别，但流畅度明显提升
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileDevice ? 1.25 : 1.75));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = !isMobileDevice && !PET_MODE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setClearColor(0x070a10, PET_MODE ? 0 : 1);

const scene = new THREE.Scene();
if (!PET_MODE) scene.fog = new THREE.Fog(0x070a10, 7, 16);

const camera = new THREE.PerspectiveCamera(32, window.innerWidth / window.innerHeight, 0.05, 60);
camera.position.set(0.75, 1.42, -2.85);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 1.02, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 0.9;
controls.maxDistance = 7;
controls.maxPolarAngle = Math.PI * 0.56;
controls.update();
if (PET_MODE) {
  // 桌宠窗口较窄，取景以全身为主，并关闭轨道控制（拖拽用于移动窗口）
  camera.position.set(0.32, 1.22, -2.72);
  controls.target.set(0, 0.86, 0);
  controls.enabled = false;
  controls.update();
}

/* ---------------- 灯光 / 舞台 ---------------- */
scene.add(new THREE.HemisphereLight(0xbdd4ff, 0x1a2028, 1.5));

const keyLight = new THREE.DirectionalLight(0xffffff, 2.3);
keyLight.position.set(1.8, 3.6, -2.6);
keyLight.castShadow = !PET_MODE;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.4;
keyLight.shadow.camera.far = 12;
keyLight.shadow.camera.left = -2.4;
keyLight.shadow.camera.right = 2.4;
keyLight.shadow.camera.top = 3;
keyLight.shadow.camera.bottom = -0.4;
keyLight.shadow.bias = -0.0006;
keyLight.shadow.normalBias = 0.02;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x8fb8ff, 0.85);
fillLight.position.set(-2.4, 2.2, -1.8);
scene.add(fillLight);

const rimLight = new THREE.PointLight(0x7ef0d0, 14, 7, 2);
rimLight.position.set(-0.4, 2.3, 2.4);
scene.add(rimLight);

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(5.2, 72),
  new THREE.MeshStandardMaterial({ color: 0x0a0e15, roughness: 0.92, metalness: 0.15 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const grid = new THREE.GridHelper(10, 24, 0x22324a, 0x121b28);
grid.position.y = 0.002;
grid.material.transparent = true;
grid.material.opacity = 0.55;
scene.add(grid);

const ring = new THREE.Mesh(
  new THREE.RingGeometry(0.52, 0.585, 72),
  new THREE.MeshBasicMaterial({ color: 0x6ea8ff, transparent: true, opacity: 0.28, side: THREE.DoubleSide }),
);
ring.rotation.x = -Math.PI / 2;
ring.position.y = 0.003;
if (!PET_MODE) {
  scene.add(ring);
} else {
  // 桌面宠物不需要地面与网格，保持窗口透明
  scene.remove(ground);
  scene.remove(grid);
}

/* ---------------- 状态 ---------------- */
let vrm = null;
let rig = null;
let face = null;
let player = null;
let teacher = null;
let autonomy = null;
let lip = null;
let cameraTracker = null;
let brain = null;
let speech = null;
let companion = null;
let ai = null;
let mixamo = null;
let vrma = null;
let AVATAR = null;

/* ---------------- 加载模型 ---------------- */
const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

loadingText.textContent = '正在加载 model.vrm …';

loader.load(
  asset('model.vrm'),
  (gltf) => {
    try {
      vrm = gltf.userData.vrm;
      if (!vrm) throw new Error('该文件没有 VRM 扩展，请确认是 VRM / VRM1 模型');

      // VRM0 模型朝 -Z，这里不旋转，相机放在 -Z 一侧
      vrm.scene.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          obj.frustumCulled = false;
        }
      });
      scene.add(vrm.scene);

      if (vrm.lookAt) {
        vrm.lookAt.autoUpdate = false;
      }

      rig = new AvatarRig(vrm);
      face = new FaceDriver(vrm);
      player = new MotionPlayer(rig);
      teacher = new TeacherPlayer(vrm, rig, face);
      autonomy = new Autonomy({ vrm, rig, face, camera, getTeacherActive: () => teacher.active });
      lip = new LipSync({ face, getTeacherActive: () => teacher.active || (speech && speech.speaking) });
      brain = new ChatBrain();
      speech = new Speech({ face });
      ai = new MotionDirector({ rig, face, speech, player, teacher, brain });
      companion = new Companion({ brain, speech, player, teacher, ai });
      mixamo = new MixamoPlayer({ vrm, rig });
      vrma = new VrmaPlayer({ vrm, rig });
      mixamo.onBeforePlay = () => {
        vrma.stop(0.15);
        teacher.stop();
        ai.stop();
        companion.stopSpeech();
        face.clearARKit();
        player.play('idle', { fade: 0.25 });
      };
      vrma.onBeforePlay = () => {
        mixamo.stop(0.15);
        teacher.stop();
        ai.stop();
        companion.stopSpeech();
        face.clearARKit();
        player.play('idle', { fade: 0.25 });
      };
      cameraTracker = new CameraTracker({
        onUpdate: (f) => {
          // 真实摄像头与 simulate() 模拟都走这里（stop() 会主动 clearCameraFace）
          if (!f.visible) return;
          autonomy.setCameraFace(f.nx, f.ny, true);
        },
      });
      player.play('idle', { fade: 0 });
      player.onChange = () => {
        document.getElementById('current-action').textContent = player.currentLabel;
        document.querySelectorAll('#action-grid button').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.action === player.currentId);
        });
      };

      AVATAR = buildAPI();
      window.AVATAR = AVATAR;

      const ui = initUI({
        rig, face, player, teacher, autonomy, lip,
        camera: cameraTracker, brain, speech, companion, ai, mixamo, vrma,
        showToast,
      });
      uiSync = ui.sync;

      applyQueryParams();
      applyTeacherParam();

      loadingEl.classList.add('hide');
      setTimeout(() => {
        loadingEl.style.display = 'none';
      }, 700);
      window.__APP_READY = true;

      const st = face.status;
      if (!st.hasNativeARKit) {
        const usable = st.native.length + st.mapped.length + st.gaze.length;
        showToast(
          `已启用 ARKit 映射层：${usable}/52 个表情参数可用`,
          5000,
          'info',
        );
      }
    } catch (err) {
      fail(err);
    }
  },
  (event) => {
    if (event.total) {
      const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
      loadingBar.style.width = `${pct}%`;
      // 下载到 100% 后还要解析 20MB 的 VRM，给用户一个“还在忙”的信号
      loadingText.textContent = pct >= 100
        ? '正在解析模型，马上就好 …'
        : `正在加载 model.vrm … ${pct}%`;
    }
  },
  (err) => fail(err),
);

function fail(err) {
  console.error(err);
  window.__APP_ERRORS.push(String(err?.message || err));
  loadingText.textContent = '模型加载失败';
  loadingBar.style.width = '100%';
  loadingBar.style.background = '#ff7a8a';
  const p = document.createElement('p');
  p.style.color = '#ffb0ba';
  p.style.maxWidth = '520px';
  p.style.textAlign = 'center';
  p.textContent = String(err?.message || err);
  loadingEl.appendChild(p);
  showToast(`加载失败：${err?.message || err}`, 15000);
}

/* ---------------- 对外 API ---------------- */
function buildAPI() {
  return {
    THREE,
    vrm,
    rig,
    player,
    faceDriver: face,

    face: {
      setARKit: (dict) => (face.setARKit(dict), AVATAR),
      addARKit: (dict) => (face.addARKit(dict), AVATAR),
      clearARKit: () => (face.clearARKit(), AVATAR),
      setPreset: (id) => (face.setPreset(id), AVATAR),
      setViseme: (shape, weight) => (face.setViseme(shape, weight), AVATAR),
      setMorph: (name, value) => (face.setMorph(name, value), AVATAR),
      setGaze: (yaw, pitch) => (face.setGaze(yaw, pitch), AVATAR),
      getStatus: () => face.status,
      reset: () => (face.clearAll(), AVATAR),
    },

    bone(name, rotation, opts) {
      rig.setBone(name, rotation, opts);
      window.dispatchEvent(new CustomEvent('avatar:bone'));
      return AVATAR;
    },

    pose(pose, opts) {
      rig.setPose(pose, opts);
      window.dispatchEvent(new CustomEvent('avatar:bone'));
      return AVATAR;
    },

    resetPose() {
      rig.resetPose();
      window.dispatchEvent(new CustomEvent('avatar:bone'));
      return AVATAR;
    },

    gaze(yaw, pitch) {
      face.setGaze(yaw, pitch);
      return AVATAR;
    },

    /** 手型：side = left/right，preset = relax/open/fist/grip/point/thumbsUp */
    hand(side, preset) {
      rig.setHand(side, preset);
      window.dispatchEvent(new CustomEvent('avatar:bone'));
      return AVATAR;
    },

    hands(map) {
      for (const [side, preset] of Object.entries(map || {})) rig.setHand(side, preset);
      window.dispatchEvent(new CustomEvent('avatar:bone'));
      return AVATAR;
    },

    clearHands() {
      rig.clearHands();
      window.dispatchEvent(new CustomEvent('avatar:bone'));
      return AVATAR;
    },

    root(offset) {
      rig.setRoot(offset);
      return AVATAR;
    },

    play(id, opts) {
      player.play(id, opts);
      syncUIFromState();
      return AVATAR;
    },

    stop() {
      player.stop();
      syncUIFromState();
      return AVATAR;
    },

    setSpeed(v) {
      player.setSpeed(v);
      return AVATAR;
    },

    /** 调试：把镜头对准某根骨骼（如 rightHand），angle=0 正面，-90 从角色右侧 */
    focusBone(name, distance = 0.6, angleDeg = 0) {
      const node = rig.bones.get(name);
      if (!node) return AVATAR;
      const p = new THREE.Vector3();
      node.getWorldPosition(p);
      const a = THREE.MathUtils.degToRad(angleDeg);
      controls.target.copy(p);
      camera.position.copy(p).add(new THREE.Vector3(Math.sin(a) * distance, 0.05, -Math.cos(a) * distance));
      controls.update();
      return AVATAR;
    },

    listActions: () => player.actions,

    /** 自主行为：视线跟随 / 头部微跟随 / 空闲扫视 */
    autonomy: {
      enable: (v = true) => (autonomy.setEnabled(v), AVATAR),
      headFollow: (v = true) => (autonomy.setHeadFollow(v), AVATAR),
      status: () => autonomy.status(),
    },

    /** 口型同步：麦克风或音频元素 */
    lipSync: {
      mic: () => lip.startMic().then(() => AVATAR),
      attach: (el) => (lip.attachAudio(el), AVATAR),
      sensitivity: (v) => (lip.setSensitivity(v), AVATAR),
      stop: () => (lip.stop(), AVATAR),
      status: () => lip.status(),
    },

    /** 摄像头：视线跟随镜头里的人脸 */
    camera: {
      start: () => cameraTracker
        .start(document.getElementById('cam-preview'))
        .then(() => AVATAR),
      stop: () => {
        cameraTracker.stop();
        autonomy.clearCameraFace();
        return AVATAR;
      },
      status: () => cameraTracker.status(),
      /** 测试/演示：直接模拟人脸位置（nx, ny ∈ [-1,1]） */
      simulate: (nx, ny, visible = true) => {
        if (visible) autonomy.setCameraFace(nx, ny, true);
        else autonomy.clearCameraFace();
        return AVATAR;
      },
    },

    /** 对话：LLM + 朗读 + 口型 + 动作 */
    chat: {
      send: (text) => companion.send(text).then(() => AVATAR),
      reset: () => (companion.reset(), AVATAR),
      stop: () => (companion.stopSpeech(), AVATAR),
      speak: (text) => (speech.speak(text), AVATAR),
      voices: () => speech.listVoices(),
      setVoice: (name) => (speech.setVoice(name), AVATAR),
      status: () => ({
        ...companion.status(),
        speech: speech.status(),
        brain: brain.status(),
        camera: cameraTracker.status(),
      }),
    },

    /** AI 动作编排：DeepSeek 输出关键帧参数驱动机身（不是固定动作） */
    ai: {
      /** 一句自然语言 → 生成并执行，返回生成的参数 */
      perform: (text, opts) => ai.perform(text, opts),
      /** 本地预设动作：spin（转一圈）/ turnAround（转身） */
      play: (id) => ai.play(id),
      /** 直接执行关键帧参数：{ say, hold, frames: [...] } */
      apply: (plan) => ai.apply(plan),
      stop: () => (ai.stop(), AVATAR),
      status: () => ai.statusInfo(),
    },

    /** VRMA 动作：VRM Animation 格式，零重定向 */
    vrma: {
      list: () => vrma.list(),
      play: (id, opts) => {
        vrma.play(id, opts);
        syncUIFromState();
        return AVATAR;
      },
      stop: () => (vrma.stop(), AVATAR),
      import: (file) => vrma.importFile(file),
      addFromUrl: (url, name) => vrma.addFromUrl(url, name),
      remove: (id) => vrma.remove(id),
      status: () => vrma.status(),
    },

    /** 老师模式：SentiAvatar / SuSuInterActs 数据集输出 */
    teacher: {      list: () => teacher.clips,
      load: (id) => teacher.select(id).then(() => AVATAR),
      play: (id) => teacher.play(id).then(() => { player.stop(); return AVATAR; }),
      pause: () => (teacher.pause(), AVATAR),
      seek: (t) => (teacher.seek(t), AVATAR),
      stop: () => (teacher.stop(), player.play('idle', { fade: 0.3 }), AVATAR),
      state: () => ({
        id: teacher.meta?.id || null,
        label: teacher.meta?.label || '',
        text: teacher.meta?.text || '',
        time: teacher.time,
        duration: teacher.duration || 0,
        playing: teacher.playing,
      }),
    },

    /** Mixamo 动作：导入 FBX/GLB 后自动重定向到 VRM */
    mixamo: {
      list: () => mixamo.list(),
      play: (id, opts) => {
        mixamo.play(id, opts);
        syncUIFromState();
        return AVATAR;
      },
      stop: () => (mixamo.stop(), AVATAR),
      /** 文件导入（浏览器里用 <input type=file> 拿到的 File） */
      import: (file) => mixamo.importFile(file),
      /** 从 URL 导入，例如 AVATAR.mixamo.addFromUrl('/motions/dance.fbx') */
      addFromUrl: (url, name) => mixamo.addFromUrl(url, name),
      remove: (id) => mixamo.remove(id),
      status: () => mixamo.status(),
    },

    status: () => ({
      ready: !!vrm,
      action: player.currentId,
      face: face.status,
      bones: rig.bones.size,
    }),
  };
}

/* ---------------- 老师模式 URL 参数（?teacher=id&t=秒&paused=1） ---------------- */
async function applyTeacherParam() {
  const params = new URLSearchParams(location.search);
  const id = params.get('teacher');
  if (!id || !teacher) return;
  try {
    await teacher.loadIndex();
    await teacher.select(id);
    const t = parseFloat(params.get('t') || '0');
    if (t) teacher.seek(t);
    if (params.get('paused') !== '1') await teacher.play();
    player.stop();
    syncUIFromState();
  } catch (err) {
    showToast(`老师模式加载失败：${err.message}`, 8000);
  }
}

/* ---------------- URL 参数（便于截图/联调） ---------------- */
function applyQueryParams() {
  const params = new URLSearchParams(location.search);
  if (params.get('hideui') === '1') document.body.classList.add('hide-ui');

  // 自主行为开关：?follow=0 关闭视线跟随；?head=0 关闭头部跟随
  if (params.get('follow') === '0') autonomy.setEnabled(false);
  if (params.get('head') === '0') autonomy.setHeadFollow(false);

  // 摄像头：?camera=1 自动开启；?gaze=0.6,-0.2 直接模拟人脸位置（联调用）
  if (params.get('camera') === '1') {
    cameraTracker.start(document.getElementById('cam-preview')).catch((err) => {
      showToast(`摄像头开启失败：${err.message}`, 6000);
    });
  }
  const gazeParam = params.get('gaze');
  if (gazeParam != null) {
    const [nx = 0, ny = 0] = gazeParam.split(',').map(Number);
    if (Number.isFinite(nx) && Number.isFinite(ny)) autonomy.setCameraFace(nx, ny, true);
  }

  const cam = params.get('cam');
  if (cam === 'face') {
    camera.position.set(0, 1.5, -0.92);
    controls.target.set(0, 1.47, -0.03);
    controls.update();
  } else if (cam === 'front') {
    camera.position.set(0, 1.15, -2.45);
    controls.target.set(0, 1.05, 0);
    controls.update();
  } else if (cam === 'side') {
    camera.position.set(2.1, 1.25, -1.5);
    controls.target.set(0, 1.0, 0);
    controls.update();
  }

  const faceParam = params.get('face');
  if (faceParam) face.setPreset(faceParam);

  const arkitParam = params.get('arkit');
  if (arkitParam) {
    const dict = {};
    for (const pair of arkitParam.split(',')) {
      const [name, value = '1'] = pair.split(':');
      if (name) dict[name] = parseFloat(value);
    }
    face.setARKit(dict);
  }

  const visemeParam = params.get('viseme');
  if (visemeParam) {
    const [shape, weight = '0.9'] = visemeParam.split(':');
    face.setViseme(shape, parseFloat(weight));
  }

  const action = params.get('action');
  if (action && ACTIONS[action]) player.play(action, { fade: 0 });

  const freeze = params.get('freeze');
  if (freeze != null && !Number.isNaN(parseFloat(freeze))) player.freezeAt(parseFloat(freeze));

  // 调试：?bone=head&rot=0,0,25
  const bone = params.get('bone');
  const rot = params.get('rot');
  if (bone && rot) {
    const [x = 0, y = 0, z = 0] = rot.split(',').map(Number);
    rig.setBone(bone, { x, y, z });
  }

  syncUIFromState();
}

/* ---------------- UI 同步 ---------------- */
let uiSync = null;
function syncUIFromState() {
  if (uiSync) uiSync();
}

/* ---------------- 主循环 ---------------- */
const clock = new THREE.Clock();
let frames = 0;
let fpsTime = 0;
let fps = 0;
let lowFpsStreak = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  if (autonomy) autonomy.update(dt);
  if (lip) lip.update(dt);
  if (speech) speech.update(dt);
  if (face) face.update(dt);
  if (player) player.update(dt);
  if (ai) ai.update(dt);
  if (teacher) teacher.update(dt);
  if (mixamo) {
    // 老师模式 / AI 编排 / 用户主动切换动作库时让位
    if (ai?.statusInfo().running || teacher?.active || (player?.currentId && player.currentId !== 'idle')) {
      mixamo.stop(0.15);
      vrma?.stop(0.15);
    }
    mixamo.update(dt);
    vrma?.update(dt);
  }
  if (autonomy) autonomy.applyHead();
  if (vrm) vrm.update(dt);
  // vrm.update() 里 expressionManager 会把表情绑定形态键清零，这里再写一次
  if (face) face.apply();
  // 视线：优先用 VRM 自带的 lookAt 骨骼 applier（各眼内外侧映射不同）
  if (vrm && face) {
    const applier = vrm.lookAt?.applier;
    if (applier?.applyYawPitch) applier.applyYawPitch(face.gazeYaw || 0, face.gazePitch || 0);
    else if (rig) rig.applyEyeGaze(face.gazeYaw || 0, face.gazePitch || 0);
  }

  controls.update();
  renderer.render(scene, camera);

  frames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = Math.round(frames / fpsTime);
    frames = 0;
    fpsTime = 0;
    updateStats();
    // 持续掉帧就自动降低渲染分辨率兜底，避免中低端设备越跑越卡
    if (fps > 0 && fps < 26) {
      lowFpsStreak += 1;
      if (lowFpsStreak >= 3 && renderer.getPixelRatio() > 1) {
        renderer.setPixelRatio(Math.max(1, Number((renderer.getPixelRatio() - 0.25).toFixed(2))));
        renderer.setSize(window.innerWidth, window.innerHeight, false);
        lowFpsStreak = 0;
      }
    } else {
      lowFpsStreak = 0;
    }
  }
}

function updateStats() {
  if (!face || !player) return;
  const st = face.status;
  const usable = st.native.length + st.mapped.length + st.gaze.length;
  const arkitLine = st.hasNativeARKit
    ? `<b>原生 ARKit</b> · ${st.native.length}/52`
    : `<span class="bad">映射模式</span> · 可用 ${usable}/52`;
  statsEl.innerHTML =
    `<b>${fps}</b> FPS · 骨骼 <b>${rig.bones.size}</b> · 形态键 <b>${st.morphCount}</b><br>` +
    `${arkitLine} · 动作 <b>${player.currentLabel}</b>`;
}

function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

window.addEventListener('resize', onResize);

/* ---------------- 桌宠交互：拖拽窗口 + 右键菜单 ---------------- */
function setupPetMode() {
  const webview = window.chrome && window.chrome.webview;

  const menu = document.createElement('div');
  menu.id = 'pet-menu';
  menu.innerHTML =
    '<button data-act="focus-chat">说句话</button>' +
    '<button data-act="reset">回到右下角</button>' +
    '<button data-act="quit">退出桌宠</button>';
  document.body.appendChild(menu);

  const petInput = document.getElementById('chat-input');
  if (petInput) petInput.placeholder = '和小岚说句话…';

  const bubble = document.createElement('div');
  bubble.id = 'pet-bubble';
  document.body.appendChild(bubble);
  let bubbleTimer = 0;
  const showBubble = (text, ms = 5000) => {
    bubble.textContent = String(text || '');
    bubble.classList.add('show');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => bubble.classList.remove('show'), ms);
  };

  /** 外部控制命令：say / chat / play / perform / stop */
  const runPetCommand = async (action, text) => {
    const input = String(text || '').trim();
    if (action === 'say') {
      if (!input) throw new Error('缺少 text');
      if (!speech) throw new Error('模型还在加载');
      showBubble(input, Math.max(3000, input.length * 220));
      speech.resume?.();
      speech.speak(input, { interrupt: true });
      return { spoken: input };
    }
    if (action === 'chat') {
      if (!input) throw new Error('缺少 text');
      if (!companion) throw new Error('模型还在加载');
      speech.resume?.();
      const reply = await companion.send(input);
      return { reply: reply || '' };
    }
    if (action === 'play') {
      if (!input) throw new Error('缺少动作 id');
      if (input === 'spin' || input === 'turnAround') {
        if (!ai) throw new Error('模型还在加载');
        const plan = ai.play(input);
        return { played: input, frames: plan?.frames?.length || 0 };
      }
      if (!player) throw new Error('模型还在加载');
      player.play(input);
      syncUIFromState();
      return { played: input };
    }
    if (action === 'perform') {
      if (!input) throw new Error('缺少动作描述');
      if (!ai) throw new Error('模型还在加载');
      const plan = await ai.perform(input, { speak: false });
      return { frames: plan?.frames?.length || 0 };
    }
    if (action === 'stop') {
      companion?.stopSpeech?.();
      ai?.stop?.();
      return { stopped: true };
    }
    if (action === 'status') {
      return {
        ready: !!window.__APP_READY,
        actions: player?.actions || [],
        vrma: vrma ? vrma.list().map((c) => c.id) : [],
      };
    }
    throw new Error(`未知命令：${action}`);
  };

  if (webview) {
    webview.addEventListener('message', async (ev) => {
      const msg = ev.data || {};
      if (msg.type !== 'pet-command') return;
      try {
        const data = await runPetCommand(msg.action, msg.text);
        webview.postMessage({ type: 'pet-result', id: msg.id, ok: true, data });
      } catch (err) {
        webview.postMessage({
          type: 'pet-result',
          id: msg.id,
          ok: false,
          error: String((err && err.message) || err),
        });
      }
    });
  }
  let dragging = false;
  let moved = false;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let reactTimer = 0;

  // 点击互动：像 TRAE 宝一样给出回应动作 + 一句话
  const PET_REACTIONS = [
    { action: 'wave', text: '主人好呀～有事随时叫我' },
    { action: 'nod', text: '嗯嗯，我在听呢' },
    { action: 'clap', text: '嘿嘿，今天也要开心哦' },
    { action: 'bow', text: '主人辛苦啦，记得休息一下' },
    { action: 'point', text: '看这边！我一直在呢' },
  ];
  const petReact = (force) => {
    if (!player) return;
    const item = force || PET_REACTIONS[Math.floor(Math.random() * PET_REACTIONS.length)];
    const actionId = item.action;
    try { player.play(actionId); } catch { /* 动作不可用时只显示气泡 */ }
    syncUIFromState();
    showBubble(item.text, 4200);
    clearTimeout(reactTimer);
    reactTimer = setTimeout(() => {
      if (player && player.currentId === actionId) player.play('idle', { fade: 0.4 });
    }, 3600);
  };

  window.__PET_CONTROL = { runPetCommand, showBubble, petReact };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    downX = e.screenX;
    downY = e.screenY;
    lastX = e.screenX;
    lastY = e.screenY;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (!moved && (Math.abs(e.screenX - downX) > 5 || Math.abs(e.screenY - downY) > 5)) moved = true;
    if (!moved || !webview) return;
    const dx = e.screenX - lastX;
    const dy = e.screenY - lastY;
    if (!dx && !dy) return;
    lastX = e.screenX;
    lastY = e.screenY;
    webview.postMessage({ type: 'pet-drag', dx, dy });
  });

  const endDrag = (e) => {
    if (dragging && !moved && e && e.type === 'pointerup') petReact();
    dragging = false;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('lostpointercapture', endDrag);

  // 模型加载完后挂上互动反馈：思考 → 点头 → 回待机，并主动打招呼
  const readyTimer = setInterval(() => {
    if (!window.__APP_READY || !companion || !player) return;
    clearInterval(readyTimer);

    const prevStatus = companion.onStatus;
    companion.onStatus = (state) => {
      prevStatus?.(state);
      if (state === 'thinking') {
        companion.__petReplied = false;
        showBubble('让我想想…', 1800);
        if (player.currentId !== 'think') player.play('think', { fade: 0.25 });
      } else if (state === 'ready' && player.currentId === 'think') {
        player.play('idle', { fade: 0.3 });
      }
    };

    const prevDelta = companion.onAssistantDelta;
    companion.onAssistantDelta = (...args) => {
      prevDelta?.(...args);
      if (!companion.__petReplied) {
        companion.__petReplied = true;
        if (player.currentId !== 'nod') player.play('nod', { restart: true });
      }
    };

    const prevDone = companion.onAssistantDone;
    companion.onAssistantDone = (...args) => {
      prevDone?.(...args);
      if (player.currentId === 'nod') player.play('idle', { fade: 0.3 });
    };

    setTimeout(() => {
      petReact({ action: 'wave', text: '主人好呀，我是小岚～有需要随时叫我' });
    }, 600);
  }, 300);

  window.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    menu.style.left = `${e.clientX}px`;
    menu.style.top = `${e.clientY}px`;
    menu.classList.add('show');
  });

  window.addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target)) menu.classList.remove('show');
  });

  menu.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    menu.classList.remove('show');
    const act = btn.dataset.act;
    if (act === 'focus-chat') {
      document.getElementById('chat-input')?.focus();
      return;
    }
    if (!webview) return;
    webview.postMessage({ type: act === 'quit' ? 'pet-quit' : 'pet-reset' });
  });
}
if (PET_MODE) setupPetMode();

animate();

// 让外部脚本可以拿到 UI 同步钩子
window.__APP = {
  get rig() { return rig; },
  get face() { return face; },
  get player() { return player; },
  get avatar() { return AVATAR; },
  get camera() { return cameraTracker; },
  get brain() { return brain; },
  get speech() { return speech; },
  get companion() { return companion; },
  setSync(fn) { uiSync = fn; },
};
