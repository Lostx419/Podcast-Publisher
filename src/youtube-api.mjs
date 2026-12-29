import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveInside } from './paths.mjs';

export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube';
export const YOUTUBE_OAUTH_CALLBACK_PATH = '/api/youtube/oauth/callback';

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://www.googleapis.com/youtube/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3';

export class YoutubeApiError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'YoutubeApiError';
    this.code = code;
    this.details = details;
  }
}

export function youtubeConfig(show) {
  const cfg = show?.platforms?.youtube || {};
  const privacy = String(cfg.privacy_status || 'private').trim();
  return {
    clientId: String(cfg.client_id || '').trim(),
    clientSecret: String(cfg.client_secret || '').trim(),
    playlistId: String(cfg.playlist_id || '').trim(),
    playlistName: String(cfg.playlist_name || '').trim(),
    privacyStatus: ['public', 'private', 'unlisted'].includes(privacy) ? privacy : 'private',
    madeForKids: Boolean(cfg.made_for_kids),
    categoryId: String(cfg.category_id || '22').trim() || '22',
  };
}

export function youtubeTokenFile(dataDir) {
  return resolveInside(dataDir, 'credentials', 'youtube-token.json');
}

export function readYoutubeToken(dataDir) {
  const file = youtubeTokenFile(dataDir);
  if (!fs.existsSync(file)) return null;
  try {
    const token = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!token || typeof token !== 'object') return null;
    return token;
  } catch {
    return null;
  }
}

function restrictFile(file, mode) {
  try { fs.chmodSync(file, mode); } catch {}
}

