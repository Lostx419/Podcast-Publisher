import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { ensureDataDirs, resolveInside, safeFileName } from './paths.mjs';
import {
  loadShow, saveShow, listEpisodes, createEpisode, readEpisode, saveEpisode,
  setEpisodeAudio, setEpisodeCover, setEpisodeSquareCover, readMediaInfo, writeMediaInfo,
  updatePlatformState, readState,
} from './store.mjs';
import { validateEpisode } from './validation.mjs';
import { mediaInfoPath } from './store.mjs';
import { probeAudio, readImageDimensions, sha256File, humanBytes, formatDuration } from './media.mjs';
import { buildSupportBundle, logEvent, readRecentEvents, cliVersion } from './logs.mjs';
import { BrowserManager } from './browser.mjs';
import { ADAPTERS, PLATFORM_META } from './adapters/index.mjs';
import { JobManager } from './jobs.mjs';
import { DEFAULT_VIDEO_RESOLUTION, VIDEO_PROFILES, VIDEO_PROFILE, buildVideoSourceRecord, detectMediaTools, getVideoState, normalizeVideoResolution, probeVideo, renderVideo, videoProfileFor } from './video.mjs';
import { escapeHtml } from './adapters/common.mjs';
import { installFfmpegPortable, isFfmpegAutoInstallSupported } from './ffmpeg-install.mjs';
import {
  YOUTUBE_OAUTH_CALLBACK_PATH, clearYoutubeToken, createPkcePair, createYoutubeAuthorizationUrl,
  exchangeYoutubeCode, getYoutubeAuthStatus,
} from './youtube-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
};

function json(res, status, body) {
  const data = Buffer.from(JSON.stringify(body, null, 2));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
}

function textResponse(res, status, body, contentType = 'text/plain; charset=utf-8') {
  const data = Buffer.from(String(body));
  res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
}

function oauthResponse(res, status, title, message) {
  const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:640px;margin:12vh auto;padding:0 24px;color:#1f2937;line-height:1.7}a{display:inline-block;margin-top:16px;color:#2563eb}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><a href="/">返回 Podcast Publisher</a></body></html>`;
  const data = Buffer.from(body);
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

function tokenMatches(actual, expected) {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected)); }
  catch { return false; }
}

async function readJsonBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) { const error = new Error('请求内容过大。'); error.statusCode = 413; throw error; }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')); }
  catch { const error = new Error('JSON 格式无效。'); error.statusCode = 400; throw error; }
}

