import fs from 'node:fs';
import path from 'node:path';
import { assertEpisodeId, ensureDataDirs, episodeDir, resolveInside } from './paths.mjs';
import { readEpisodeMarkdown, writeEpisodeMarkdown } from './markdown.mjs';

export const PLATFORMS = {
  xiaoyuzhou: { id: 'xiaoyuzhou', name: '小宇宙', kind: 'audio' },
  ximalaya: { id: 'ximalaya', name: '喜马拉雅', kind: 'audio' },
  netease: { id: 'netease', name: '网易云音乐', kind: 'audio' },
  bilibili: { id: 'bilibili', name: 'Bilibili', kind: 'video' },
  youtube: { id: 'youtube', name: 'YouTube', kind: 'video' },
};

export function platformKind(platform) {
  return PLATFORMS[platform]?.kind || 'audio';
}

export function createDefaultShow() {
  return {
    id: 'my-show',
    name: '我的播客',
    defaults: {
      platforms: ['xiaoyuzhou', 'ximalaya', 'netease', 'bilibili', 'youtube'],
      publish_mode: 'draft_then_confirm',
      privacy: 'public',
      ai_generated: false,
      cover_focus: [0.5, 0.5],
    },
    platforms: {
      xiaoyuzhou: { enabled: true, podcast_id: '', podcast_name: '' },
      ximalaya: {
        enabled: true,
        album_name: '',
        limits: {
          title_max_chars: 40,
          audio_max_bytes: 1073741824,
          audio_min_bitrate_bps: 64000,
          cover_min_px: 500,
          cover_max_bytes: 10485760,
        },
      },
      netease: {
        enabled: true,
        podcast_name: '',
        voicelist_id: '',
        limits: {
          audio_max_bytes: 838860800,
          cover_min_px: 640,
          cover_max_bytes: 10485760,
        },
      },
      bilibili: {
        enabled: true,
        collection_id: '',
        collection_name: '',
        limits: {
          title_max_chars: 80,
          description_max_chars: 2000,
        },
      },
      youtube: {
        enabled: true,
        client_id: '',
        client_secret: '',
        playlist_id: '',
        playlist_name: '',
        privacy_status: 'private',
        made_for_kids: false,
        category_id: '22',
        limits: {
          title_max_chars: 100,
          description_max_chars: 5000,
        },
      },
    },
    validation: {
      episode_id_pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$',
      allowed_audio_extensions: ['.mp3', '.m4a', '.wav'],
      allowed_cover_extensions: ['.jpg', '.jpeg', '.png', '.webp', '.bmp'],
      description_min_chars: 1,
      cover_square_output_size_px: 1080,
      publish_modes: ['draft_then_confirm', 'immediate', 'scheduled'],
      privacy_values: ['public', 'private'],
    },
  };
}

function isObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeShow(raw) {
  const base = createDefaultShow();
  const value = isObject(raw) ? raw : {};
  const show = {
    ...base,
    ...value,
    id: typeof value.id === 'string' && value.id.trim() ? value.id.trim() : base.id,
    name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : base.name,
    defaults: { ...base.defaults, ...(isObject(value.defaults) ? value.defaults : {}) },
    platforms: {},
    validation: { ...base.validation, ...(isObject(value.validation) ? value.validation : {}) },
  };
  for (const key of Object.keys(PLATFORMS)) {
    show.platforms[key] = {
      ...base.platforms[key],
      ...(isObject(value.platforms?.[key]) ? value.platforms[key] : {}),
      limits: {
        ...(base.platforms[key].limits || {}),
        ...(isObject(value.platforms?.[key]?.limits) ? value.platforms[key].limits : {}),
      },
    };
  }
  show.defaults.platforms = Array.isArray(show.defaults.platforms)
    ? show.defaults.platforms.filter((name) => PLATFORMS[name])
    : [...base.defaults.platforms];
  if (!Array.isArray(show.defaults.cover_focus) || show.defaults.cover_focus.length !== 2) {
    show.defaults.cover_focus = [0.5, 0.5];
  }
  return show;
}