export function writeYoutubeToken(dataDir, token) {
  const dir = path.dirname(youtubeTokenFile(dataDir));
  fs.mkdirSync(dir, { recursive: true });
  try { fs.chmodSync(dir, 0o700); } catch {}
  const file = youtubeTokenFile(dataDir);
  const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(temp, JSON.stringify(token, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  restrictFile(temp, 0o600);
  try {
    fs.renameSync(temp, file);
  } catch {
    fs.rmSync(file, { force: true });
    fs.renameSync(temp, file);
  }
  restrictFile(file, 0o600);
  return file;
}

export function clearYoutubeToken(dataDir) {
  const file = youtubeTokenFile(dataDir);
  try { fs.rmSync(file, { force: true }); } catch {}
}

function scopesOf(token) {
  return new Set(String(token?.scope || '').split(/\s+/).filter(Boolean));
}

function hasUploadScope(token) {
  const scopes = scopesOf(token);
  return scopes.has('https://www.googleapis.com/auth/youtube.upload')
    || scopes.has('https://www.googleapis.com/auth/youtube');
}

function hasPlaylistScope(token) {
  const scopes = scopesOf(token);
  return scopes.has('https://www.googleapis.com/auth/youtube')
    || scopes.has('https://www.googleapis.com/auth/youtube.force-ssl');
}

function tokenNeedsRefresh(token) {
  if (!token?.access_token) return true;
  const expiresAt = Date.parse(token.expires_at || '');
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now() + 60_000;
}

export function createPkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function createYoutubeAuthorizationUrl({ show, redirectUri, state, codeChallenge }) {
  const cfg = youtubeConfig(show);
  if (!cfg.clientId) throw new YoutubeApiError('YOUTUBE_CLIENT_ID_REQUIRED', '请先在设置中填写 YouTube OAuth client_id。');
  if (!redirectUri || !state || !codeChallenge) throw new YoutubeApiError('YOUTUBE_OAUTH_INVALID', 'YouTube OAuth 参数不完整。');
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', YOUTUBE_SCOPE);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

async function readGoogleError(response, code, label) {
  let text = '';
  try { text = await response.text(); } catch {}
  let detail = text;
  try {
    const parsed = JSON.parse(text);
    detail = parsed.error_description || parsed.error?.message || parsed.error || text;
  } catch {}
  detail = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  throw new YoutubeApiError(
    code,
    `${label}失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`,
    { status: response.status, google_error: detail || null },
  );
}

async function requestGoogle(fetchImpl, url, options, code, label) {
  let response;
  try { response = await fetchImpl(url, options); }
  catch (err) {
    throw new YoutubeApiError(code, `${label}失败：无法连接 Google（${err.message || err}）。`);
  }
  if (!response.ok) await readGoogleError(response, code, label);
  return response;
}

function normalizedToken(payload, previous = null) {
  const accessToken = String(payload?.access_token || '').trim();
  if (!accessToken) throw new YoutubeApiError('YOUTUBE_TOKEN_INVALID', 'Google OAuth 没有返回 access_token。');
  const expiresIn = Number(payload?.expires_in);
  const seconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600;
  return {
    version: 1,
    access_token: accessToken,
    refresh_token: String(payload?.refresh_token || previous?.refresh_token || '').trim(),
    expires_at: new Date(Date.now() + seconds * 1000).toISOString(),
    scope: String(payload?.scope || previous?.scope || '').trim(),
    token_type: String(payload?.token_type || previous?.token_type || 'Bearer'),
    obtained_at: new Date().toISOString(),
  };
}

function tokenRequestForm(show, fields) {
  const cfg = youtubeConfig(show);
  if (!cfg.clientId) throw new YoutubeApiError('YOUTUBE_CLIENT_ID_REQUIRED', '请先在设置中填写 YouTube OAuth client_id。');
  const form = new URLSearchParams({ client_id: cfg.clientId, ...fields });
  if (cfg.clientSecret) form.set('client_secret', cfg.clientSecret);
  return form;
}

export async function exchangeYoutubeCode({ dataDir, show, code, redirectUri, codeVerifier, fetchImpl = fetch }) {
  if (!code || !redirectUri || !codeVerifier) throw new YoutubeApiError('YOUTUBE_OAUTH_INVALID', 'YouTube 授权回调参数不完整。');
  const form = tokenRequestForm(show, {
    code,
    code_verifier: codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  const response = await requestGoogle(fetchImpl, TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  }, 'YOUTUBE_AUTH_FAILED', 'YouTube 授权换取 Token');
  const payload = await response.json().catch(() => ({}));
  const token = normalizedToken(payload, readYoutubeToken(dataDir));
  writeYoutubeToken(dataDir, token);
  return token;
}

export async function refreshYoutubeToken({ dataDir, show, token = readYoutubeToken(dataDir), fetchImpl = fetch }) {
  if (!token?.refresh_token) throw new YoutubeApiError('YOUTUBE_AUTH_REQUIRED', 'YouTube 授权已失效，请重新授权。');
  const form = tokenRequestForm(show, {
    refresh_token: token.refresh_token,
    grant_type: 'refresh_token',
  });
  const response = await requestGoogle(fetchImpl, TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  }, 'YOUTUBE_AUTH_REFRESH_FAILED', 'YouTube 授权续期');
  const payload = await response.json().catch(() => ({}));
  const next = normalizedToken(payload, token);
  writeYoutubeToken(dataDir, next);
  return next;
}

async function ensureFreshToken({ dataDir, show, fetchImpl = fetch, forceRefresh = false }) {
  let token = readYoutubeToken(dataDir);
  if (!token) throw new YoutubeApiError('YOUTUBE_AUTH_REQUIRED', 'YouTube 尚未授权，请先在设置页点击“授权 YouTube”。');
  if (forceRefresh || tokenNeedsRefresh(token)) {
    if (!token.refresh_token) throw new YoutubeApiError('YOUTUBE_AUTH_REQUIRED', 'YouTube 授权已过期，请重新授权。');
    token = await refreshYoutubeToken({ dataDir, show, token, fetchImpl });
  }
  if (!hasUploadScope(token)) {
    throw new YoutubeApiError('YOUTUBE_SCOPE_REQUIRED', '当前 YouTube 授权缺少上传权限，请重新授权。');
  }
  return token;
}

export async function getYoutubeAccessToken(options) {
  return (await ensureFreshToken(options)).access_token;
}

export async function getYoutubeAuthStatus({ dataDir, show, fetchImpl = fetch, refresh = false }) {
  const cfg = youtubeConfig(show);
  if (!cfg.clientId) {
    return { configured: false, authorized: false, can_refresh: false, message: '尚未配置 YouTube OAuth client_id。', scopes: [] };
  }
  let token = readYoutubeToken(dataDir);
  if (!token) {
    return { configured: true, authorized: false, can_refresh: false, message: '尚未授权，请点击“授权 YouTube”。', scopes: [] };
  }
  let refreshed = false;
  if (refresh && tokenNeedsRefresh(token) && token.refresh_token) {
    try {
      token = await refreshYoutubeToken({ dataDir, show, token, fetchImpl });
      refreshed = true;
    } catch (err) {
      return {
        configured: true,
        authorized: false,
        can_refresh: true,
        expired: true,
        code: err.code || 'YOUTUBE_AUTH_REFRESH_FAILED',
        message: err.message || 'YouTube 授权续期失败。',
        scopes: [...scopesOf(token)],
      };
    }
  }
  const scopes = [...scopesOf(token)];
  const uploadScope = hasUploadScope(token);
  const playlistScope = hasPlaylistScope(token);
  const expired = tokenNeedsRefresh(token);
  const canRefresh = Boolean(token.refresh_token);
  let message = '已授权';
  if (!uploadScope) message = '授权缺少上传权限，请重新授权。';
  else if (expired && canRefresh) message = '授权已过期，将在发布前自动续期。';
  else if (expired) message = '授权已过期，请重新授权。';
  else if (!playlistScope) message = '已授权上传；缺少播放列表权限，自动加入播放列表前需要重新授权。';
  return {
    configured: true,
    authorized: Boolean(uploadScope && !expired),
    can_refresh: canRefresh,
    expired,
    refreshed,
    has_playlist_scope: playlistScope,
    expires_at: token.expires_at || null,
    message,
    scopes,
    code: uploadScope ? null : 'YOUTUBE_SCOPE_REQUIRED',
  };
}

export function buildYoutubeVideoMetadata({ show, episode }) {
  const cfg = youtubeConfig(show);
  const tags = [...new Set((Array.isArray(episode.meta?.tags) ? episode.meta.tags : [])
    .map((tag) => String(tag || '').trim())
    .filter(Boolean))];
  const snippet = {
    title: String(episode.meta?.title || ''),
    description: String(episode.description || ''),
    categoryId: cfg.categoryId,
  };
  if (tags.length) snippet.tags = tags;
  const status = {
    privacyStatus: cfg.privacyStatus,
    selfDeclaredMadeForKids: cfg.madeForKids,
  };
  if (episode.meta?.publish_mode === 'scheduled') {
    const timestamp = Date.parse(episode.meta?.publish_at || '');
    if (!Number.isFinite(timestamp)) {
      throw new YoutubeApiError('YOUTUBE_PUBLISH_AT_INVALID', '定时发布缺少有效时间，已停止上传以避免误立即发布。');
    }
    if (timestamp <= Date.now()) {
      throw new YoutubeApiError('YOUTUBE_PUBLISH_AT_PAST', '定时发布时间已经过去，请重新设置后再上传。');
    }
    status.privacyStatus = 'private';
    status.publishAt = new Date(timestamp).toISOString();
  }
  return { snippet, status };
}

function streamBody(filePath) {
  return fs.createReadStream(filePath);
}

async function uploadThumbnail({ fetchImpl, token, videoId, coverPath }) {
  const stat = fs.statSync(coverPath);
  const ext = path.extname(coverPath).toLowerCase();
  const contentType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const url = `${UPLOAD_BASE}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`;
  const response = await requestGoogle(fetchImpl, url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
    },
    body: streamBody(coverPath),
    duplex: 'half',
  }, 'YOUTUBE_THUMBNAIL_FAILED', 'YouTube 缩略图上传');
  return response.json().catch(() => ({}));
}

async function addToPlaylist({ fetchImpl, token, videoId, playlistId }) {
  const url = `${API_BASE}/playlistItems?part=snippet`;
  const response = await requestGoogle(fetchImpl, url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({
      snippet: {
        playlistId,
        resourceId: { kind: 'youtube#video', videoId },
      },
    }),
  }, 'YOUTUBE_PLAYLIST_FAILED', 'YouTube 加入播放列表');
  return response.json().catch(() => ({}));
}

