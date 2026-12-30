import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { managedFfmpegPath } from './ffmpeg-install.mjs';

const VIDEO_COMMON = Object.freeze({
  fps: 30,
  videoCodec: 'h264',
  encoder: 'libx264',
  preset: 'veryfast',
  tune: 'stillimage',
  crf: 30,
  pixelFormat: 'yuv420p',
  profile: 'high',
  keyframeInterval: 300,
  audioCodec: 'aac',
  audioBitrateBps: 128000,
  container: 'mp4',
  faststart: true,
});

export const VIDEO_PROFILES = Object.freeze({
  '720p': Object.freeze({
    ...VIDEO_COMMON,
    resolution: '720p',
    width: 1280,
    height: 720,
    level: '3.1',
    maxrateBps: 500000,
    bufsizeBps: 1000000,
  }),
  '1080p': Object.freeze({
    ...VIDEO_COMMON,
    resolution: '1080p',
    width: 1920,
    height: 1080,
    level: '4.0',
    maxrateBps: 1000000,
    bufsizeBps: 2000000,
  }),
});

export const DEFAULT_VIDEO_RESOLUTION = '720p';
export const VIDEO_PROFILE = VIDEO_PROFILES[DEFAULT_VIDEO_RESOLUTION];

export function normalizeVideoResolution(value) {
  if (value == null || value === '') return DEFAULT_VIDEO_RESOLUTION;
  const text = String(value).trim().toLowerCase();
  if (text === '720' || text === '720p') return '720p';
  if (text === '1080' || text === '1080p') return '1080p';
  return null;
}

export function videoProfileFor(resolution) {
  const key = normalizeVideoResolution(resolution) || DEFAULT_VIDEO_RESOLUTION;
  return VIDEO_PROFILES[key];
}

export function isSupportedVideoSize(width, height) {
  const w = Number(width);
  const h = Number(height);
  return Object.values(VIDEO_PROFILES).some((item) => item.width === w && item.height === h);
}

