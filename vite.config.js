import { defineConfig } from 'vite';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

// 浏览器直连云端 LLM 常被 CORS 拦；走本地代理转发到 OpenAI 兼容接口。
// 目标可用环境变量 LLM_PROXY_TARGET 覆盖，默认 DeepSeek。
const llmProxy = {
  '/llm': {
    target: process.env.LLM_PROXY_TARGET || 'https://api.deepseek.com',
    changeOrigin: true,
    secure: true,
    rewrite: (p) => p.replace(/^\/llm/, ''),
  },
};

/* ------------------------------------------------------------------
 * 微软神经语音（Edge Read Aloud）本地代理：/tts?text=...&voice=...
 * 浏览器内置 speechSynthesis 的本地中文语音很机械，这里用同一个
 * 微软在线音色合成 MP3 返回，前端直接播放。
 * ---------------------------------------------------------------- */
const TTS_FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';
const VOICE_RE = /^zh-CN-[A-Za-z]{2,20}Neural$/;
const ttsCache = new Map();
const CACHE_LIMIT = 160;

// 微软接口会主动断开复用连接（no turn.end），所以每次用新连接，失败再重试一次
let serial = Promise.resolve();

function runSerial(task) {
  const next = serial.then(task, task);
  serial = next.then(() => {}, () => {});
  return next;
}

function synthOnce(voice, text, rate) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };
    const timer = setTimeout(() => finish(reject, new Error('tts timeout')), 12000);

    const tts = new MsEdgeTTS();
    tts.setMetadata(voice, TTS_FORMAT)
      .then(() => {
        const { audioStream } = tts.toStream(text, { rate });
        const chunks = [];
        audioStream.on('data', (c) => chunks.push(c));
        audioStream.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (buf.length < 400) return finish(reject, new Error('empty audio'));
          finish(resolve, buf);
        });
        audioStream.on('error', (err) => finish(reject, err));
      })
      .catch((err) => finish(reject, err));
  });
}

function synthesize(voice, text, rate) {
  const key = `${voice}|${rate}|${text}`;
  const hit = ttsCache.get(key);
  if (hit) return Promise.resolve(hit);

  return runSerial(() => synthOnce(voice, text, rate).catch(() => synthOnce(voice, text, rate)))
    .then((buf) => {
      if (ttsCache.size > CACHE_LIMIT) ttsCache.clear();
      ttsCache.set(key, buf);
      return buf;
    });
}

function ttsMiddleware(req, res, next) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const text = (url.searchParams.get('text') || '').trim().slice(0, 400);
  const voice = url.searchParams.get('voice') || DEFAULT_VOICE;
  const rate = Math.min(2, Math.max(0.5, Number(url.searchParams.get('rate')) || 1));

  if (!text) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'text required' }));
  }
  if (!VOICE_RE.test(voice)) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'unsupported voice' }));
  }

  synthesize(voice, text, rate)
    .then((buf) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', buf.length);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.end(buf);
    })
    .catch((err) => {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: String(err && err.message || err) }));
    });
}

function ttsPlugin() {
  const attach = (server) => {
    server.middlewares.use('/tts', ttsMiddleware);
  };
  return {
    name: 'edge-tts-proxy',
    configureServer: attach,
    configurePreviewServer: attach,
  };
}

export default defineConfig({
  plugins: [ttsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 大文件（模型 / wasm / 动捕数据）不参与热更新监听，避免 Windows 文件锁导致 watcher 崩溃
    watch: {
      ignored: [
        '**/public/models/**',
        '**/public/mediapipe/**',
        '**/public/teacher/**',
        '**/public/motions/**',
        '**/public/*.vrm',
      ],
    },
    proxy: llmProxy,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: llmProxy,
  },
});
