import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const EPISODE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function defaultDataDir() {
  if (process.env.PODCAST_PUBLISHER_DATA) return path.resolve(process.env.PODCAST_PUBLISHER_DATA);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'PodcastPublisher');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'PodcastPublisher');
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'podcast-publisher');
}

export function ensureDataDirs(dataDir) {
  const root = path.resolve(dataDir);
  for (const name of ['', 'episodes', 'state', 'logs', 'support', 'browser-profile', 'credentials', 'tools']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  return root;
}

export function resolveInside(baseDir, ...parts) {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, ...parts);
  const rel = path.relative(base, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('Path escapes the data directory.');
  }
  return target;
}

export function episodeDir(dataDir, id) {
  return resolveInside(dataDir, 'episodes', String(id));
}

export function assertEpisodeId(id) {
  if (!EPISODE_ID_RE.test(String(id || ''))) throw new Error('Episode id may contain only letters, numbers, underscores, and hyphens (1-64 characters).');
  return String(id);
}

export function safeFileName(name, fallback = 'file') {
  const base = path.basename(String(name || '')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim();
  return base && base !== '.' && base !== '..' ? base.slice(0, 160) : fallback;
}

export function isManagedMediaName(name) {
  return /^(audio\.(mp3|m4a|wav)|cover\.(jpg|jpeg|png|webp|bmp)|cover-square\.jpg)$/i.test(name);
}
