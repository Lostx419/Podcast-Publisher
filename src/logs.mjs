import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createZip } from './zip.mjs';
import { readEpisode, readState } from './store.mjs';
import { validateEpisode } from './validation.mjs';
import { readVideoMetadata } from './video.mjs';

function redactText(value, dataDir) {
  let text = String(value ?? '');
  if (dataDir) {
    const escaped = dataDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), '<DATA_DIR>');
  }
  text = text.replace(/\b[a-zA-Z]:\\Users\\[^\\\s]+/gi, '<HOME>');
  text = text.replace(/\/(?:Users|home)\/[^/\s]+/g, '<HOME>');
  text = text.replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, '$1?<redacted>');
  text = text.replace(/\b(cookie|authorization|token|credential|password|secret|code|key)\s*[=:]\s*[^\s&;,]+/gi, '$1=<redacted>');
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '<email>');
  text = text.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '<phone>');
  text = text.replace(/\b[A-Fa-f0-9]{32,}\b/g, '<hex>');
  return text;
}

function redactValue(value, dataDir, depth = 0) {
  if (depth > 8) return '<depth-limit>';
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactText(value, dataDir);
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactValue(item, dataDir, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (/cookie|authorization|password|secret|token|credential/i.test(key)) out[key] = '<redacted>';
    else out[key] = redactValue(item, dataDir, depth + 1);
  }
  return out;
}

export function logEvent(dataDir, event) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const file = path.join(dataDir, 'logs', `events-${day}.jsonl`);
  const clean = redactValue({ ts: now.toISOString(), ...event }, dataDir);
  try { fs.appendFileSync(file, JSON.stringify(clean) + '\n', 'utf8'); }
  catch {}
  return clean;
}

export function readRecentEvents(dataDir, { episodeId, jobId, days = 7, limit = 2000 } = {}) {
  const logsDir = path.join(dataDir, 'logs');
  if (!fs.existsSync(logsDir)) return [];
  const files = fs.readdirSync(logsDir).filter((name) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort().slice(-days);
  const out = [];
  for (const name of files) {
    const lines = fs.readFileSync(path.join(logsDir, name), 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (episodeId && String(parsed.episodeId) !== String(episodeId)) continue;
        if (jobId && String(parsed.jobId) !== String(jobId)) continue;
        out.push(parsed);
      } catch {}
    }
  }
  return out.slice(-limit);
}

export function cliVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.version;
  } catch { return 'unknown'; }
}

export function buildSupportBundle(dataDir, options = {}) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const prefix = options.episodeId ? `${options.episodeId}-` : '';
  const filename = `${prefix}support-${stamp}.zip`;
  const outFile = path.join(dataDir, 'support', filename);
  const entries = [];
  const addJson = (name, value) => entries.push({ name, data: JSON.stringify(redactValue(value, dataDir), null, 2) + '\n' });

  addJson('manifest.json', {
    kind: 'podcast-publisher-support-bundle',
    version: cliVersion(),
    createdAt: new Date().toISOString(),
    episodeId: options.episodeId || null,
    jobId: options.jobId || null,
    note: 'Credentials, cookies, browser profile, audio, covers, and full description are intentionally omitted.',
  });
  addJson('environment.json', {
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    node: process.version,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    browser: options.browser || null,
    mediaTools: options.mediaTools || null,
    ffmpegInstall: options.ffmpegInstall || null,
  });

  if (options.episodeId) {
    const episode = readEpisode(dataDir, options.episodeId);
    if (episode) {
      const meta = { ...episode.meta };
      delete meta.audio;
      delete meta.cover;
      delete meta.cover_square;
      addJson('episode-summary.json', {
        meta,
        descriptionLength: Array.from(episode.description || '').length,
        state: readState(dataDir, options.episodeId),
        media: {
          audioName: episode.media?.audio?.name || null,
          audioSize: episode.media?.audio?.sizeBytes || null,
          audioDurationSec: episode.media?.audio?.durationSec || null,
          coverCrop: episode.media?.cover_crop || null,
          video: readVideoMetadata(episode.dir),
        },
      });
      const validation = validateEpisode(dataDir, options.episodeId);
      addJson('validation.json', validation);
    }
  }

  const events = readRecentEvents(dataDir, { episodeId: options.episodeId, jobId: options.jobId });
  entries.push({ name: 'events.json', data: JSON.stringify(events, null, 2) + '\n' });

  if (options.includeScreenshots) {
    const shotDir = path.join(dataDir, 'logs', 'screenshots');
    if (fs.existsSync(shotDir)) {
      for (const name of fs.readdirSync(shotDir).filter((item) => item.endsWith('.png')).slice(-5)) {
        if (options.episodeId && !name.includes(String(options.episodeId))) continue;
        entries.push({ name: `screenshots/${name}`, data: fs.readFileSync(path.join(shotDir, name)) });
      }
    }
  }

  const zip = createZip(entries);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, zip);
  logEvent(dataDir, { level: 'info', scope: 'support', message: 'Support bundle exported', episodeId: options.episodeId, jobId: options.jobId, filename });
  return { filename, path: outFile, sizeBytes: zip.length, entries: entries.map((item) => item.name) };
}

export function captureFailureScreenshot(dataDir, episodeId, jobId, buffer) {
  if (!buffer?.length) return null;
  const safePart = String(episodeId || 'global').replace(/[^A-Za-z0-9_-]/g, '_');
  const name = `${safePart}-${Date.now()}-${String(jobId || 'job').slice(0, 8)}.png`;
  const dir = path.join(dataDir, 'logs', 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buffer);
  return name;
}

export function newId() {
  return crypto.randomBytes(8).toString('hex');
}