function versionedUploadName(baseName, ext) {
  return `${baseName}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
}

async function renameUploadedFile(source, destination) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.promises.rename(source, destination);
      return;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || attempt >= 5) {
        if (['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
          const error = new Error(`保存上传文件失败（${err.code}），目标位置可能正被占用。请稍后重试。`);
          error.code = err.code;
          throw error;
        }
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 60));
    }
  }
}

async function saveRawUpload(req, destination, maxBytes) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const error = new Error(`文件超过上限 ${humanBytes(maxBytes)}。`);
    error.statusCode = 413;
    throw error;
  }
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  const temp = `${destination}.uploading-${crypto.randomBytes(4).toString('hex')}`;
  const stream = fs.createWriteStream(temp, { flags: 'wx' });
  const closed = once(stream, 'close');
  closed.catch(() => {});
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) {
        const error = new Error(`文件超过上限 ${humanBytes(maxBytes)}。`);
        error.statusCode = 413;
        throw error;
      }
      if (!stream.write(chunk)) await Promise.race([once(stream, 'drain'), closed]);
    }
    stream.end();
    await closed;
    await renameUploadedFile(temp, destination);
    return size;
  } catch (err) {
    try { stream.destroy(); } catch {}
    await closed.catch(() => {});
    try { await fs.promises.rm(temp, { force: true }); } catch {}
    throw err;
  }
}

function serveMediaFile(req, res, filePath, { allowRanges = true } = {}) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const contentType = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const commonHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': allowRanges ? 'bytes' : 'none',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  const range = allowRanges ? String(req.headers.range || '').trim() : '';
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    let start = match[1] === '' ? null : Number(match[1]);
    let end = match[2] === '' ? null : Number(match[2]);
    if (start === null && end === null) {
      res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    if (start === null) {
      start = Math.max(0, total - end);
      end = total - 1;
    } else if (end === null || end >= total) {
      end = total - 1;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= total) {
      res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    res.writeHead(206, {
      ...commonHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }
  res.writeHead(200, { ...commonHeaders, 'Content-Length': total });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  return stream.pipe(res);
}
function resolveEpisodeFile(episode, value) {
  if (!value) return null;
  return path.isAbsolute(value) ? value : path.resolve(episode.dir, value);
}

function publicEpisode(dataDir, id) {
  const episode = readEpisode(dataDir, id);
  if (!episode) return null;
  const audioPath = resolveEpisodeFile(episode, episode.meta.audio);
  const coverPath = resolveEpisodeFile(episode, episode.meta.cover);
  const squarePath = resolveEpisodeFile(episode, episode.meta.cover_square);
  return {
    id: episode.id,
    meta: episode.meta,
    description: episode.description,
    state: episode.state,
    media: episode.media,
    files: {
      audio: audioPath ? { path: audioPath, exists: fs.existsSync(audioPath), name: path.basename(audioPath) } : null,
      cover: coverPath ? { path: coverPath, exists: fs.existsSync(coverPath), name: path.basename(coverPath) } : null,
      square: squarePath ? { path: squarePath, exists: fs.existsSync(squarePath), name: path.basename(squarePath) } : null,
    },
    video: getVideoState(episode),
    lastJobs: [],
  };
}

function publicVideoTask(task) {
  if (!task) return null;
  return { ...task };
}

async function writeVideoMetadataAtomic(filePath, metadata) {
  const temp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fs.promises.writeFile(temp, JSON.stringify(metadata, null, 2) + '\n', 'utf8');
  try {
    await fs.promises.rename(temp, filePath);
  } catch {
    await fs.promises.rm(filePath, { force: true });
    await fs.promises.rename(temp, filePath);
  }
}

function sanitizeCoverDesign(body) {
  const templateId = String(body?.templateId || '');
  const expectedSlots = templateId === 'four-grid' ? 4 : templateId === 'single' ? 1 : 0;
  const invalid = (message) => {
    const error = new Error(message);
    error.statusCode = 400;
    return error;
  };
  if (!expectedSlots) throw invalid('封面模板 ID 无效。');
  if (!Array.isArray(body.slots) || body.slots.length !== expectedSlots) throw invalid('封面模板的槽位数量不正确。');
  if (Number(body.canvas?.width) !== 1920 || Number(body.canvas?.height) !== 1080) throw invalid('主封面画布必须是 1920×1080。');
  const slots = body.slots.map((slot, index) => {
    const sourceHash = String(slot?.sourceHash || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sourceHash)) throw invalid(`槽位 ${index + 1} 的图片哈希无效。`);
    const zoom = Number(slot?.zoom);
    const offsetX = Number(slot?.offsetX);
    const offsetY = Number(slot?.offsetY);
    if (!Number.isFinite(zoom) || zoom < 1 || zoom > 3) throw invalid(`槽位 ${index + 1} 的缩放参数无效。`);
    if (!Number.isFinite(offsetX) || offsetX < -5 || offsetX > 5 || !Number.isFinite(offsetY) || offsetY < -5 || offsetY > 5) throw invalid(`槽位 ${index + 1} 的位置参数无效。`);
    return {
      slotId: `slot-${index + 1}`,
      name: String(slot?.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 255),
      sourceHash,
      zoom: Number(zoom.toFixed(4)),
      offsetX: Number(offsetX.toFixed(5)),
      offsetY: Number(offsetY.toFixed(5)),
    };
  });
  return {
    version: 1,
    templateId,
    canvas: { width: 1920, height: 1080 },
    slots,
    updatedAt: new Date().toISOString(),
  };
}

function parseCropQuery(url) {
  const number = (name) => Number(url.searchParams.get(name));
  return {
    cx: number('cx'),
    cy: number('cy'),
    side: number('side'),
    imageWidth: number('imageWidth'),
    imageHeight: number('imageHeight'),
  };
}

export function createPublisherApp(options = {}) {
  const dataDir = ensureDataDirs(options.dataDir || path.resolve(process.cwd(), '.data'));
  const host = options.host || '127.0.0.1';
  const headless = Boolean(options.headlessBrowser);
  const token = crypto.randomBytes(24).toString('base64url');
  const browser = new BrowserManager(dataDir, { headless });
  const jobs = new JobManager({ dataDir, browser, headless });
  const youtubeFetch = options.youtubeFetch || fetch;
  const youtubeOAuthStates = new Map();
  const videoTasks = new Map();
  let mediaTools = null;
  let actualPort = options.port ?? 4173;
  const ffmpegInstallInitial = {
    status: 'idle', percent: null, receivedBytes: 0, totalBytes: null,
    sourceUrl: null, version: null, error: null, code: null,
    startedAt: null, finishedAt: null,
  };
  let ffmpegInstall = { ...ffmpegInstallInitial };
  let ffmpegInstallPromise = null;

  function getMediaTools(refresh = false) {
    if (refresh || !mediaTools) mediaTools = detectMediaTools({ dataDir });
    return mediaTools;
  }

  function refreshMediaTools() {
    mediaTools = detectMediaTools({ dataDir });
    if (mediaTools.ffmpeg.available && ffmpegInstall.status !== 'completed') {
      ffmpegInstall = { ...ffmpegInstall, status: 'completed', percent: 100, error: null, code: null, finishedAt: ffmpegInstall.finishedAt || new Date().toISOString() };
    }
    return mediaTools;
  }

  function publicFfmpegInstall() {
    return { ...ffmpegInstall, supported: isFfmpegAutoInstallSupported() };
  }

  function ffmpegInstallActive() {
    return ['downloading', 'extracting', 'verifying'].includes(ffmpegInstall.status);
  }

  function startFfmpegInstall(reason = 'manual') {
    if (ffmpegInstallPromise) return publicFfmpegInstall();
    ffmpegInstall = { ...ffmpegInstallInitial, status: 'downloading', percent: 0, startedAt: new Date().toISOString() };
    logEvent(dataDir, { level: 'info', scope: 'ffmpeg', message: 'FFmpeg auto install started', reason });
    ffmpegInstallPromise = installFfmpegPortable({
      dataDir,
      onProgress: (progress) => {
        if (!ffmpegInstallActive()) return;
        const nextStatus = ['downloading', 'extracting', 'verifying'].includes(progress.phase) ? progress.phase : ffmpegInstall.status;
        ffmpegInstall = {
          ...ffmpegInstall,
          status: nextStatus,
          percent: progress.percent == null ? ffmpegInstall.percent : Math.round(Number(progress.percent) * 10) / 10,
          receivedBytes: progress.receivedBytes ?? ffmpegInstall.receivedBytes,
          totalBytes: progress.totalBytes ?? ffmpegInstall.totalBytes,
          sourceUrl: progress.sourceUrl || ffmpegInstall.sourceUrl,
        };
      },
    }).then((info) => {
      ffmpegInstall = {
        ...ffmpegInstall,
        status: 'completed',
        percent: 100,
        sourceUrl: info.sourceUrl || ffmpegInstall.sourceUrl,
        version: info.version || null,
        error: null,
        code: null,
        finishedAt: new Date().toISOString(),
      };
      mediaTools = null;
      logEvent(dataDir, { level: 'info', scope: 'ffmpeg', message: 'FFmpeg auto install completed', version: info.version || null, sourceUrl: info.sourceUrl || null });
      return publicFfmpegInstall();
    }).catch((err) => {
      ffmpegInstall = {
        ...ffmpegInstall,
        status: 'failed',
        error: err.message || '自动安装 FFmpeg 失败。',
        code: err.code || 'FFMPEG_INSTALL_FAILED',
        finishedAt: new Date().toISOString(),
      };
      logEvent(dataDir, { level: 'error', scope: 'ffmpeg', message: err.message || 'FFmpeg auto install failed', code: ffmpegInstall.code, details: err.details || null });
      return publicFfmpegInstall();
    }).finally(() => {
      ffmpegInstallPromise = null;
    });
    return publicFfmpegInstall();
  }

  function maybeAutoInstallFfmpeg() {
    if (options.autoInstallFfmpeg !== true) return;
    if (process.env.PODCAST_PUBLISHER_NO_AUTO_INSTALL === '1') return;
    const tools = getMediaTools(true);
    if (tools.ffmpeg.available) {
      ffmpegInstall = { ...ffmpegInstall, status: 'completed' };
      return;
    }
    if (!isFfmpegAutoInstallSupported()) {
      ffmpegInstall = { ...ffmpegInstall, status: 'unsupported' };
      return;
    }
    console.log('未检测到 FFmpeg，正在后台自动安装视频组件（约 50MB 起）…');
    startFfmpegInstall('startup');
  }

  function updateVideoTask(episodeId, patch) {
    const current = videoTasks.get(episodeId);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    videoTasks.set(episodeId, next);
    return next;
  }

  function startVideoGenerationTask({ episode, audioPath, coverPath, tools, resolution = DEFAULT_VIDEO_RESOLUTION }) {
    const episodeId = episode.id;
    const videoProfile = videoProfileFor(resolution);
    const startedAt = new Date().toISOString();
    const task = {
      id: `video-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      episodeId,
      resolution: videoProfile.resolution,
      status: 'running',
      phase: 'checking-sources',
      percent: 0,
      outTimeSec: null,
      speed: null,
      etaSec: null,
      startedAt,
      updatedAt: startedAt,
      finishedAt: null,
      error: null,
      code: null,
    };
    videoTasks.set(episodeId, task);
    const tempPath = path.join(episode.dir, `video-rendering-${crypto.randomBytes(4).toString('hex')}.mp4`);

    void (async () => {
      try {
        const [sourceAudio, sourceCover] = await Promise.all([
          buildVideoSourceRecord(audioPath),
          buildVideoSourceRecord(coverPath),
        ]);
        updateVideoTask(episodeId, { phase: 'rendering' });
        const sourceDuration = Number(episode.media?.audio?.durationSec);
        const durationSec = Number.isFinite(sourceDuration) && sourceDuration > 0 ? sourceDuration : null;
        const result = await renderVideo({
          audioPath,
          coverPath,
          outputPath: path.join(episode.dir, 'video.mp4'),
          tempPath,
          durationSec,
          tools,
          resolution: videoProfile.resolution,
          onProgress: (progress) => {
            if (videoTasks.get(episodeId)?.status !== 'running') return;
            updateVideoTask(episodeId, {
              phase: 'rendering',
              percent: progress.percent == null ? null : Number(Math.max(0, Math.min(100, progress.percent)).toFixed(1)),
              outTimeSec: progress.outTimeSec,
              speed: progress.speed,
              etaSec: progress.etaSec,
            });
          },
        });
        updateVideoTask(episodeId, { phase: 'probing', percent: 100, etaSec: 0 });
        const actual = probeVideo(result.outputPath, { durationSec, width: videoProfile.width, height: videoProfile.height }, tools);
        const metadata = {
          version: 1,
          generatedAt: new Date().toISOString(),
          file: 'video.mp4',
          sourceAudio,
          sourceCover,
          profile: videoProfile,
          actual,
          ffmpegVersion: result.ffmpegVersion,
        };
        await writeVideoMetadataAtomic(path.join(episode.dir, 'video.json'), metadata);
        const finishedAt = new Date().toISOString();
        updateVideoTask(episodeId, {
          status: 'completed',
          phase: 'done',
          percent: 100,
          etaSec: 0,
          finishedAt,
        });
        logEvent(dataDir, {
          level: 'info',
          scope: 'video',
          message: 'Episode video generated',
          episodeId,
          sizeBytes: result.sizeBytes,
          durationSec: actual?.durationSec ?? durationSec,
          width: actual?.width ?? videoProfile.width,
          height: actual?.height ?? videoProfile.height,
        });
      } catch (err) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        const details = err.details ? { ...err.details } : null;
        if (details?.stderrTail) details.stderrTail = String(details.stderrTail).slice(-4000);
        const finishedAt = new Date().toISOString();
        updateVideoTask(episodeId, {
          status: 'failed',
          phase: 'failed',
          finishedAt,
          error: err.message || '视频生成失败。',
          code: err.code || 'VIDEO_GENERATION_FAILED',
          details,
        });
        logEvent(dataDir, {
          level: 'error',
          scope: 'video',
          message: err.message || 'Video generation failed',
          episodeId,
          code: err.code || 'VIDEO_GENERATION_FAILED',
          details,
        });
      }
    })();

    return task;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const remote = req.socket.remoteAddress || '';
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return json(res, 403, { error: '仅允许本机访问。' });
      const hostHeader = String(req.headers.host || '');
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(hostHeader)) return json(res, 403, { error: '无效的 Host。' });
      const url = new URL(req.url, `http://${hostHeader || `127.0.0.1:${actualPort}`}`);
      const pathname = decodeURIComponent(url.pathname);

      if (req.method === 'GET' && pathname === '/') {
        const file = path.join(PUBLIC_DIR, 'index.html');
        let html = fs.readFileSync(file, 'utf8').replace('__PUBLISHER_TOKEN__', token);
        res.writeHead(200, {
          'Content-Type': MIME['.html'],
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        return res.end(html);
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && ['/app.js', '/styles.css', '/cover-templates.js', '/cover-editor.js'].includes(pathname)) {
        const file = path.join(PUBLIC_DIR, pathname.slice(1));
        if (!fs.existsSync(file)) return textResponse(res, 404, 'Not found');
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : data);
      }

      if (!pathname.startsWith('/api/')) return textResponse(res, 404, 'Not found');

      if (req.method === 'GET' && pathname === YOUTUBE_OAUTH_CALLBACK_PATH) {
        const state = url.searchParams.get('state') || '';
        const oauth = state ? youtubeOAuthStates.get(state) : null;
        if (state) youtubeOAuthStates.delete(state);
        if (!oauth || oauth.expiresAt <= Date.now()) {
          return oauthResponse(res, 400, '授权会话无效', '请返回 Podcast Publisher，重新点击“授权 YouTube”。');
        }
        const oauthError = url.searchParams.get('error');
        if (oauthError) {
          const detail = url.searchParams.get('error_description') || oauthError;
          logEvent(dataDir, { level: 'error', scope: 'youtube', message: 'YouTube OAuth denied', code: oauthError });
          return oauthResponse(res, 400, 'YouTube 授权未完成', detail);
        }
        const code = url.searchParams.get('code') || '';
        if (!code) return oauthResponse(res, 400, 'YouTube 授权失败', 'Google 没有返回授权码，请重新发起授权。');
        try {
          await exchangeYoutubeCode({
            dataDir, show: loadShow(dataDir), code, redirectUri: oauth.redirectUri, codeVerifier: oauth.verifier, fetchImpl: youtubeFetch,
          });
          logEvent(dataDir, { level: 'info', scope: 'youtube', message: 'YouTube OAuth connected' });
          return oauthResponse(res, 200, 'YouTube 授权完成', '授权已保存到本机凭据目录，可以关闭此标签页并返回 Podcast Publisher。');
        } catch (err) {
          logEvent(dataDir, { level: 'error', scope: 'youtube', message: err.message || 'YouTube OAuth failed', code: err.code || null });
          return oauthResponse(res, 400, 'YouTube 授权失败', err.message || '换取授权 Token 失败，请重新授权。');
        }
      }

      const isReadonlyMedia = (req.method === 'GET' || req.method === 'HEAD')
        && /^\/api\/episodes\/[^/]+\/media$/.test(pathname);
      const suppliedToken = String(req.headers['x-publisher-token'] || (isReadonlyMedia ? url.searchParams.get('token') || '' : ''));
      if (!tokenMatches(suppliedToken, token)) return json(res, 403, { error: '无效的本地访问令牌。' });

      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const show = loadShow(dataDir);
        const browserStatus = await browser.status();
        const tools = url.searchParams.get('refresh') === '1' ? refreshMediaTools() : getMediaTools();
        const youtubeAuth = await getYoutubeAuthStatus({ dataDir, show, fetchImpl: youtubeFetch, refresh: false });
        return json(res, 200, {
          version: cliVersion(),
          dataDir,
          platform: {
            os: process.platform,
            arch: process.arch,
            node: process.version,
            hasFfprobe: tools.ffprobe.available,
            hasFfmpeg: tools.ffmpeg.available,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          mediaTools: tools,
          ffmpegInstall: publicFfmpegInstall(),
          show,
          episodes: listEpisodes(dataDir),
          platforms: PLATFORM_META,
          youtubeAuth,
          browser: browserStatus,
          jobs: jobs.list().slice(0, 10),
          recentEvents: readRecentEvents(dataDir, { limit: 100 }),
        });
      }

      if (req.method === 'POST' && pathname === '/api/tools/ffmpeg/install') {
        const tools = getMediaTools();
        if (tools.ffmpeg.available) {
          ffmpegInstall = { ...ffmpegInstall, status: 'completed', percent: 100, error: null, code: null, finishedAt: ffmpegInstall.finishedAt || new Date().toISOString() };
          return json(res, 200, { install: publicFfmpegInstall(), mediaTools: tools });
        }
        if (!isFfmpegAutoInstallSupported()) {
          return json(res, 400, {
            error: '当前系统不支持自动安装 FFmpeg，请手动安装后点击“重新检测”。',
            code: 'FFMPEG_AUTO_INSTALL_UNSUPPORTED',
            install: publicFfmpegInstall(),
            mediaTools: tools,
          });
        }
        if (!ffmpegInstallPromise) startFfmpegInstall('manual');
        return json(res, 202, { install: publicFfmpegInstall(), mediaTools: tools });
      }

      if (pathname === '/api/show' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const show = saveShow(dataDir, body);
        logEvent(dataDir, { level: 'info', scope: 'settings', message: 'Show settings updated' });
        return json(res, 200, { show });
      }

      if (pathname === '/api/youtube/oauth/start' && req.method === 'POST') {
        const now = Date.now();
        for (const [key, item] of youtubeOAuthStates) {
          if (item.expiresAt <= now) youtubeOAuthStates.delete(key);
        }
        const show = loadShow(dataDir);
        const state = crypto.randomBytes(24).toString('base64url');
        const pkce = createPkcePair();
        const redirectUri = `${url.origin}${YOUTUBE_OAUTH_CALLBACK_PATH}`;
        const authorizationUrl = createYoutubeAuthorizationUrl({ show, redirectUri, state, codeChallenge: pkce.challenge });
        const expiresAt = now + 10 * 60 * 1000;
        youtubeOAuthStates.set(state, { verifier: pkce.verifier, redirectUri, expiresAt });
        logEvent(dataDir, { level: 'info', scope: 'youtube', message: 'YouTube OAuth started' });
        return json(res, 200, { url: authorizationUrl, redirectUri, expiresAt: new Date(expiresAt).toISOString() });
      }

      if (pathname === '/api/youtube/oauth/status' && req.method === 'GET') {
        const auth = await getYoutubeAuthStatus({
          dataDir, show: loadShow(dataDir), fetchImpl: youtubeFetch, refresh: url.searchParams.get('refresh') === '1',
        });
        return json(res, 200, { auth });
      }

      if (pathname === '/api/youtube/oauth/disconnect' && req.method === 'POST') {
        clearYoutubeToken(dataDir);
        logEvent(dataDir, { level: 'info', scope: 'youtube', message: 'YouTube OAuth disconnected' });
        const auth = await getYoutubeAuthStatus({ dataDir, show: loadShow(dataDir), fetchImpl: youtubeFetch, refresh: false });
        return json(res, 200, { auth });
      }

      if (pathname === '/api/browser/start' && req.method === 'POST') {
        const status = await browser.ensureRunning();
        logEvent(dataDir, { level: 'info', scope: 'browser', message: 'Dedicated browser started', browser: status.browser, port: status.port });
        return json(res, 200, { browser: status });
      }

      if (pathname === '/api/browser/open' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const platform = String(body.platform || '');
        const adapter = ADAPTERS[platform];
        if (!adapter) return json(res, 400, { error: '未知平台。' });
        if (adapter.authType === 'oauth') {
          return json(res, 400, { error: 'YouTube 使用 OAuth 授权，请在设置页点击“授权 YouTube”。', code: 'OAUTH_PLATFORM' });
        }
        const targetUrl = platform === 'xiaoyuzhou' && body.useShowUrl
          ? String(loadShow(dataDir).platforms?.xiaoyuzhou?.show_url || adapter.loginUrl)
          : adapter.loginUrl;
        const page = await browser.openPage(targetUrl, new RegExp(new URL(targetUrl).hostname.replace(/\./g, '\\.'), 'i'));
        return json(res, 200, { ok: true, platform, url: targetUrl, pageId: page.id });
      }

      if (pathname === '/api/browser/check' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const requested = body.platform ? [body.platform] : Object.keys(ADAPTERS);
        const results = {};
        const show = loadShow(dataDir);
        for (const platform of requested) {
          const adapter = ADAPTERS[platform];
          if (!adapter) continue;
          try {
            const result = await adapter.checkLogin({ browser, dataDir, show });
            results[platform] = { ok: true, loggedIn: Boolean(result.loggedIn), message: result.message, url: result.url };
          } catch (err) {
            results[platform] = { ok: false, loggedIn: false, message: err.message, code: err.code || 'CHECK_FAILED' };
          }
        }
        return json(res, 200, { results, browser: await browser.status() });
      }

      if (pathname === '/api/support-bundle' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const bundle = buildSupportBundle(dataDir, {
          episodeId: body.episodeId ? String(body.episodeId) : null,
          jobId: body.jobId ? String(body.jobId) : null,
          includeScreenshots: Boolean(body.includeScreenshots),
          browser: await browser.status(),
          mediaTools: getMediaTools(),
          ffmpegInstall: publicFfmpegInstall(),
        });
        return json(res, 200, { ...bundle, downloadPath: `/api/support-download?file=${encodeURIComponent(bundle.filename)}` });
      }

      if (pathname === '/api/support-download' && req.method === 'GET') {
        const name = safeFileName(url.searchParams.get('file') || '');
        const file = resolveInside(dataDir, 'support', name);
        if (!file.startsWith(path.join(dataDir, 'support') + path.sep) || !fs.existsSync(file)) return json(res, 404, { error: '找不到日志包。' });
        const data = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}"`,
          'Content-Length': data.length,
        });
        return res.end(data);
      }

      if (pathname === '/api/episodes' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const episode = createEpisode(dataDir, body.id || undefined);
        logEvent(dataDir, { level: 'info', scope: 'episode', message: 'Episode created', episodeId: episode.id });
        return json(res, 201, { episode: publicEpisode(dataDir, episode.id) });
      }

      if (pathname === '/api/jobs' && req.method === 'GET') {
        return json(res, 200, { jobs: jobs.list(url.searchParams.get('episodeId')) });
      }

      if (pathname === '/api/jobs' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const job = await jobs.start({
          episodeId: String(body.episodeId || ''),
          action: body.action,
          platforms: body.platforms,
          confirmation: body.confirmation,
        });
        return json(res, 202, { job });
      }

      const episodeMatch = pathname.match(/^\/api\/episodes\/([^/]+)(?:\/([^/]+))?$/);
      if (episodeMatch) {
        const id = episodeMatch[1];
        const action = episodeMatch[2] || '';
        let episode = readEpisode(dataDir, id);
        if (!episode) return json(res, 404, { error: `找不到第 ${id} 期节目。` });

        if ((req.method === 'GET' || req.method === 'HEAD') && action === 'media') {
          const kind = String(url.searchParams.get('kind') || '');
          const field = kind === 'cover'
            ? episode.meta.cover
            : kind === 'square'
              ? episode.meta.cover_square
              : kind === 'audio'
                ? episode.meta.audio
                : kind === 'video'
                  ? 'video.mp4'
                  : null;
          if (!field) return json(res, 404, { error: '找不到对应的媒体文件。' });
          const filePath = resolveEpisodeFile(episode, field);
          if (!filePath || !fs.existsSync(filePath)) return json(res, 404, { error: '媒体文件不存在。' });
          return serveMediaFile(req, res, filePath, { allowRanges: true });
        }

        if (req.method === 'GET' && action === 'video') {
          const tools = url.searchParams.get('refresh') === '1' ? refreshMediaTools() : getMediaTools();
          return json(res, 200, {
            video: getVideoState(episode),
            task: publicVideoTask(videoTasks.get(id)),
            mediaTools: tools,
            ffmpegInstall: publicFfmpegInstall(),
            profile: VIDEO_PROFILE,
            profiles: VIDEO_PROFILES,
            defaultResolution: DEFAULT_VIDEO_RESOLUTION,
          });
        }

        if (req.method === 'POST' && action === 'video-generate') {
          const active = videoTasks.get(id);
          if (active && ['queued', 'running'].includes(active.status)) {
            return json(res, 409, {
              error: '这一期的视频正在生成，请等待当前任务完成。',
              code: 'VIDEO_IN_PROGRESS',
              task: publicVideoTask(active),
            });
          }
          const body = await readJsonBody(req, 16 * 1024);
          const resolution = normalizeVideoResolution(body?.resolution);
          if (!resolution) {
            return json(res, 400, {
              error: '视频分辨率仅支持 720p 或 1080p。',
              code: 'VIDEO_RESOLUTION_INVALID',
              profiles: VIDEO_PROFILES,
              defaultResolution: DEFAULT_VIDEO_RESOLUTION,
            });
          }
          const tools = refreshMediaTools();
          if (!tools.ffmpeg.available) {
            const installing = ffmpegInstallActive();
            return json(res, installing ? 409 : 503, {
              error: installing
                ? '视频组件（FFmpeg）正在自动安装，请稍候再试。'
                : '未检测到 FFmpeg。请先安装 FFmpeg，再点击“重新检测”。',
              code: installing ? 'FFMPEG_INSTALLING' : 'FFMPEG_NOT_FOUND',
              mediaTools: tools,
              install: publicFfmpegInstall(),
            });
          }
          const audioPath = resolveEpisodeFile(episode, episode.meta.audio);
          if (!audioPath || !fs.existsSync(audioPath)) {
            return json(res, 400, { error: '请先上传音频，再生成视频版。', code: 'AUDIO_REQUIRED' });
          }
          const coverPath = resolveEpisodeFile(episode, episode.meta.cover);
          if (!coverPath || !fs.existsSync(coverPath)) {
            return json(res, 400, { error: '请先生成 1920×1080 主封面，再生成视频版。', code: 'COVER_REQUIRED' });
          }
          let coverDims = null;
          try { coverDims = readImageDimensions(coverPath); } catch {}
          if (coverDims?.width !== 1920 || coverDims?.height !== 1080) {
            return json(res, 400, { error: '视频版必须使用 1920×1080 主封面。', code: 'COVER_SIZE_INVALID' });
          }
          const task = startVideoGenerationTask({ episode, audioPath, coverPath, tools, resolution });
          logEvent(dataDir, { level: 'info', scope: 'video', message: 'Episode video generation started', episodeId: id });
          return json(res, 202, {
            video: getVideoState(episode),
            task: publicVideoTask(task),
            mediaTools: tools,
            profile: videoProfileFor(resolution),
            profiles: VIDEO_PROFILES,
            defaultResolution: DEFAULT_VIDEO_RESOLUTION,
          });
        }

        if (req.method === 'GET' && !action) {
          const result = publicEpisode(dataDir, id);
          result.lastJobs = jobs.list(id).slice(0, 8);
          result.videoTask = publicVideoTask(videoTasks.get(id));
          result.mediaTools = getMediaTools();
          result.ffmpegInstall = publicFfmpegInstall();
          return json(res, 200, { episode: result });
        }

        if (req.method === 'PUT' && !action) {
          const body = await readJsonBody(req);
          episode = saveEpisode(dataDir, id, body);
          logEvent(dataDir, { level: 'info', scope: 'episode', message: 'Episode metadata saved', episodeId: id });
          return json(res, 200, { episode: publicEpisode(dataDir, id) });
        }

        if (req.method === 'POST' && action === 'validate') {
          const validation = validateEpisode(dataDir, id);
          const state = readState(dataDir, id);
          state.audio_sha256 = validation.media?.audio?.sha256 || state.audio_sha256 || '';
          state.cover_sha256 = validation.coverSha256 || state.cover_sha256 || '';
          state.validation = { ok: validation.ok, counts: validation.counts, checked_at: new Date().toISOString() };
          fs.writeFileSync(resolveInside(dataDir, 'state', `${id}.json`), JSON.stringify(state, null, 2) + '\n', 'utf8');
          return json(res, 200, { validation, episode: publicEpisode(dataDir, id) });
        }

        if (req.method === 'POST' && action === 'audio') {
          const show = loadShow(dataDir);
          const original = safeFileName(url.searchParams.get('name') || 'audio.bin', 'audio.bin');
          const ext = path.extname(original).toLowerCase();
          const allowed = show.validation?.allowed_audio_extensions || ['.mp3', '.m4a', '.wav'];
          if (!allowed.includes(ext)) return json(res, 400, { error: `不支持的音频格式 ${ext || '(无扩展名)'}` });
          const fileName = versionedUploadName('audio', ext);
          const destination = resolveInside(episode.dir, fileName);
          const maxBytes = 1200 * 1024 * 1024;
          const size = await saveRawUpload(req, destination, maxBytes);
          if (size <= 0) return json(res, 400, { error: '音频文件为空。' });
          const reportedDuration = Number(url.searchParams.get('duration'));
          const info = probeAudio(destination, Number.isFinite(reportedDuration) && reportedDuration > 0 ? reportedDuration : null, { dataDir });
          episode = setEpisodeAudio(dataDir, id, fileName, {
            name: original,
            sizeBytes: size,
            durationSec: info.durationSec ?? null,
            bitrateBps: info.bitrateBps ?? null,
            codec: info.codec ?? null,
            sampleRate: info.sampleRate ?? null,
            channels: info.channels ?? null,
            source: info.source || 'unknown',
            reported_duration_sec: Number.isFinite(reportedDuration) && reportedDuration > 0 ? reportedDuration : null,
          });
          logEvent(dataDir, { level: 'info', scope: 'episode', message: 'Audio uploaded', episodeId: id, fileName, sizeBytes: size, durationSec: info.durationSec });
          return json(res, 200, { episode: publicEpisode(dataDir, id), media: episode.media.audio });
        }

        if (req.method === 'POST' && action === 'cover') {
          const show = loadShow(dataDir);
          const original = safeFileName(url.searchParams.get('name') || 'cover.jpg', 'cover.jpg');
          const ext = path.extname(original).toLowerCase();
          const allowed = show.validation?.allowed_cover_extensions || ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
          if (!allowed.includes(ext)) return json(res, 400, { error: `不支持的封面格式 ${ext || '(无扩展名)'}` });
          const fileName = versionedUploadName('cover-master', ext);
          const destination = resolveInside(episode.dir, fileName);
          const size = await saveRawUpload(req, destination, Math.max(30 * 1024 * 1024, Number(show.platforms?.netease?.limits?.cover_max_bytes) || 0));
          const dims = readImageDimensions(destination);
          if (!dims?.width || !dims?.height) return json(res, 400, { error: '无法读取图片尺寸，请使用 JPG、PNG、WebP 或 BMP。' });
          const hash = sha256File(destination);
          episode = setEpisodeCover(dataDir, id, fileName, { name: original, sizeBytes: size, width: dims.width, height: dims.height, format: dims.format, sha256: hash });
          let crop = null;
          if (dims.width === dims.height) {
            const squareName = versionedUploadName('cover-square', '.jpg');
            const squarePath = resolveInside(episode.dir, squareName);
            if (ext === '.jpg' || ext === '.jpeg') await fs.promises.copyFile(destination, squarePath);
            else return json(res, 200, { episode: publicEpisode(dataDir, id), cover: { width: dims.width, height: dims.height, square: true, needsCrop: false, needsSquareUpload: true } });
            crop = { sourceSha256: hash, autoSquare: true, width: dims.width, height: dims.height, confirmedAt: new Date().toISOString() };
            episode = setEpisodeSquareCover(dataDir, id, squareName, crop);
          }
          logEvent(dataDir, { level: 'info', scope: 'episode', message: 'Cover uploaded', episodeId: id, width: dims.width, height: dims.height, sizeBytes: size });
          return json(res, 200, { episode: publicEpisode(dataDir, id), cover: { width: dims.width, height: dims.height, square: dims.width === dims.height, needsCrop: dims.width !== dims.height, sha256: hash } });
        }

        if (req.method === 'PUT' && action === 'cover-design') {
          const design = sanitizeCoverDesign(await readJsonBody(req, 64 * 1024));
          const coverPath = resolveEpisodeFile(episode, episode.meta.cover);
          if (!coverPath || !fs.existsSync(coverPath)) return json(res, 400, { error: '请先生成主封面，再保存模板信息。' });
          const dims = readImageDimensions(coverPath);
          if (dims?.width !== 1920 || dims?.height !== 1080) return json(res, 400, { error: '主封面必须是 1920×1080。' });
          design.masterSha256 = sha256File(coverPath);
          writeMediaInfo(dataDir, id, { cover_design: design });
          logEvent(dataDir, { level: 'info', scope: 'episode', message: 'Cover design saved', episodeId: id, templateId: design.templateId });
          return json(res, 200, { episode: publicEpisode(dataDir, id), coverDesign: design });
        }

        if (req.method === 'POST' && action === 'cover-square') {
          const crop = parseCropQuery(url);
          if (!['cx', 'cy', 'side', 'imageWidth', 'imageHeight'].every((key) => Number.isFinite(crop[key])) || crop.cx < 0 || crop.cx > 1 || crop.cy < 0 || crop.cy > 1 || crop.side <= 0 || crop.side > 1.001) {
            return json(res, 400, { error: '裁切参数无效。' });
          }
          const sourcePath = resolveEpisodeFile(episode, episode.meta.cover);
          if (!sourcePath || !fs.existsSync(sourcePath)) return json(res, 400, { error: '请先生成主封面。' });
          const fileName = versionedUploadName('cover-square', '.jpg');
          const destination = resolveInside(episode.dir, fileName);
          const size = await saveRawUpload(req, destination, 20 * 1024 * 1024);
          const dims = readImageDimensions(destination);
          if (!dims?.width || dims.width !== dims.height) return json(res, 400, { error: '生成的文件不是正方形图片。' });
          const sourceHash = sha256File(sourcePath);
          const cropMeta = { sourceSha256: sourceHash, ...crop, width: dims.width, height: dims.height, sizeBytes: size, confirmedAt: new Date().toISOString() };
          episode = setEpisodeSquareCover(dataDir, id, fileName, cropMeta);
          logEvent(dataDir, { level: 'info', scope: 'episode', message: 'Square cover confirmed', episodeId: id, width: dims.width, height: dims.height });
          return json(res, 200, { episode: publicEpisode(dataDir, id), crop: cropMeta });
        }
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
      if (jobMatch && req.method === 'GET') {
        const job = jobs.get(jobMatch[1]);
        if (!job) return json(res, 404, { error: '找不到任务。' });
        return json(res, 200, { job });
      }

      return json(res, 404, { error: 'API 路由不存在。' });
    } catch (err) {
      const status = err.statusCode || (err.code === 'VALIDATION_FAILED' ? 409 : /^YOUTUBE_(CLIENT_ID_REQUIRED|OAUTH_INVALID|AUTH_REQUIRED|AUTH_FAILED|AUTH_REFRESH_FAILED)$/.test(err.code || '') ? 400 : 500);
      logEvent(dataDir, { level: 'error', scope: 'server', message: err.message || String(err), code: err.code || null });
      return json(res, status, {
        error: err.message || '服务器内部错误。',
        code: err.code || null,
        details: err.details || null,
        validation: err.validation || null,
      });
    }
  });

  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  maybeAutoInstallFfmpeg();
  return {
    server,
    token,
    dataDir,
    browser,
    jobs,
    listen(port = options.port ?? 4173, listenHost = host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, listenHost, () => {
          actualPort = server.address().port;
          resolve({ port: actualPort, host: listenHost, url: `http://${listenHost === '127.0.0.1' ? '127.0.0.1' : listenHost}:${actualPort}` });
        });
      });
    },
    close() { return new Promise((resolve) => server.close(() => resolve())); },
  };
}