export function loadShow(dataDir) {
  ensureDataDirs(dataDir);
  const file = path.join(dataDir, 'show.json');
  if (!fs.existsSync(file)) {
    const show = createDefaultShow();
    fs.writeFileSync(file, JSON.stringify(show, null, 2) + '\n', 'utf8');
    return show;
  }
  return normalizeShow(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
}

function mergePlain(base, patch) {
  const out = { ...base };
  for (const [key, value] of Object.entries(isObject(patch) ? patch : {})) {
    if (isObject(value) && isObject(base?.[key])) out[key] = mergePlain(base[key], value);
    else out[key] = value;
  }
  return out;
}

export function saveShow(dataDir, patch) {
  const current = loadShow(dataDir);
  const next = normalizeShow(mergePlain(current, patch));
  const file = path.join(dataDir, 'show.json');
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

function stateTemplate(id) {
  return {
    episode_id: id,
    updated_at: new Date().toISOString(),
    audio_sha256: '',
    cover_sha256: '',
    cover_square_sha256: '',
    platforms: {},
  };
}

export function readState(dataDir, id) {
  assertEpisodeId(id);
  const file = resolveInside(dataDir, 'state', `${id}.json`);
  if (!fs.existsSync(file)) return stateTemplate(id);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return { ...stateTemplate(id), ...parsed, platforms: isObject(parsed.platforms) ? parsed.platforms : {} };
  } catch {
    return stateTemplate(id);
  }
}

export function writeState(dataDir, id, state) {
  assertEpisodeId(id);
  const file = resolveInside(dataDir, 'state', `${id}.json`);
  const next = { ...stateTemplate(id), ...state, episode_id: id, updated_at: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export function updatePlatformState(dataDir, id, platform, patch) {
  const state = readState(dataDir, id);
  state.platforms[platform] = {
    ...(state.platforms[platform] || {}),
    ...patch,
    updated_at: new Date().toISOString(),
  };
  return writeState(dataDir, id, state);
}

export function episodeFilePath(dataDir, id) {
  assertEpisodeId(id);
  return resolveInside(episodeDir(dataDir, id), 'episode.md');
}

export function mediaInfoPath(dataDir, id) {
  assertEpisodeId(id);
  return resolveInside(episodeDir(dataDir, id), 'media.json');
}

export function readMediaInfo(dataDir, id) {
  const file = mediaInfoPath(dataDir, id);
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return {}; }
}

export function writeMediaInfo(dataDir, id, patch) {
  const current = readMediaInfo(dataDir, id);
  const next = { ...current, ...patch, updated_at: new Date().toISOString() };
  fs.writeFileSync(mediaInfoPath(dataDir, id), JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export function readEpisode(dataDir, id) {
  assertEpisodeId(id);
  const file = episodeFilePath(dataDir, id);
  if (!fs.existsSync(file)) return null;
  const parsed = readEpisodeMarkdown(file);
  const dir = path.dirname(file);
  return {
    id: String(parsed.meta.id || id),
    dir,
    file,
    meta: parsed.meta,
    description: parsed.description,
    state: readState(dataDir, id),
    media: readMediaInfo(dataDir, id),
  };
}

export function listEpisodes(dataDir) {
  ensureDataDirs(dataDir);
  const episodesRoot = path.join(dataDir, 'episodes');
  const items = [];
  for (const entry of fs.readdirSync(episodesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const episode = readEpisode(dataDir, entry.name);
      if (!episode) continue;
      items.push({
        id: episode.id,
        title: episode.meta.title || '未命名节目',
        updated_at: fs.statSync(episode.file).mtime.toISOString(),
        publish_mode: episode.meta.publish_mode || null,
        platforms: episode.meta.platforms || [],
        state: episode.state,
        has_square_cover: Boolean(episode.meta.cover_square),
      });
    } catch (err) {
      items.push({ id: entry.name, title: '无法读取的节目', error: err.message, platforms: [], state: stateTemplate(entry.name) });
    }
  }
  items.sort((a, b) => {
    const an = Number(a.id), bn = Number(b.id);
    if (Number.isFinite(an) && Number.isFinite(bn)) return bn - an;
    return String(b.updated_at).localeCompare(String(a.updated_at));
  });
  return items;
}

export function nextEpisodeId(dataDir) {
  ensureDataDirs(dataDir);
  let max = 0;
  for (const entry of fs.readdirSync(path.join(dataDir, 'episodes'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const n = Number(entry.name);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return String(max + 1);
}

export function createEpisode(dataDir, requestedId) {
  const show = loadShow(dataDir);
  const id = assertEpisodeId(requestedId || nextEpisodeId(dataDir));
  const dir = episodeDir(dataDir, id);
  if (fs.existsSync(path.join(dir, 'episode.md'))) throw new Error(`Episode ${id} already exists.`);
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    id,
    show: show.id,
    title: '',
    audio: null,
    cover: null,
    cover_square: null,
    cover_focus: show.defaults.cover_focus || [0.5, 0.5],
    publish_mode: show.defaults.publish_mode || 'draft_then_confirm',
    publish_at: null,
    privacy: show.defaults.privacy || 'public',
    ai_generated: Boolean(show.defaults.ai_generated),
    tags: [],
    platforms: [...(show.defaults.platforms || [])],
  };
  writeEpisodeMarkdown(path.join(dir, 'episode.md'), meta, '');
  writeState(dataDir, id, stateTemplate(id));
  return readEpisode(dataDir, id);
}

export function saveEpisode(dataDir, id, patch) {
  const current = readEpisode(dataDir, id);
  if (!current) throw new Error(`Episode ${id} was not found.`);
  const meta = { ...current.meta };
  const allowed = ['title', 'publish_mode', 'publish_at', 'privacy', 'ai_generated', 'tags', 'platforms', 'cover_focus'];
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) meta[key] = patch[key];
  }
  const description = Object.prototype.hasOwnProperty.call(patch, 'description') ? patch.description : current.description;
  if (typeof meta.title !== 'string') throw new Error('title must be a string.');
  if (typeof description !== 'string') throw new Error('description must be a string.');
  if (meta.tags != null && !Array.isArray(meta.tags)) throw new Error('tags must be an array.');
  if (meta.platforms != null && !Array.isArray(meta.platforms)) throw new Error('platforms must be an array.');
  writeEpisodeMarkdown(current.file, meta, description);
  return readEpisode(dataDir, id);
}

export function setEpisodeAudio(dataDir, id, filename, mediaPatch = {}) {
  const current = readEpisode(dataDir, id);
  if (!current) throw new Error(`Episode ${id} was not found.`);
  const old = current.meta.audio;
  const meta = { ...current.meta, audio: filename };
  writeEpisodeMarkdown(current.file, meta, current.description);
  if (old && old !== filename) removeManagedFile(current.dir, old);
  removeStaleVersionedUploads(current.dir, 'audio', filename);
  writeMediaInfo(dataDir, id, { audio: mediaPatch });
  return readEpisode(dataDir, id);
}

export function setEpisodeCover(dataDir, id, filename, mediaPatch = {}) {
  const current = readEpisode(dataDir, id);
  if (!current) throw new Error(`Episode ${id} was not found.`);
  const oldCover = current.meta.cover;
  const oldSquare = current.meta.cover_square;
  const meta = { ...current.meta, cover: filename, cover_square: null };
  writeEpisodeMarkdown(current.file, meta, current.description);
  if (oldCover && oldCover !== filename) removeManagedFile(current.dir, oldCover);
  if (oldSquare) removeManagedFile(current.dir, oldSquare);
  removeManagedFile(current.dir, 'cover-square.jpg');
  removeStaleVersionedUploads(current.dir, 'cover-master', filename);
  removeStaleVersionedUploads(current.dir, 'cover-square', filename);
  try { fs.rmSync(path.join(current.dir, 'cover-crop.json'), { force: true }); } catch {}
  writeMediaInfo(dataDir, id, { cover: mediaPatch, cover_crop: null, cover_design: null });
  return readEpisode(dataDir, id);
}

export function setEpisodeSquareCover(dataDir, id, filename, cropMeta) {
  const current = readEpisode(dataDir, id);
  if (!current) throw new Error(`Episode ${id} was not found.`);
  const old = current.meta.cover_square;
  const meta = { ...current.meta, cover_square: filename };
  writeEpisodeMarkdown(current.file, meta, current.description);
  if (old && old !== filename) removeManagedFile(current.dir, old);
  if (filename !== 'cover-square.jpg') removeManagedFile(current.dir, 'cover-square.jpg');
  removeStaleVersionedUploads(current.dir, 'cover-square', filename);
  const cropFile = path.join(current.dir, 'cover-crop.json');
  fs.writeFileSync(cropFile, JSON.stringify(cropMeta, null, 2) + '\n', 'utf8');
  writeMediaInfo(dataDir, id, { cover_crop: cropMeta });
  return readEpisode(dataDir, id);
}

function removeStaleVersionedUploads(dir, prefix, keep) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  const pattern = new RegExp(`^${prefix}-\\d+-[a-f0-9]{8}\\.[^.]+$`, 'i');
  for (const name of names) {
    if (name !== keep && pattern.test(name)) removeManagedFile(dir, name);
  }
}

function removeManagedFile(dir, value) {
  if (!value || path.isAbsolute(value) || String(value).includes('..')) return;
  const file = path.resolve(dir, value);
  const rel = path.relative(dir, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return;
  try { fs.rmSync(file, { force: true }); } catch {}
}

export function readCoverCrop(dataDir, id) {
  const file = resolveInside(episodeDir(dataDir, id), 'cover-crop.json');
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}
