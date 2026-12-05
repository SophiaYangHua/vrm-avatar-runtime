// Cloudflare Worker：把微软 Edge 神经语音（晓晓等）代理成普通 HTTPS 接口。
// GitHub Pages 只能托管静态文件，浏览器又无法直连微软的 WebSocket，所以线上需要这一层。

const TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WIN_EPOCH = 11644473600;
const GEC_VERSION = '2-143.0.3650.96';
const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';

/* Sec-MS-GEC v2：CS64 校验和 + SHA-256，算法来自微软 Edge Read Aloud 客户端 */
const EDGE_COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.';
const SWAP_FIRST_WORD = { swappedWord: 0xef0569fb, swappedSum: 0x76f50f34, swappedProduct: 0xc3efea97 };
const SWAP_SECOND_WORD = { swappedWord: 0xc31713db, swappedSum: 0x1881ce3c, swappedProduct: 0x35bd1ec9 };
const MIX_FIRST_WORD = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83];
const MIX_SECOND_WORD = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69];

function swapHalves(value) {
  return ((value << 16) | (value >>> 16)) >>> 0;
}

function swapTerm(word, key, multipliers) {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), multipliers.swappedWord);
  const product = Math.imul(swapHalves(sum), multipliers.swappedSum) >>> 0;
  return (Math.imul(swapHalves(product), multipliers.swappedProduct) + product) >>> 0;
}

function swapAndMultiply(value, multipliers) {
  let out = value;
  for (const multiplier of multipliers) out = Math.imul(swapHalves(out), multiplier) >>> 0;
  return out;
}

function toUpperHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function cs64(message, digest) {
  const digestView = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const firstKey = (digestView.getUint32(0, true) | 1) >>> 0;
  const secondKey = (digestView.getUint32(4, true) | 1) >>> 0;

  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8);
  padded.set(message);
  const words = new DataView(padded.buffer);

  let swapSum = 0;
  let lastSwap = 0;
  let mix = 0;
  let mixSum = 0;

  for (let offset = 0; offset < padded.length; offset += 8) {
    const firstWord = words.getUint32(offset, true);
    const secondWord = words.getUint32(offset + 4, true);
    const firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD);
    lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD);
    swapSum = (swapSum + firstSwap + lastSwap) >>> 0;

    mix = swapAndMultiply(Math.imul(mix + firstWord, firstKey), MIX_FIRST_WORD);
    mixSum = (mixSum + mix) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + secondWord, secondKey), MIX_SECOND_WORD);
    mixSum = (mixSum + mix) >>> 0;
  }

  const checksum = new Uint8Array(8);
  const view = new DataView(checksum.buffer);
  view.setUint32(0, lastSwap ^ mix, true);
  view.setUint32(4, swapSum ^ mixSum, true);
  return checksum;
}

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors(), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** 时间戳按 5 分钟对齐后换算成 Windows 100ns 计数，再交给 v2 签名 */
async function gecToken() {
  const ticks = Math.floor(Date.now() / 1000) + WIN_EPOCH;
  const rounded = ticks - (ticks % 300);
  const windowsTicks = rounded * 10000000;
  const message = new TextEncoder().encode(`${EDGE_COPYRIGHT}${windowsTicks}${TRUSTED_TOKEN}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', message));
  return `${toUpperHex(cs64(message, digest))}-${toUpperHex(digest)}`;
}

function escapeXml(text) {
  return text.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function joinChunks(chunks) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function synthesize(text, voice) {
  const token = await gecToken();
  const connId = crypto.randomUUID().replace(/-/g, '');
  const url =
    // Workers 的 fetch 不接受 wss://，必须用 https:// + Upgrade: websocket
    'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1' +
    `?TrustedClientToken=${TRUSTED_TOKEN}&Sec-MS-GEC=${token}` +
    '&Sec-MS-GEC-Version=' + GEC_VERSION +
    `&ConnectionId=${connId}`;

  // Workers 运行时要用 fetch + Upgrade 建立出站 WebSocket，不能用 new WebSocket()
  const upgrade = await fetch(url, {
    headers: {
      Upgrade: 'websocket',
      Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      Pragma: 'no-cache',
      'Cache-Control': 'no-cache',
      'User-Agent': EDGE_UA,
    },
  });
  const ws = upgrade.webSocket;
  if (!ws) throw new Error(`WebSocket 升级失败（${upgrade.status}）`);
  ws.accept();

  return new Promise((resolve, reject) => {
    const chunks = [];
    const logs = [];
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* 已关闭 */ }
      if (err) {
        err.logs = logs.slice(0, 10);
        reject(err);
        return;
      }
      if (!chunks.length) {
        const empty = new Error('没有收到音频数据');
        empty.logs = logs.slice(0, 10);
        reject(empty);
        return;
      }
      resolve(joinChunks(chunks));
    };

    const timer = setTimeout(() => finish(new Error('语音合成超时')), 15000);

    ws.addEventListener('message', async (event) => {
      logs.push(typeof event.data === 'string' ? event.data.slice(0, 50) : `binary(${event.data && event.data.byteLength})`);
      if (typeof event.data === 'string') {
        if (event.data.includes('Path:turn.end')) finish(null);
        return;
      }
      // Pages 运行时给的是 Blob，Workers 给的是 ArrayBuffer，两种都要兼容
      let buffer = null;
      if (event.data instanceof ArrayBuffer) buffer = event.data;
      else if (event.data && typeof event.data.arrayBuffer === 'function') buffer = await event.data.arrayBuffer();
      if (!buffer) return;
      const headerLen = new DataView(buffer).getUint16(0, false);
      const header = new TextDecoder().decode(new Uint8Array(buffer, 2, headerLen));
      if (header.includes('Path:audio')) {
        chunks.push(new Uint8Array(buffer, 2 + headerLen));
      }
    });

    ws.addEventListener('error', () => finish(new Error('WebSocket 连接失败')));
    ws.addEventListener('close', () => finish(null));

    // accept() 之后连接已经是 OPEN，open 事件不会再触发，必须直接发送
    try {
      const ts = new Date().toISOString();
      ws.send(
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
              },
            },
          },
        })
      );
      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
        `<voice name='${voice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
      ws.send(
        `X-RequestId:${connId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`
      );
      logs.push('sent');
    } catch (err) {
      finish(err);
    }
  });
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors() });

    const url = new URL(request.url);
    const text = (url.searchParams.get('text') || '').slice(0, 500).trim();
    const voice = url.searchParams.get('voice') || 'zh-CN-XiaoxiaoNeural';
    if (!text) return json({ error: '缺少 text 参数' }, 400);

    try {
      const audio = await synthesize(text, voice);
      return new Response(audio, {
        headers: {
          ...cors(),
          'Content-Type': 'audio/mpeg',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    } catch (err) {
      return json({ error: String((err && err.message) || err), logs: err && err.logs }, 502);
    }
  },
};

