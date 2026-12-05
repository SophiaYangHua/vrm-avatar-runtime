import {
  ARKIT_BLENDSHAPES,
  ARKIT_GROUPS,
  EMOTION_PRESETS,
  VRM_TARGET_FALLBACK,
  VISEME_TARGETS,
} from './avatar/arkit.js';
import { BONE_LABELS } from './avatar/AvatarRig.js';
import { HAND_PRESETS } from './avatar/HandPoses.js';
import { LLM_PRESETS, DEFAULT_SYSTEM_PROMPT } from './avatar/ChatBrain.js';

const VISEME_LABELS = {
  A: 'A 啊',
  I: 'I 衣',
  U: 'U 乌',
  E: 'E 诶',
  O: 'O 哦',
  CLOSE: '闭嘴',
  SMALL: '微张',
};

const FINGER_ZH = { Thumb: '拇指', Index: '食指', Middle: '中指', Ring: '无名指', Little: '小指' };
const JOINT_ZH = { Proximal: '1', Intermediate: '2', Distal: '3' };

function boneLabel(name) {
  const m = name.match(/^(left|right)(Thumb|Index|Middle|Ring|Little)(Proximal|Intermediate|Distal)$/);
  if (m) {
    return `${m[1] === 'left' ? '左' : '右'}${FINGER_ZH[m[2]]}${JOINT_ZH[m[3]]}`;
  }
  return BONE_LABELS[name] ? `${BONE_LABELS[name]} · ${name}` : name;
}