export async function publishYoutubeVideo({ dataDir, show, episode, files, fetchImpl = fetch, log = () => {} }) {
  const cfg = youtubeConfig(show);
  if (!cfg.clientId) throw new YoutubeApiError('YOUTUBE_CLIENT_ID_REQUIRED', '请先在设置中填写 YouTube OAuth client_id。');
  if (!files?.video || !fs.existsSync(files.video)) throw new YoutubeApiError('VIDEO_MISSING', '缺少 YouTube 视频文件 video.mp4。');
  if (!files?.cover || !fs.existsSync(files.cover)) throw new YoutubeApiError('COVER_MISSING', '缺少 YouTube 主封面。');

  const token = await ensureFreshToken({ dataDir, show, fetchImpl });
  const accessToken = token.access_token;
  const metadata = buildYoutubeVideoMetadata({ show, episode });
  const videoStat = fs.statSync(files.video);
  const initUrl = `${UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status`;
  const initResponse = await requestGoogle(fetchImpl, initUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(videoStat.size),
    },
    body: JSON.stringify(metadata),
  }, 'YOUTUBE_UPLOAD_INIT_FAILED', 'YouTube 创建上传会话');
  const uploadUrl = initResponse.headers.get('location');
  if (!uploadUrl) throw new YoutubeApiError('YOUTUBE_UPLOAD_INIT_FAILED', 'YouTube 没有返回可续传上传地址。');

  log('info', 'YouTube：API 上传会话已创建');
  const uploadResponse = await requestGoogle(fetchImpl, uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'video/mp4',
      'Content-Length': String(videoStat.size),
    },
    body: streamBody(files.video),
    duplex: 'half',
  }, 'YOUTUBE_UPLOAD_FAILED', 'YouTube 视频上传');
  const uploaded = await uploadResponse.json().catch(() => ({}));
  const videoId = String(uploaded.id || '').trim();
  if (!videoId) throw new YoutubeApiError('YOUTUBE_UPLOAD_FAILED', 'YouTube 上传成功但没有返回视频 ID。');
  log('info', `YouTube：视频已上传（${videoId}）`, { videoId });

  const warnings = [];
  let thumbnailOk = false;
  try {
    await uploadThumbnail({ fetchImpl, token: accessToken, videoId, coverPath: files.cover });
    thumbnailOk = true;
  } catch (err) {
    warnings.push(`视频已上传，但缩略图设置失败：${err.message || err}`);
  }

  let playlistOk = false;
  if (cfg.playlistId) {
    if (!hasPlaylistScope(token)) {
      warnings.push('视频已上传，但当前 OAuth 授权缺少播放列表权限，请重新授权后再手动加入播放列表。');
    } else {
      try {
        await addToPlaylist({ fetchImpl, token: accessToken, videoId, playlistId: cfg.playlistId });
        playlistOk = true;
      } catch (err) {
        warnings.push(`视频已上传，但加入播放列表失败：${err.message || err}`);
      }
    }
  }

  const summary = ['已通过 YouTube API 上传视频'];
  if (thumbnailOk) summary.push('缩略图已设置');
  if (playlistOk) summary.push(`已加入播放列表${cfg.playlistName ? `“${cfg.playlistName}”` : ''}`);
  return {
    status: 'published',
    videoId,
    url: `https://youtu.be/${videoId}`,
    warnings,
    message: `${summary.join('，')}。${warnings.length ? '部分附加步骤未完成，请查看警告。' : ''}`,
  };
}