function detectTool(command) {
  const run = spawnSync(command, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  if (run.error || run.status !== 0) {
    return { available: false, command, version: '' };
  }
  const text = `${run.stdout || ''}\n${run.stderr || ''}`;
  const version = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  return { available: true, command, version };
}

export function detectMediaTools(options = {}) {
  const dataDir = options?.dataDir || null;
  const detect = typeof options?.detectTool === 'function' ? options.detectTool : detectTool;
  if (dataDir) {
    const managedFfmpeg = managedFfmpegPath(dataDir, 'ffmpeg');
    if (fs.existsSync(managedFfmpeg)) {
      const ffmpeg = detect(managedFfmpeg);
      if (ffmpeg.available) {
        ffmpeg.source = 'managed';
        const managedFfprobe = managedFfmpegPath(dataDir, 'ffprobe');
        let ffprobe = fs.existsSync(managedFfprobe) ? detect(managedFfprobe) : { available: false, command: managedFfprobe, version: '' };
        if (ffprobe.available) ffprobe.source = 'managed';
        else ffprobe = { ...detect('ffprobe'), source: 'system' };
        return { ffmpeg, ffprobe };
      }
    }
  }
  return {
    ffmpeg: { ...detect('ffmpeg'), source: 'system' },
    ffprobe: { ...detect('ffprobe'), source: 'system' },
  };
}

function resolveEpisodeFile(episode, value) {
  if (!value) return null;
  return path.isAbsolute(value) ? value : path.resolve(episode.dir, value);
}

function fileStatInfo(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  return {
    name: path.basename(filePath),
    sizeBytes: stat.size,
    mtimeMs: Math.trunc(stat.mtimeMs),
  };
}

function sourceMatches(current, saved) {
  if (!current || !saved) return false;
  return Number(saved.sizeBytes) === current.sizeBytes
    && Number(saved.mtimeMs) === current.mtimeMs;
}

export function readVideoMetadata(episodeDir) {
  const file = path.join(episodeDir, 'video.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return null; }
}

export function getVideoState(episode) {
  const metadata = readVideoMetadata(episode.dir);
  const videoPath = path.join(episode.dir, 'video.mp4');
  if (!fs.existsSync(videoPath)) {
    return { exists: false, fresh: false, staleReasons: [], metadata: null, sizeBytes: 0 };
  }

  const videoStat = fs.statSync(videoPath);
  if (!metadata) {
    return {
      exists: true,
      fresh: false,
      staleReasons: ['metadata'],
      metadata: { file: 'video.mp4', sizeBytes: videoStat.size },
      sizeBytes: videoStat.size,
    };
  }

  const staleReasons = [];
  const audioPath = resolveEpisodeFile(episode, episode.meta.audio);
  const coverPath = resolveEpisodeFile(episode, episode.meta.cover);
  if (!sourceMatches(fileStatInfo(audioPath), metadata.sourceAudio)) staleReasons.push('audio');
  if (!sourceMatches(fileStatInfo(coverPath), metadata.sourceCover)) staleReasons.push('cover');

  return {
    exists: true,
    fresh: staleReasons.length === 0,
    staleReasons,
    metadata: { ...metadata, file: 'video.mp4', sizeBytes: videoStat.size },
    sizeBytes: videoStat.size,
  };
}

function hashFileAsync(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(filePath);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function buildVideoSourceRecord(filePath) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('找不到视频来源文件。');
  const before = fileStatInfo(filePath);
  const sha256 = await hashFileAsync(filePath);
  const after = fileStatInfo(filePath);
  if (!before || !after || before.sizeBytes !== after.sizeBytes || before.mtimeMs !== after.mtimeMs) {
    throw new Error('视频来源文件在读取期间发生了变化，请重试。');
  }
  return { ...after, sha256 };
}

export function buildFfmpegArgs({ coverPath, audioPath, outputPath, resolution = DEFAULT_VIDEO_RESOLUTION }) {
  const p = videoProfileFor(resolution);
  return [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-nostdin', '-progress', 'pipe:1',
    '-loop', '1', '-framerate', String(p.fps), '-i', coverPath,
    '-i', audioPath,
    '-map', '0:v:0', '-map', '1:a:0',
    '-vf', `scale=${p.width}:${p.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${p.width}:${p.height},format=${p.pixelFormat}`,
    '-c:v', p.encoder,
    '-preset', p.preset,
    '-tune', p.tune,
    '-crf', String(p.crf),
    '-maxrate', `${Math.round(p.maxrateBps / 1000)}k`,
    '-bufsize', `${Math.round(p.bufsizeBps / 1000)}k`,
    '-profile:v', p.profile,
    '-level', p.level,
    '-pix_fmt', p.pixelFormat,
    '-r', String(p.fps),
    '-g', String(p.keyframeInterval),
    '-c:a', p.audioCodec,
    '-b:a', `${Math.round(p.audioBitrateBps / 1000)}k`,
    '-movflags', '+faststart',
    '-shortest',
    '-y', outputPath,
  ];
}

function appendTail(current, chunk, maxLength = 24000) {
  const next = current + chunk;
  return next.length > maxLength ? next.slice(-maxLength) : next;
}

export async function renderVideo({ audioPath, coverPath, outputPath, tempPath, durationSec = null, onProgress = null, tools: providedTools = null, resolution = DEFAULT_VIDEO_RESOLUTION }) {
  const tools = providedTools || detectMediaTools();
  if (!tools.ffmpeg.available) {
    const error = new Error('未检测到 FFmpeg。请先安装 FFmpeg，再重新检测或重启程序。');
    error.code = 'FFMPEG_NOT_FOUND';
    throw error;
  }
  if (!fs.existsSync(audioPath)) throw new Error('找不到音频文件。');
  if (!fs.existsSync(coverPath)) throw new Error('找不到 16:9 主封面。');
  await fs.promises.mkdir(path.dirname(tempPath), { recursive: true });
  await fs.promises.rm(tempPath, { force: true });

  const args = buildFfmpegArgs({ coverPath, audioPath, outputPath: tempPath, resolution });
  const child = spawn(tools.ffmpeg.command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdoutBuffer = '';
  let stderrTail = '';
  const progressFields = {};
  let lastProgressAt = 0;

  const emitProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 700) return;
    lastProgressAt = now;
    const outTimeSec = Number(progressFields.out_time_us ?? progressFields.out_time_ms) / 1e6 || 0;
    const total = Number(durationSec);
    const percent = Number.isFinite(total) && total > 0
      ? Math.max(0, Math.min(100, (outTimeSec / total) * 100))
      : null;
    const speed = progressFields.speed || null;
    const speedNumber = Number.parseFloat(speed || '');
    const remainingSec = Number.isFinite(total) && total > 0 ? Math.max(0, total - outTimeSec) : null;
    const etaSec = speedNumber > 0 && remainingSec != null ? remainingSec / speedNumber : null;
    onProgress({ percent, outTimeSec, speed, etaSec });
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      const index = line.indexOf('=');
      if (index < 0) continue;
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim();
      progressFields[key] = value;
      if (key === 'progress') emitProgress(value === 'end');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderrTail = appendTail(stderrTail, chunk); });

  const exit = await new Promise((resolve) => {
    child.on('error', (error) => resolve({ error }));
    child.on('close', (code, signal) => resolve({ code, signal }));
  });

  if (exit.error) {
    await fs.promises.rm(tempPath, { force: true }).catch(() => {});
    const error = new Error(`无法启动 FFmpeg：${exit.error.message}`);
    error.code = 'FFMPEG_START_FAILED';
    throw error;
  }
  if (exit.code !== 0) {
    const error = new Error(`FFmpeg 生成视频失败（退出码 ${exit.code ?? exit.signal}）。`);
    error.code = 'FFMPEG_FAILED';
    error.details = { exitCode: exit.code, signal: exit.signal, stderrTail };
    await fs.promises.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  const stat = fs.existsSync(tempPath) ? fs.statSync(tempPath) : null;
  if (!stat || stat.size <= 0) {
    const error = new Error('FFmpeg 没有生成有效的视频文件。');
    error.code = 'VIDEO_OUTPUT_EMPTY';
    error.details = { stderrTail };
    await fs.promises.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  await fs.promises.rm(outputPath, { force: true });
  await fs.promises.rename(tempPath, outputPath);
  if (onProgress) onProgress({ percent: 100, outTimeSec: Number(durationSec) || null, speed: progressFields.speed || null, etaSec: 0 });
  return { outputPath, sizeBytes: stat.size, ffmpegVersion: tools.ffmpeg.version };
}

function parseFrameRate(value) {
  const text = String(value || '');
  const [num, den] = text.split('/').map(Number);
  if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return num / den;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function probeVideo(filePath, fallback = {}, providedTools = null) {
  const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
  if (!stat) return null;
  const tools = providedTools || detectMediaTools();
  let parsed = null;
  if (tools.ffprobe.available) {
    const run = spawnSync(tools.ffprobe.command, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath,
    ], { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    if (!run.error && run.status === 0) {
      try { parsed = JSON.parse(run.stdout); } catch { parsed = null; }
    }
  }
  const streams = parsed?.streams || [];
  const video = streams.find((stream) => stream.codec_type === 'video') || {};
  const audio = streams.find((stream) => stream.codec_type === 'audio') || {};
  const format = parsed?.format || {};
  const durationSec = numberOrNull(format.duration) ?? numberOrNull(fallback.durationSec);
  const totalBitrateBps = numberOrNull(format.bit_rate)
    ?? (durationSec > 0 ? Math.round((stat.size * 8) / durationSec) : null);
  return {
    width: numberOrNull(video.width) ?? numberOrNull(fallback.width) ?? VIDEO_PROFILE.width,
    height: numberOrNull(video.height) ?? numberOrNull(fallback.height) ?? VIDEO_PROFILE.height,
    fps: parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate) ?? VIDEO_PROFILE.fps,
    videoCodec: video.codec_name || VIDEO_PROFILE.videoCodec,
    audioCodec: audio.codec_name || VIDEO_PROFILE.audioCodec,
    pixelFormat: video.pix_fmt || VIDEO_PROFILE.pixelFormat,
    durationSec,
    sizeBytes: stat.size,
    totalBitrateBps,
    videoBitrateBps: numberOrNull(video.bit_rate),
    audioBitrateBps: numberOrNull(audio.bit_rate),
    audioSampleRate: numberOrNull(audio.sample_rate),
    audioChannels: numberOrNull(audio.channels),
    probeSource: parsed ? 'ffprobe' : 'fallback',
  };
}