export function initUI({
  rig, face, player, teacher, autonomy, lip,
  camera, brain, speech, companion, ai, mixamo, vrma,
  showToast,
}) {
  const presetRow = document.getElementById('preset-row');
  const visemeRow = document.getElementById('viseme-row');
  const arkitList = document.getElementById('arkit-list');
  const arkitAvail = document.getElementById('arkit-avail');
  const actionGrid = document.getElementById('action-grid');
  const currentActionEl = document.getElementById('current-action');
  const speedEl = document.getElementById('speed');
  const speedVal = document.getElementById('speed-val');
  const boneSelect = document.getElementById('bone-select');
  const boneSliders = document.getElementById('bone-sliders');
  const codeEl = document.getElementById('code');
  const codeStatus = document.getElementById('code-status');

  /* ---------- 标签页 ---------- */
  const tabButtons = [...document.querySelectorAll('#panel-tabs button')];
  const tabPanes = [...document.querySelectorAll('.tab-pane')];
  const showTab = (name) => {
    tabButtons.forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    tabPanes.forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  };
  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });
  if (new URLSearchParams(location.search).has('teacher')) showTab('teacher');

  const presetButtons = new Map();
  const visemeButtons = new Map();
  const arkitRows = new Map(); // name -> { input, valueEl }
  const actionButtons = new Map();
  let boneRanges = { x: null, y: null, z: null };
  let selectedBone = null;

  /* ---------- 表情预设 ---------- */
  for (const p of EMOTION_PRESETS) {
    const btn = document.createElement('button');
    btn.textContent = p.label;
    btn.addEventListener('click', () => {
      if (face.activePreset === p.id) {
        face.setPreset(null);
      } else {
        face.setPreset(p.id);
        face.clearARKit();
        resetARKitSliders();
      }
      sync();
    });
    presetButtons.set(p.id, btn);
    presetRow.appendChild(btn);
  }

  /* ---------- 口型 ---------- */
  for (const key of Object.keys(VISEME_TARGETS)) {
    const btn = document.createElement('button');
    btn.textContent = VISEME_LABELS[key] || key;
    const press = (e) => {
      e.preventDefault();
      face.setViseme(key, 0.9);
      visemeButtons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    };
    const release = () => {
      face.setViseme(null, 0);
      btn.classList.remove('active');
    };
    btn.addEventListener('pointerdown', press);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointerleave', release);
    btn.addEventListener('pointercancel', release);
    visemeButtons.set(key, btn);
    visemeRow.appendChild(btn);
  }

  /* ---------- ARKit 52 ---------- */
  const groupLast = new Map();
  for (const g of ARKIT_GROUPS) {
    const el = document.createElement('div');
    el.className = 'arkit-group';
    el.textContent = g.label;
    arkitList.appendChild(el);
    groupLast.set(g.id, el);
  }

  const status = face.status;
  const supported = new Set([...status.native, ...status.mapped]);
  const usableCount = status.native.length + status.mapped.length + status.gaze.length;
  arkitAvail.textContent = status.hasNativeARKit
    ? `原生 ${status.native.length}/52`
    : `可用 ${usableCount}/52`;

  for (const b of ARKIT_BLENDSHAPES) {
    const row = document.createElement('label');
    row.className = 'arkit-row';

    const head = document.createElement('div');
    head.className = 'arkit-head';

    const nameEl = document.createElement('span');
    nameEl.className = 'arkit-name';
    nameEl.textContent = b.name;

    const zhEl = document.createElement('span');
    zhEl.className = 'arkit-zh';
    zhEl.textContent = b.zh;

    const tagEl = document.createElement('span');
    let mode = 'none';
    if (status.native.includes(b.name)) mode = 'native';
    else if (b.group === 'gaze') mode = 'bone';
    else if (supported.has(b.name)) mode = 'mapped';

    if (mode === 'native') {
      tagEl.className = 'arkit-tag native';
      tagEl.textContent = 'ARKIT';
    } else if (mode === 'mapped') {
      tagEl.className = 'arkit-tag';
      tagEl.textContent = '映射';
    } else if (mode === 'bone') {
      tagEl.className = 'arkit-tag';
      tagEl.textContent = '骨骼';
    } else {
      tagEl.className = 'arkit-tag none';
      tagEl.textContent = '无';
      row.classList.add('unsupported');
    }

    const valEl = document.createElement('span');
    valEl.className = 'arkit-val';
    valEl.textContent = '0.00';

    head.append(nameEl, zhEl, tagEl, valEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.01';
    input.value = '0';
    input.disabled = mode === 'none';
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      face.setARKit({ [b.name]: v });
      valEl.textContent = v.toFixed(2);
      if (face.activePreset) {
        face.setPreset(null);
        presetButtons.forEach((btn) => btn.classList.remove('active'));
      }
    });

    row.append(head, input);
    groupLast.get(b.group).after(row);
    groupLast.set(b.group, row);
    arkitRows.set(b.name, { input, valueEl: valEl });
  }

  /* ---------- 动作库 ---------- */
  for (const action of player.actions) {
    const btn = document.createElement('button');
    btn.dataset.action = action.id;
    const label = document.createElement('span');
    label.textContent = action.label;
    const small = document.createElement('small');
    small.textContent = action.hint;
    btn.append(label, small);
    btn.addEventListener('click', () => {
      if (teacher.active) {
        teacher.stop();
        teacherOff();
      }
      player.play(action.id);
      sync();
    });
    actionButtons.set(action.id, btn);
    actionGrid.appendChild(btn);
  }

  document.getElementById('btn-stop').addEventListener('click', () => {
    if (teacher.active) {
      teacher.stop();
      teacherOff();
    }
    mixamo.stop();
    vrma.stop();
    player.stop();
    sync();
  });

  speedEl.addEventListener('input', () => {
    const v = parseFloat(speedEl.value);
    player.setSpeed(v);
    speedVal.textContent = `${v.toFixed(2)}×`;
  });

  /* ---------- 老师模式（SentiAvatar 数据） ---------- */
  const teacherClips = document.getElementById('teacher-clips');
  const teacherProgress = document.getElementById('teacher-progress');
  const teacherTime = document.getElementById('teacher-time');
  const teacherText = document.getElementById('teacher-text');
  const teacherPlayBtn = document.getElementById('btn-teacher-play');
  const teacherButtons = new Map();
  let activeTeacher = null;

  const teacherOn = () => {
    mixamo.stop(0.15);
    vrma.stop(0.15);
    face.autoBlink = false;
    face.smoothing = Math.max(face.smoothing, 22);
  };
  const teacherOff = () => {
    face.autoBlink = true;
    face.smoothing = 16;
    face.clearARKit();
  };

  const loadTeacherClip = async (id) => {
    activeTeacher = id;
    try {
      await teacher.loadIndex();
      await teacher.select(id);
      showTab('teacher');
      teacherOn();
      player.stop();
      companion.stopSpeech();
      await teacher.play();
      sync();
    } catch (err) {
      showToast(`老师片段加载失败：${err.message}`, 6000);
    }
  };

  teacher
    .loadIndex()
    .then((clips) => {
      teacherClips.innerHTML = '';
      if (!clips.length) {
        teacherClips.textContent = '没有找到老师数据';
        return;
      }
      for (const clip of clips) {
        const btn = document.createElement('button');
        const label = clip.label || clip.id;
        btn.textContent = label.length > 7 ? `${label.slice(0, 7)}…` : label;
        btn.title = clip.text || label;
        btn.addEventListener('click', () => loadTeacherClip(clip.id));
        teacherButtons.set(clip.id, btn);
        teacherClips.appendChild(btn);
      }
      activeTeacher = clips[0].id;
      sync();
    })
    .catch(() => {
      teacherClips.textContent = '未找到 /teacher 数据';
    });

  teacherPlayBtn.addEventListener('click', async () => {
    if (teacher.playing) {
      teacher.pause();
    } else {
      teacherOn();
      if (!teacher.ready) await loadTeacherClip(activeTeacher || teacher.clips?.[0]?.id);
      else await teacher.play();
      player.stop();
    }
    sync();
  });

  document.getElementById('btn-teacher-stop').addEventListener('click', () => {
    teacher.stop();
    teacherOff();
    player.play('idle', { fade: 0.3 });
    sync();
  });

  teacherProgress.addEventListener('input', () => {
    if (!teacher.ready) return;
    teacher.seek((parseFloat(teacherProgress.value) / 1000) * teacher.duration);
    teacherTime.textContent = `${teacher.time.toFixed(1)}s`;
  });

  setInterval(() => {
    if (!teacher.ready) return;
    const d = teacher.duration || 0;
    teacherProgress.value = String(d ? Math.round((teacher.time / d) * 1000) : 0);
    teacherTime.textContent = `${teacher.time.toFixed(1)}s`;
    teacherText.textContent = teacher.meta?.text || '';
    teacherPlayBtn.textContent = teacher.playing ? '暂停' : '播放';
    teacherButtons.forEach((btn, id) => btn.classList.toggle('active', teacher.active && activeTeacher === id));

    if (lip) {
      micMeter.style.width = `${Math.round(Math.min(1, lip.level) * 100)}%`;
      const st = lip.status();
      if (st.enabled) micStatus.textContent = `${st.text} · 输入电平 ${(st.level * 100).toFixed(0)}%`;
    }
  }, 160);

  /* ---------- Mixamo / VRMA 动作库 ---------- */
  const makeClipSection = ({ player, kind, hintEl, clipsEl, fileInput, importBtn, stopBtn, accept, importTip }) => {
    const buttons = new Map();

    const sync = () => {
      const st = player.status();
      buttons.forEach((btn, id) => btn.classList.toggle('active', st.id === id && st.weight > 0.01));
    };

    const render = () => {
      const list = player.list();
      clipsEl.innerHTML = '';
      buttons.clear();
      if (!list.length) {
        clipsEl.innerHTML = '<span class="hint">还没有导入动作</span>';
        return;
      }
      for (const clip of list) {
        const btn = document.createElement('button');
        btn.textContent = clip.label.length > 8 ? `${clip.label.slice(0, 8)}…` : clip.label;
        btn.title = `${clip.label} · ${clip.duration.toFixed(1)}s`;
        btn.dataset.id = clip.id;
        btn.addEventListener('click', () => {
          try {
            player.play(clip.id);
            sync();
            showToast(`播放 ${kind} 动作：${clip.label}`, 2600, 'info');
          } catch (err) {
            showToast(`播放失败：${err.message}`, 5000);
          }
        });
        buttons.set(clip.id, btn);
        clipsEl.appendChild(btn);
      }
      sync();
    };

    const importFiles = async (files) => {
      const list = [...files].filter((f) => accept.test(f.name));
      if (!list.length) {
        showToast(`没有可用的 ${kind} 动作文件`, 4000);
        return;
      }
      for (const file of list) {
        hintEl.textContent = `正在解析 ${file.name} …`;
        try {
          const clip = await player.importFile(file);
          showToast(`已导入「${clip.label}」· ${clip.duration.toFixed(1)}s`, 3200, 'info');
        } catch (err) {
          showToast(`${file.name} 导入失败：${err.message}`, 6500);
        }
      }
      hintEl.textContent = importTip;
      render();
    };

    importBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files?.length) importFiles(fileInput.files);
      fileInput.value = '';
    });
    stopBtn.addEventListener('click', () => {
      player.stop();
      sync();
    });

    player.onChange = render;
    player.ready().then(render);
    render();
    return { sync, render, importFiles };
  };

  const mixamoSection = makeClipSection({
    player: mixamo,
    kind: 'Mixamo',
    hintEl: document.getElementById('mixamo-hint'),
    clipsEl: document.getElementById('mixamo-clips'),
    fileInput: document.getElementById('mixamo-file'),
    importBtn: document.getElementById('btn-mixamo-import'),
    stopBtn: document.getElementById('btn-mixamo-stop'),
    accept: /\.(fbx|glb|gltf)$/i,
    importTip: '拖进 FBX 即可',
  });

  const vrmaSection = makeClipSection({
    player: vrma,
    kind: 'VRMA',
    hintEl: document.getElementById('vrma-hint'),
    clipsEl: document.getElementById('vrma-clips'),
    fileInput: document.getElementById('vrma-file'),
    importBtn: document.getElementById('btn-vrma-import'),
    stopBtn: document.getElementById('btn-vrma-stop'),
    accept: /\.vrma$/i,
    importTip: '拖进 .vrma 即可',
  });

  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    const vrmaFiles = files.filter((f) => /\.vrma$/i.test(f.name));
    const rigFiles = files.filter((f) => /\.(fbx|glb|gltf)$/i.test(f.name));
    if (!vrmaFiles.length && !rigFiles.length) return;
    e.preventDefault();
    if (vrmaFiles.length) vrmaSection.importFiles(vrmaFiles);
    if (rigFiles.length) mixamoSection.importFiles(rigFiles);
  });

  /* ---------- 自主行为 / 麦克风口型 ---------- */
  const autonomyRow = document.getElementById('autonomy-row');
  const micBtn = document.getElementById('btn-mic');
  const micGain = document.getElementById('mic-gain');
  const micGainVal = document.getElementById('mic-gain-val');
  const micMeter = document.getElementById('mic-meter');
  const micStatus = document.getElementById('mic-status');
  const autoButtons = new Map();

  const saveAuto = () => {
    try {
      localStorage.setItem('avatar.autonomy', JSON.stringify({
        gaze: autonomy.enabled,
        head: autonomy.headFollow,
        gain: lip.sensitivity,
      }));
    } catch { /* ignore */ }
  };

  const addAutoToggle = (id, label, get, set) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.addEventListener('click', () => {
      set(!get());
      sync();
    });
    autoButtons.set(id, { btn, get });
    autonomyRow.appendChild(btn);
  };

  addAutoToggle('gaze', '视线跟随鼠标', () => autonomy.enabled, (v) => { autonomy.setEnabled(v); saveAuto(); });
  addAutoToggle('head', '头部微跟随', () => autonomy.headFollow, (v) => { autonomy.setHeadFollow(v); saveAuto(); });

  try {
    const saved = JSON.parse(localStorage.getItem('avatar.autonomy') || '{}');
    if (saved.gaze === false) autonomy.setEnabled(false);
    if (saved.head === false) autonomy.setHeadFollow(false);
    if (saved.gain) lip.setSensitivity(saved.gain);
  } catch { /* ignore */ }

  micGain.value = String(lip.sensitivity);
  micGainVal.textContent = `${lip.sensitivity.toFixed(1)}×`;
  micGain.addEventListener('input', () => {
    const v = parseFloat(micGain.value);
    lip.setSensitivity(v);
    micGainVal.textContent = `${v.toFixed(1)}×`;
    saveAuto();
  });

  micBtn.addEventListener('click', async () => {
    if (lip.enabled && lip.sourceKind === 'mic') {
      lip.stop();
      micBtn.textContent = '开启麦克风';
      micStatus.textContent = '已关闭麦克风';
      sync();
      return;
    }
    try {
      companion.stopSpeech();
      await lip.startMic();
      micBtn.textContent = '关闭麦克风';
      micStatus.textContent = '麦克风监听中，说话时口型会同步。';
      if (teacher.active) {
        teacher.stop();
        teacherOff();
        player.play('idle', { fade: 0.3 });
      }
    } catch (err) {
      micBtn.textContent = '开启麦克风';
      micStatus.textContent = `麦克风不可用：${err.message}`;
      showToast(`麦克风开启失败：${err.message}`, 6000);
    }
    sync();
  });

  /* ---------- 对话 / 摄像头 / LLM ---------- */
  const chatDock = document.getElementById('chat-dock');
  const chatLog = document.getElementById('chat-log');
  const chatState = document.getElementById('chat-state');
  const chatDot = document.getElementById('chat-dot');
  const chatInput = document.getElementById('chat-input');
  const chatSettings = document.getElementById('chat-settings');
  const llmBase = document.getElementById('llm-base');
  const llmModel = document.getElementById('llm-model');
  const llmKey = document.getElementById('llm-key');
  const llmSystem = document.getElementById('llm-system');
  const llmPresets = document.getElementById('llm-presets');
  const camPreview = document.getElementById('cam-preview');
  const camBtn = document.getElementById('btn-camera');
  const camDockBtn = document.getElementById('btn-camera-dock');
  const camStatus = document.getElementById('cam-status');

  const cfg = brain.config;
  llmBase.value = cfg.baseURL || '';
  llmModel.value = cfg.model || '';
  llmKey.value = cfg.apiKey || '';
  llmSystem.value = cfg.system || DEFAULT_SYSTEM_PROMPT;

  for (const preset of LLM_PRESETS) {
    const btn = document.createElement('button');
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      llmBase.value = preset.baseURL;
      llmModel.value = preset.model;
      if (preset.apiKey) llmKey.value = preset.apiKey;
    });
    llmPresets.appendChild(btn);
  }

  /* ---------- 朗读语音：选择 / 试听 ---------- */
  const ttsVoice = document.getElementById('tts-voice');
  const ttsHint = document.getElementById('tts-hint');

  const fillVoices = () => {
    const voices = speech.listVoices();
    if (!voices.length) {
      ttsVoice.innerHTML = '<option value="">正在加载语音…</option>';
      return;
    }
    const current = speech.status().voiceId;
    ttsVoice.innerHTML = '';
    const addGroup = (label, list) => {
      if (!list.length) return;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const v of list) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.engine === 'neural' ? v.name : `${v.name}（系统）`;
        if (v.id === current) opt.selected = true;
        group.appendChild(opt);
      }
      ttsVoice.appendChild(group);
    };
    addGroup('神经语音 · 在线（更自然）', voices.filter((v) => v.engine === 'neural'));
    addGroup('系统语音 · 本地', voices.filter((v) => v.engine !== 'neural'));
  };
  fillVoices();
  setTimeout(fillVoices, 300);
  if (speech.supported) {
    setTimeout(fillVoices, 1200);
    try {
      window.speechSynthesis.addEventListener('voiceschanged', fillVoices);
    } catch { /* ignore */ }
  }

  ttsVoice.addEventListener('change', () => {
    const label = speech.setVoice(ttsVoice.value);
    ttsHint.textContent = `已切换为 ${label}`;
    speech.resume();
    speech.speak('你好，我是你的 AI 老师。', { interrupt: true });
  });

  document.getElementById('btn-tts-test').addEventListener('click', () => {
    speech.resume();
    speech.speak('你好，我是你的 AI 老师，现在的声音你听得到吗？', { interrupt: true });
    const st = speech.status();
    ttsHint.textContent = st.neural
      ? `正在朗读 · ${st.voice}`
      : (st.supported ? `正在用系统语音朗读 · ${st.voice}` : '当前浏览器不支持语音合成，只会做口型');
  });

  const scrollLog = () => {
    chatLog.scrollTop = chatLog.scrollHeight;
  };

  function appendMessage(role, text = '') {
    const el = document.createElement('div');
    el.className = `msg ${role}`;
    el.textContent = text;
    chatLog.appendChild(el);
    scrollLog();
    return el;
  }

  let assistantBubble = null;

  companion.onUser = (text) => appendMessage('user', text);
  companion.onAssistantStart = () => {
    assistantBubble = appendMessage('assistant', '');
    assistantBubble.classList.add('pending');
  };
  companion.onAssistantDelta = (visible) => {
    if (!assistantBubble) assistantBubble = appendMessage('assistant', '');
    assistantBubble.classList.remove('pending');
    assistantBubble.textContent = visible;
    scrollLog();
  };
  companion.onAssistantDone = (visible) => {
    if (assistantBubble) {
      assistantBubble.classList.remove('pending');
      if (visible) assistantBubble.textContent = visible;
    }
    assistantBubble = null;
  };
  companion.onError = (err) => {
    appendMessage('system', `出错了：${err.message}`);
  };

  // 对话里让她做动作 → 生成参数后，把参数同步到代码控制台
  companion.onMotionStart = (text, opts = {}) => {
    appendMessage('system', opts.local
      ? `正在执行「${text}」的动作…`
      : `DeepSeek 正在为「${text}」生成动作参数…`);
  };
  companion.onMotionError = (err) => {
    appendMessage('system', `动作编排失败：${err.message}`);
  };
  companion.onMotionDone = (plan) => {
    if (!plan?.frames?.length) return;
    const isLocal = plan.source === 'local';
    const total = plan.frames.reduce((sum, f) => sum + (Number(f.duration) || 0), 0);
    if (aiStatus) {
      aiStatus.textContent = `✓ ${plan.frames.length} 段 · ${total.toFixed(1)}s`;
      aiStatus.style.color = '#7ef0d0';
    }
    const body = { say: plan.say || '', hold: !!plan.hold, frames: plan.frames };
    codeEl.value = `// 由对话触发，${isLocal ? '本地动作库' : 'DeepSeek 生成'}的关键帧参数\nAVATAR.ai.apply(${JSON.stringify(body, null, 2)});`;
    // 自动切到「代码」页，让用户直接看到写入的参数
    showTab('code');
    codeEl.scrollTop = 0;
    showToast(`${isLocal ? '动作' : 'DeepSeek 动作参数'}已写入代码控制台 · ${plan.frames.length} 段`, 4200, 'info');
  };

  const setSettingsOpen = (open) => {
    chatSettings.hidden = !open;
    chatDock.classList.toggle('settings-open', open);
  };

  document.getElementById('btn-chat-set').addEventListener('click', () => {
    setSettingsOpen(chatSettings.hidden);
  });

  document.getElementById('btn-chat-fold').addEventListener('click', (e) => {
    chatDock.classList.toggle('folded');
    e.currentTarget.textContent = chatDock.classList.contains('folded') ? '▸' : '▾';
  });

  document.getElementById('btn-llm-save').addEventListener('click', () => {
    brain.setConfig({
      baseURL: llmBase.value.trim() || '/llm/v1',
      model: llmModel.value.trim() || 'deepseek-flash',
      apiKey: llmKey.value.trim(),
      system: llmSystem.value.trim() || DEFAULT_SYSTEM_PROMPT,
    });
    chatSettings.hidden = true;
    chatDock.classList.remove('settings-open');
    showToast(brain.configured ? `LLM 配置已保存 · 模型 ${brain.config.model}` : '已保存；还没填 API Key，将先使用本地兜底回复', 5000);
    refreshChatUi();
  });

  document.getElementById('btn-llm-reset').addEventListener('click', () => {
    companion.reset();
    chatLog.innerHTML = '';
    appendMessage('system', '对话已清空');
    refreshChatUi();
  });

  const sendChat = async () => {
    const text = chatInput.value.trim();
    if (!text || companion.thinking) return;
    chatInput.value = '';
    // 在点击/回车的同步调用链里唤醒 TTS 引擎（浏览器暂停状态下会静默不读）
    speech.resume();
    try {
      await companion.send(text);
    } catch {
      // 错误已经通过 companion.onError 展示
    }
  };

  document.getElementById('btn-chat-send').addEventListener('click', sendChat);
  document.getElementById('btn-chat-stop').addEventListener('click', () => {
    companion.stopSpeech();
  });
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  });

  const toggleCamera = async () => {
    if (camera.active) {
      camera.stop();
      autonomy.clearCameraFace();
      showToast('摄像头已关闭，视线恢复为鼠标跟随', 2600);
      refreshChatUi();
      return;
    }
    try {
      await camera.start(camPreview);
      showToast('摄像头已开启：角色会跟随镜头里你的脸', 3200);
    } catch (err) {
      showToast(`摄像头开启失败：${err.message}`, 7000);
    }
    refreshChatUi();
  };

  camBtn.addEventListener('click', toggleCamera);
  camDockBtn.addEventListener('click', toggleCamera);

  function refreshChatUi() {
    const st = companion.status();
    const cam = camera.status();

    // 状态灯
    let label = '就绪';
    let dot = 'live';
    if (st.thinking) {
      label = '思考中…';
      dot = 'busy';
    } else if (st.speaking) {
      label = '说话中…';
      dot = 'speak';
    } else if (cam.active && cam.visible) {
      label = '正看着你';
      dot = 'live';
    } else if (cam.active) {
      label = '等待人脸…';
      dot = 'busy';
    } else if (!st.configured) {
      label = '未配置 Key';
      dot = '';
    }
    chatState.textContent = label;
    chatDot.className = `chat-dot ${dot}`.trim();

    // 摄像头按钮 / 预览
    camBtn.textContent = camera.active ? '关闭摄像头' : '开启摄像头';
    camDockBtn.textContent = camera.active ? '关闭' : '摄像头';
    camBtn.classList.toggle('active', camera.active);
    camDockBtn.classList.toggle('active', camera.active);
    camPreview.classList.toggle('on', camera.active);

    if (camera.active) {
      camStatus.textContent = cam.visible
        ? `摄像头跟随中 · 已检测到人脸（${cam.fps} fps）`
        : '摄像头已开启，正在寻找人脸…';
    } else {
      camStatus.textContent = '开启后角色会看向镜头里的你。画面只在本机处理，不上传。';
    }
  }

  // 摄像头按钮在「交互」标签页与对话 Dock 里是同一个开关
  window.addEventListener('beforeunload', () => {
    camera.stop();
  });

  refreshChatUi();
  setInterval(refreshChatUi, 250);
  appendMessage('system', '输入一句话开始聊天。未配置 API Key 时会用本地兜底回复。');

  /* ---------- 手型 ---------- */
  const handRow = document.getElementById('hand-row');
  const handButtons = new Map();
  let activeHand = 'auto';

  const setHand = (id) => {
    activeHand = id;
    if (id === 'auto') rig.clearHands();
    else {
      rig.setHand('left', id);
      rig.setHand('right', id);
    }
    sync();
  };

  const autoBtn = document.createElement('button');
  autoBtn.textContent = '跟随动作';
  autoBtn.addEventListener('click', () => setHand('auto'));
  handButtons.set('auto', autoBtn);
  handRow.appendChild(autoBtn);

  for (const [id, preset] of Object.entries(HAND_PRESETS)) {
    const btn = document.createElement('button');
    btn.textContent = preset.label;
    btn.addEventListener('click', () => setHand(id));
    handButtons.set(id, btn);
    handRow.appendChild(btn);
  }

  /* ---------- 骨骼检查器 ---------- */
  for (const name of rig.bones.keys()) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = boneLabel(name);
    boneSelect.appendChild(opt);
  }

  function buildBoneSliders(name) {
    selectedBone = name;
    boneSliders.innerHTML = '';
    boneRanges = { x: null, y: null, z: null };
    for (const axis of ['x', 'y', 'z']) {
      const row = document.createElement('div');
      row.className = 'bone-slider';
      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '-180';
      input.max = '180';
      input.step = '1';
      const valueEl = document.createElement('em');
      valueEl.textContent = '0°';
      input.addEventListener('input', () => {
        const cur = rig.getManualBone(selectedBone);
        cur[axis] = parseFloat(input.value);
        rig.setBone(selectedBone, cur);
        valueEl.textContent = `${Math.round(cur[axis])}°`;
      });
      row.append(label, input, valueEl);
      boneSliders.appendChild(row);
      boneRanges[axis] = { input, valueEl };
    }
    refreshBoneSliders();
  }

  function refreshBoneSliders() {
    if (!selectedBone) return;
    const cur = rig.getManualBone(selectedBone);
    for (const axis of ['x', 'y', 'z']) {
      const ref = boneRanges[axis];
      if (!ref) continue;
      ref.input.value = String(cur[axis] || 0);
      ref.valueEl.textContent = `${Math.round(cur[axis] || 0)}°`;
    }
  }

  if (rig.bones.size) buildBoneSliders(rig.bones.keys().next().value);

  boneSelect.addEventListener('change', () => buildBoneSliders(boneSelect.value));

  document.getElementById('btn-bone-reset').addEventListener('click', () => {
    rig.setBone(selectedBone, { x: 0, y: 0, z: 0 });
    refreshBoneSliders();
  });

  document.getElementById('btn-pose-reset').addEventListener('click', () => {
    player.stop();
    rig.resetPose();
    refreshBoneSliders();
    sync();
  });

  window.addEventListener('avatar:bone', refreshBoneSliders);

  /* ---------- 面部重置 ---------- */
  document.getElementById('btn-face-reset').addEventListener('click', () => {
    face.clearAll();
    resetARKitSliders();
    sync();
  });

  function resetARKitSliders() {
    for (const [name, ref] of arkitRows) {
      ref.input.value = '0';
      ref.valueEl.textContent = '0.00';
      if (!ref.input.disabled) face.setARKit({ [name]: 0 });
    }
  }

  /* ---------- 代码控制台 ---------- */
  codeEl.value = `// 面部：ARKit 52 权重（0~1），未映射的参数会自动忽略
AVATAR.face.setARKit({
  jawOpen: 0.35,
  mouthSmileLeft: 0.7,
  mouthSmileRight: 0.7,
  eyeSquintLeft: 0.3,
  eyeSquintRight: 0.3,
});

// 口型：A / I / U / E / O / CLOSE / SMALL
// AVATAR.face.setViseme('A', 0.8)

// 手型：relax / open / fist / grip / point / thumbsUp
// AVATAR.hand('right', 'fist')

// 身体：骨骼角度（度），叠加在动作之上
AVATAR.bone('head', { x: -6, y: 14, z: 3 });
AVATAR.gaze(16, -6);

// 动作：idle / walk / run / wave / bow / nod / shake /
//       dance / sit / jump / clap / point / shrug / think
AVATAR.play('wave');

// 自主行为（AIRI 式）：视线跟随鼠标 / 头部微跟随
AVATAR.autonomy.enable(true).autonomy.headFollow(true);
// AVATAR.autonomy.status()

// 口型同步：麦克风，或绑定某个音频元素
// AVATAR.lipSync.mic().then(() => console.log(AVATAR.lipSync.status()))
// AVATAR.lipSync.attach(document.querySelector('audio'))

// 对话：AVATAR.chat.send('你好') / AVATAR.camera.start()
// AVATAR.chat.send('你好，你能看到我吗？')

// AI 编排：一句自然语言 → DeepSeek 生成骨骼/手型/表情参数并执行
// AVATAR.ai.perform('先鞠躬问好，再右手比心，最后挥手告别')

// 其他：AVATAR.stop() / AVATAR.root({ y: -0.1 }) / AVATAR.listActions()`;

  function runCode() {
    const code = codeEl.value;
    try {
      const fn = new Function('AVATAR', `"use strict";\n${code}`);
      fn(window.AVATAR);
      codeStatus.textContent = '✓ 已执行';
      codeStatus.style.color = '#7ef0d0';
      sync();
    } catch (err) {
      codeStatus.textContent = '✗ ' + err.message;
      codeStatus.style.color = '#ff7a8a';
      showToast(`代码执行失败：${err.message}`, 6000);
    }
  }

  document.getElementById('btn-run').addEventListener('click', runCode);
  codeEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runCode();
    }
  });

  /* ---------- AI 动作编排 ---------- */
  const aiPromptEl = document.getElementById('ai-prompt');
  const aiStatus = document.getElementById('ai-status');
  const btnAi = document.getElementById('btn-ai-direct');

  btnAi?.addEventListener('click', async () => {
    const text = (aiPromptEl?.value || '').trim();
    if (!text) {
      showToast('先写一句动作描述，例如「先鞠躬再挥手」', 3500, 'info');
      aiPromptEl?.focus();
      return;
    }
    if (!ai) {
      showToast('动作编排模块还没就绪', 4000);
      return;
    }

    btnAi.disabled = true;
    aiStatus.textContent = 'DeepSeek 编排中…';
    aiStatus.style.color = 'var(--accent-2)';
    try {
      const plan = await ai.perform(text);
      const total = plan.frames.reduce((sum, f) => sum + (Number(f.duration) || 0), 0);
      aiStatus.textContent = `✓ ${plan.frames.length} 段 · ${total.toFixed(1)}s`;
      aiStatus.style.color = '#7ef0d0';
      // 把生成的参数写进代码控制台，方便继续微调
      codeEl.value = `// DeepSeek 生成的关键帧参数，改完 Ctrl+Enter 重新执行\nAVATAR.ai.apply(${JSON.stringify(plan, null, 2)});`;
    } catch (err) {
      aiStatus.textContent = '✗ ' + err.message;
      aiStatus.style.color = '#ff7a8a';
      showToast(`动作编排失败：${err.message}`, 7000);
    } finally {
      btnAi.disabled = false;
    }
  });

  aiPromptEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      btnAi.click();
    }
  });

  /* ---------- 同步 ---------- */
  function sync() {
    currentActionEl.textContent = player.currentLabel;
    actionButtons.forEach((btn, id) => btn.classList.toggle('active', player.currentId === id));

    presetButtons.forEach((btn, id) => btn.classList.toggle('active', face.activePreset === id));
    handButtons.forEach((btn, id) => btn.classList.toggle('active', activeHand === id));
    autoButtons.forEach(({ btn, get }) => btn.classList.toggle('active', get()));
    teacherButtons.forEach((btn, id) => btn.classList.toggle('active', teacher.active && activeTeacher === id));
    mixamoSection.sync();
    vrmaSection.sync();

    for (const [name, ref] of arkitRows) {
      const v = face.arkitTargets.get(name) || 0;
      ref.input.value = String(v);
      ref.valueEl.textContent = v.toFixed(2);
    }

    const speed = player.speed;
    speedEl.value = String(speed);
    speedVal.textContent = `${speed.toFixed(2)}×`;

    refreshBoneSliders();
  }

  return { sync };
}
