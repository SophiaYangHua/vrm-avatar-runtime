/**
 * 只把 GLB 里的 PNG 纹理转成 WebP，其余数据（含 VRM 扩展）原样保留。
 * gltf-transform 会丢弃未知的 VRM 扩展，所以这里自己重写 GLB 的 BIN 块。
 *
 * 用法：node scripts/compress-textures.cjs <输入.vrm> <输出.vrm>
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function parseGlb(buffer) {
  if (buffer.readUInt32LE(0) !== GLB_MAGIC) throw new Error('不是 GLB 文件');
  const total = buffer.readUInt32LE(8);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < total) {
    const chunkLen = buffer.readUInt32LE(offset);
    const chunkType = buffer.readUInt32LE(offset + 4);
    const data = buffer.subarray(offset + 8, offset + 8 + chunkLen);
    if (chunkType === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (chunkType === CHUNK_BIN) bin = Buffer.from(data);
    offset += 8 + chunkLen;
  }
  return { json, bin };
}

function pad4(len) {
  return (4 - (len % 4)) % 4;
}

function buildGlb(json, bin) {
  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = pad4(jsonBuf.length);
  const jsonPadded = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = pad4(bin.length);
  const binPadded = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);

  const total = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(GLB_MAGIC, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonPadded.length, 0);
  jsonHeader.writeUInt32LE(CHUNK_JSON, 4);

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binPadded.length, 0);
  binHeader.writeUInt32LE(CHUNK_BIN, 4);

  return Buffer.concat([head, jsonHeader, jsonPadded, binHeader, binPadded]);
}

(async () => {
  const input = process.argv[2];
  const output = process.argv[3];
  if (!input || !output) {
    console.error('用法: node scripts/compress-textures.cjs <输入.vrm> <输出.vrm>');
    process.exit(1);
  }

  const { json, bin } = parseGlb(fs.readFileSync(input));
  const images = json.images || [];
  const views = json.bufferViews || [];

  // 图片 -> bufferView 的新数据
  const replacements = new Map();
  let converted = 0;

  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    if (image.bufferView == null) continue;
    const view = views[image.bufferView];
    if (!view || !view.byteLength) continue;

    const raw = bin.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength);
    if (image.mimeType === 'image/webp') continue;

    try {
      const webp = await sharp(raw)
        .webp({ quality: 82, alphaQuality: 90, effort: 6 })
        .toBuffer();
      if (webp.length < raw.length) {
        replacements.set(image.bufferView, { data: webp, mimeType: 'image/webp' });
        converted += 1;
      }
    } catch (err) {
      console.warn(`跳过 image ${i}: ${err.message}`);
    }
  }

  // 重建 BIN：按 bufferView 原顺序依次写入，图片用新数据
  const pieces = [];
  let offset = 0;
  views.forEach((view, index) => {
    const replace = replacements.get(index);
    const data = replace
      ? replace.data
      : bin.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength);
    const start = offset;
    pieces.push(data);
    offset += data.length;
    const padding = pad4(offset);
    if (padding) {
      pieces.push(Buffer.alloc(padding, 0));
      offset += padding;
    }
    view.byteOffset = start;
    view.byteLength = data.length;
  });

  const newBin = Buffer.concat(pieces);
  json.buffers = [{ byteLength: newBin.length }];

  replacements.forEach((value, viewIndex) => {
    const image = images.find((im) => im.bufferView === viewIndex);
    if (image) image.mimeType = value.mimeType;
  });

  const out = buildGlb(json, newBin);
  fs.writeFileSync(output, out);

  const before = fs.statSync(input).size;
  const after = out.length;
  console.log(`纹理转换 ${converted} 张`);
  console.log(`${path.basename(input)} ${(before / 1048576).toFixed(2)}MB -> ${path.basename(output)} ${(after / 1048576).toFixed(2)}MB`);
  console.log(`VRM 扩展: ${json.extensionsUsed && json.extensionsUsed.includes('VRM') ? '保留' : '缺失'}`);
})();
