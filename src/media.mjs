import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { managedFfmpegPath } from './ffmpeg-install.mjs';

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytesRead));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function humanBytes(bytes) {
  if (!Number.isFinite(bytes)) return '未知';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KiB`;
  return `${bytes} B`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '未知';
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  const bytesRead = fs.readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

export function readImageDimensions(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const data = readAt(fd, 0, 262144);
    if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      return { format: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
    }
    if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
      let offset = 2;
      const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
      while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) { offset++; continue; }
        const marker = data[offset + 1];
        offset += 2;
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (marker === 0xda || offset + 2 > data.length) break;
        const length = data.readUInt16BE(offset);
        if (length < 2) break;
        if (sof.has(marker) && offset + 7 <= data.length) {
          return { format: 'jpeg', height: data.readUInt16BE(offset + 3), width: data.readUInt16BE(offset + 5) };
        }
        offset += length;
      }
      return { format: 'jpeg', width: null, height: null };
    }
    if (data.length >= 26 && data[0] === 0x42 && data[1] === 0x4d) {
      return { format: 'bmp', width: Math.abs(data.readInt32LE(18)), height: Math.abs(data.readInt32LE(22)) };
    }
    if (data.length >= 30 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
      const kind = data.toString('ascii', 12, 16);
      if (kind === 'VP8X') return { format: 'webp', width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
      if (kind === 'VP8 ' && data.length >= 30) return { format: 'webp', width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L' && data.length >= 25) {
        const bits = data.readUInt32LE(21);
        return { format: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function probeWithFfprobe(filePath, options = {}) {
  const commands = [];
  if (options.dataDir) {
    const managed = managedFfmpegPath(options.dataDir, 'ffprobe');
    if (fs.existsSync(managed)) commands.push(managed);
  }
  commands.push('ffprobe');
  for (const command of commands) {
    const run = spawnSync(command, [
      '-v', 'error',
      '-show_entries', 'format=duration,bit_rate,format_name',
      '-show_entries', 'stream=codec_name,codec_type,sample_rate,channels',
      '-of', 'json', filePath,
    ], { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    if (run.error?.code === 'ENOENT' || run.status !== 0) continue;
    try {
      const data = JSON.parse(run.stdout);
      const format = data.format || {};
      const stream = (data.streams || []).find((item) => item.codec_type === 'audio');
      const durationSec = Number(format.duration);
      const bitrateBps = Number(format.bit_rate);
      if (!Number.isFinite(durationSec) || durationSec <= 0) continue;
      return {
        durationSec,
        bitrateBps: Number.isFinite(bitrateBps) ? bitrateBps : null,
        codec: stream?.codec_name || null,
        sampleRate: stream?.sample_rate ? Number(stream.sample_rate) : null,
        channels: stream?.channels ?? null,
        source: 'ffprobe',
      };
    } catch {
      continue;
    }
  }
  return null;
}

function probeWav(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = readAt(fd, 0, 12);
    if (header.length < 12 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return null;
    let position = 12;
    let fmt = null;
    let dataSize = null;
    for (let i = 0; i < 256 && position + 8 <= fs.fstatSync(fd).size; i++) {
      const chunk = readAt(fd, position, 8);
      const id = chunk.toString('ascii', 0, 4);
      const size = chunk.readUInt32LE(4);
      position += 8;
      if (id === 'fmt ') {
        const body = readAt(fd, position, Math.min(size, 64));
        if (body.length < 16) return null;
        const formatCode = body.readUInt16LE(0);
        const channels = body.readUInt16LE(2);
        const sampleRate = body.readUInt32LE(4);
        const byteRate = body.readUInt32LE(8);
        const bits = body.readUInt16LE(14);
        fmt = { formatCode, channels, sampleRate, byteRate, bits };
      } else if (id === 'data') {
        dataSize = size;
        break;
      }
      position += size + (size % 2);
    }
    if (!fmt || !dataSize || !fmt.byteRate) return null;
    return {
      durationSec: dataSize / fmt.byteRate,
      bitrateBps: fmt.byteRate * 8,
      codec: fmt.formatCode === 1 ? `pcm_s${fmt.bits}le` : fmt.formatCode === 3 ? 'pcm_f32le' : 'pcm',
      sampleRate: fmt.sampleRate,
      channels: fmt.channels,
      source: 'wav-header',
    };
  } finally {
    fs.closeSync(fd);
  }
}

function readBoxHeader(fd, position, end) {
  if (position + 8 > end) return null;
  const header = readAt(fd, position, 16);
  if (header.length < 8) return null;
  let size = header.readUInt32BE(0);
  const type = header.toString('ascii', 4, 8);
  let headerSize = 8;
  if (size === 1) {
    if (header.length < 16) return null;
    const big = header.readBigUInt64BE(8);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(big);
    headerSize = 16;
  } else if (size === 0) {
    size = end - position;
  }
  if (size < headerSize || position + size > end) return null;
  return { type, size, headerSize };
}

function findMp4AudioMeta(moov) {
  let found = null;
  function walk(start, end, depth) {
    if (found || depth > 7) return;
    let position = start;
    while (position + 8 <= end) {
      let size = moov.readUInt32BE(position);
      const type = moov.toString('ascii', position + 4, position + 8);
      let headerSize = 8;
      if (size === 1) {
        if (position + 16 > end) return;
        const big = moov.readBigUInt64BE(position + 8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) return;
        size = Number(big);
        headerSize = 16;
      } else if (size === 0) {
        size = end - position;
      }
      if (size < headerSize || position + size > end) return;
      const body = position + headerSize;
      if (type === 'mvhd' || type === 'mdhd') {
        const version = moov[body];
        const timescaleOffset = version === 1 ? 20 : 12;
        const durationOffset = version === 1 ? 24 : 16;
        if (body + durationOffset + (version === 1 ? 8 : 4) <= position + size) {
          const timescale = moov.readUInt32BE(body + timescaleOffset);
          const duration = version === 1 ? Number(moov.readBigUInt64BE(body + durationOffset)) : moov.readUInt32BE(body + durationOffset);
          if (timescale > 0 && duration > 0) found = Math.max(found || 0, duration / timescale);
        }
      } else if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) {
        walk(body, position + size, depth + 1);
      }
      position += size;
    }
  }
  walk(0, moov.length, 0);
  return found;
}

function probeM4a(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    let position = 0;
    let durationSec = null;
    let hasMp4a = false;
    for (let i = 0; i < 100 && position < fileSize; i++) {
      const box = readBoxHeader(fd, position, fileSize);
      if (!box) break;
      if (box.type === 'moov') {
        const length = Math.min(box.size - box.headerSize, 64 * 1024 * 1024);
        const moov = readAt(fd, position + box.headerSize, length);
        durationSec = findMp4AudioMeta(moov);
        hasMp4a = moov.includes(Buffer.from('mp4a')) || moov.includes(Buffer.from('alac'));
        break;
      }
      position += box.size;
    }
    if (!durationSec) return null;
    return {
      durationSec,
      bitrateBps: Math.round((fileSize * 8) / durationSec),
      codec: hasMp4a ? 'aac' : 'm4a',
      sampleRate: null,
      channels: null,
      source: 'mp4-header',
    };
  } finally {
    fs.closeSync(fd);
  }
}

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

function probeMp3(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    let start = 0;
    const first = readAt(fd, 0, 10);
    if (first.length >= 10 && first.toString('ascii', 0, 3) === 'ID3') {
      const tagSize = ((first[6] & 0x7f) << 21) | ((first[7] & 0x7f) << 14) | ((first[8] & 0x7f) << 7) | (first[9] & 0x7f);
      start = 10 + tagSize;
    }
    const scan = readAt(fd, start, Math.min(1024 * 1024, Math.max(0, stat.size - start)));
    let frameOffset = -1;
    let versionBits = 0, layerBits = 0, bitrateIndex = 0, sampleIndex = 0, padding = 0;
    for (let i = 0; i + 4 < scan.length; i++) {
      if (scan[i] !== 0xff || (scan[i + 1] & 0xe0) !== 0xe0) continue;
      const v = (scan[i + 1] >> 3) & 3;
      const l = (scan[i + 1] >> 1) & 3;
      const b = (scan[i + 2] >> 4) & 15;
      const s = (scan[i + 2] >> 2) & 3;
      const p = (scan[i + 2] >> 1) & 1;
      if (v === 1 || l === 0 || b === 0 || b === 15 || s === 3) continue;
      frameOffset = i; versionBits = v; layerBits = l; bitrateIndex = b; sampleIndex = s; padding = p;
      break;
    }
    if (frameOffset < 0) return null;
    const isV1 = versionBits === 3;
    const bitrateKbps = (layerBits === 1 ? (isV1 ? MP3_BITRATES_V1_L3 : MP3_BITRATES_V2_L3) : (isV1 ? MP3_BITRATES_V1_L3 : MP3_BITRATES_V2_L3))[bitrateIndex];
    const sampleBase = [44100, 48000, 32000][sampleIndex];
    const sampleRate = versionBits === 3 ? sampleBase : versionBits === 2 ? sampleBase / 2 : sampleBase / 4;
    const bitrateBps = bitrateKbps * 1000;
    if (!bitrateBps || !sampleRate) return null;
    const sideInfo = isV1 ? 17 : 32;
    const xingOffset = frameOffset + 4 + sideInfo;
    let durationSec = null;
    if (scan.length > xingOffset + 12) {
      const marker = scan.toString('ascii', xingOffset, xingOffset + 4);
      if (marker === 'Xing' || marker === 'Info') {
        const flags = scan.readUInt32BE(xingOffset + 4);
        if ((flags & 1) && xingOffset + 12 <= scan.length) {
          const frames = scan.readUInt32BE(xingOffset + 8);
          const samplesPerFrame = isV1 ? 1152 : 576;
          if (frames > 0) durationSec = (frames * samplesPerFrame) / sampleRate;
        }
      }
    }
    if (!durationSec) durationSec = Math.max(0, stat.size - start) * 8 / bitrateBps;
    return {
      durationSec,
      bitrateBps,
      codec: 'mp3',
      sampleRate,
      channels: null,
      source: 'mp3-frame',
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function probeAudio(filePath, reportedDurationSec, options = {}) {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.wav') {
    const wav = probeWav(filePath);
    if (wav) return { ...wav, sizeBytes: stat.size };
  }
  const ff = probeWithFfprobe(filePath, options);
  if (ff) return { ...ff, sizeBytes: stat.size };
  let info = ext === '.wav' ? probeWav(filePath) : ext === '.m4a' ? probeM4a(filePath) : ext === '.mp3' ? probeMp3(filePath) : null;
  const reported = Number(reportedDurationSec);
  if ((ext === '.mp3' || !info) && Number.isFinite(reported) && reported > 0 && reported < 24 * 3600) {
    info = {
      ...(info || { codec: ext.slice(1), sampleRate: null, channels: null }),
      durationSec: reported,
      bitrateBps: Math.round((stat.size * 8) / reported),
      source: 'browser-media',
    };
  }
  if (!info) return { unavailable: true, sizeBytes: stat.size, codec: ext.slice(1), durationSec: null, bitrateBps: null };
  return { ...info, sizeBytes: stat.size };
}

export function isValidCropMeta(meta) {
  return meta && ['cx', 'cy', 'side'].every((key) => Number.isFinite(meta[key])) &&
    meta.cx >= 0 && meta.cx <= 1 && meta.cy >= 0 && meta.cy <= 1 && meta.side > 0 && meta.side <= 1.0001;
}
