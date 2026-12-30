import fs from 'node:fs';
import path from 'node:path';
import { PLATFORMS, platformKind, readEpisode, loadShow, readCoverCrop } from './store.mjs';
import { getVideoState, isSupportedVideoSize } from './video.mjs';
import { humanBytes, readImageDimensions, sha256File, probeAudio, formatDuration } from './media.mjs';

function cpLength(text) { return Array.from(String(text || '')).length; }
function isNonEmptyString(value) { return typeof value === 'string' && value.trim().length > 0; }
function resolveFrom(baseDir, value) { return path.isAbsolute(value) ? value : path.resolve(baseDir, value); }

export function parseTimepoints(text) {
  const points = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/^\s*(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\s+|$)(.*)$/);
    if (!match) {
      if (/^\s*\d{1,3}:\d/.test(line)) points.push({ line: i + 1, invalid: true, raw: line.trim() });
      continue;
    }
    let hours = 0, minutes, seconds;
    if (match[3] !== undefined) { hours = Number(match[1]); minutes = Number(match[2]); seconds = Number(match[3]); }
    else { minutes = Number(match[1]); seconds = Number(match[2]); }
    const invalid = seconds > 59 || (match[3] !== undefined && minutes > 59);
    const label = match[3] !== undefined ? `${match[1]}:${match[2]}:${match[3]}` : `${match[1]}:${match[2]}`;
    points.push({ line: i + 1, label, text: (match[4] || '').trim(), totalSeconds: hours * 3600 + minutes * 60 + seconds, invalid });
  }
  return points;
}

function validateTimepoints(text, durationSec, add) {
  const points = parseTimepoints(text);
  if (!points.length) return add('info', 'TIMEPOINTS_NONE', '没有发现时间轴。');
  let previous = -1;
  let valid = 0;
  for (const point of points) {
    if (point.invalid) {
      add('error', 'TIMEPOINT_FORMAT', `简介第 ${point.line} 行时间点格式无效：${point.raw}`, 'description');
      continue;
    }
    valid++;
    if (point.totalSeconds <= previous) add('error', 'TIMEPOINT_ORDER', `简介第 ${point.line} 行“${point.label}”没有晚于上一个时间点。`, 'description');
    if (Number.isFinite(durationSec) && point.totalSeconds > durationSec + 0.5) {
      add('error', 'TIMEPOINT_RANGE', `时间点“${point.label}”超过了媒体时长 ${formatDuration(durationSec)}。`, 'description');
    }
    previous = Math.max(previous, point.totalSeconds);
  }
  add('info', 'TIMEPOINTS', `发现 ${valid} 个有效时间点。`);
}

export function validateEpisode(dataDir, id, options = {}) {
  const issues = [];
  const add = (level, code, message, field) => issues.push({ level, code, message, ...(field ? { field } : {}) });
  try {
    const show = loadShow(dataDir);
    const episode = readEpisode(dataDir, id);
    if (!episode) {
      add('error', 'EPISODE_NOT_FOUND', `找不到第 ${id} 期节目。`);
      return finish(issues, id, null, options);
    }
    const meta = { ...episode.meta };
    if (meta.show == null) meta.show = show.id;
    if (meta.platforms == null) meta.platforms = show.defaults?.platforms || [];
    if (meta.publish_mode == null) meta.publish_mode = show.defaults?.publish_mode;
    if (meta.privacy == null) meta.privacy = show.defaults?.privacy;
    if (meta.ai_generated == null) meta.ai_generated = show.defaults?.ai_generated;
    if (meta.tags == null) meta.tags = [];
    if (meta.cover_focus == null) meta.cover_focus = show.defaults?.cover_focus || [0.5, 0.5];

    if (meta.show !== show.id) add('error', 'SHOW_MISMATCH', `节目属于“${meta.show}”，但当前配置是“${show.id}”。`, 'show');
    if (!isNonEmptyString(meta.id)) add('error', 'ID_MISSING', '缺少节目编号。', 'id');
    else if (!(new RegExp(show.validation?.episode_id_pattern || '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')).test(meta.id)) add('error', 'ID_FORMAT', '节目编号包含不支持的字符。', 'id');

    const requestedPlatforms = Array.isArray(options.platforms) ? [...new Set(options.platforms)] : null;
    const selected = requestedPlatforms || (Array.isArray(meta.platforms) ? [...new Set(meta.platforms)] : []);
    if (!selected.length) add('error', 'PLATFORMS_EMPTY', '至少选择一个发布平台。', 'platforms');
    for (const platform of selected) {
      const cfg = show.platforms?.[platform];
      if (!cfg) add('error', 'PLATFORM_UNKNOWN', `未知平台：${platform}`, 'platforms');
      else if (!cfg.enabled) add('error', 'PLATFORM_DISABLED', `平台“${platform}”在设置中未启用。`, 'platforms');
    }
    const knownSelected = selected.filter((platform) => PLATFORMS[platform]);
    const audioPlatforms = knownSelected.filter((platform) => platformKind(platform) === 'audio');
    const videoPlatforms = knownSelected.filter((platform) => platformKind(platform) === 'video');

    if (!isNonEmptyString(meta.title)) add('error', 'TITLE_MISSING', '标题不能为空。', 'title');
    else {
      if (meta.title !== meta.title.trim()) add('error', 'TITLE_WHITESPACE', '标题首尾不能有空白。', 'title');
      if (/[\r\n]/.test(meta.title)) add('error', 'TITLE_NEWLINE', '标题必须是单行文本。', 'title');
      for (const platform of selected) {
        const max = show.platforms?.[platform]?.limits?.title_max_chars;
        if (Number.isFinite(max) && cpLength(meta.title) > max) add('error', 'TITLE_TOO_LONG', `${platform} 标题上限为 ${max} 字，当前 ${cpLength(meta.title)} 字。`, `${platform}.title`);
      }
    }

    if (!isNonEmptyString(episode.description)) add('error', 'DESCRIPTION_MISSING', '简介不能为空。', 'description');
    else {
      if (cpLength(episode.description) < Number(show.validation?.description_min_chars ?? 1)) add('error', 'DESCRIPTION_TOO_SHORT', '简介内容太短。', 'description');
      for (const platform of selected) {
        const max = show.platforms?.[platform]?.limits?.description_max_chars;
        if (Number.isFinite(max) && cpLength(episode.description) > max) add('error', 'DESCRIPTION_TOO_LONG', `${platform} 简介上限为 ${max} 字，当前 ${cpLength(episode.description)} 字。`, `${platform}.description`);
      }
    }

    const audioRequired = audioPlatforms.length > 0;
    let audioInfo = null;
    let durationSec = NaN;
    const audioPath = isNonEmptyString(meta.audio) ? resolveFrom(episode.dir, meta.audio) : null;
    if (!audioPath) {
      if (audioRequired) add('error', 'AUDIO_PATH_MISSING', '请选择音频文件。', 'audio');
    } else if (!fs.existsSync(audioPath)) {
      if (audioRequired) add('error', 'AUDIO_NOT_FOUND', `找不到音频文件：${path.basename(audioPath)}`, 'audio');
    } else {
      const stat = fs.statSync(audioPath);
      const ext = path.extname(audioPath).toLowerCase();
      const allowed = show.validation?.allowed_audio_extensions || ['.mp3', '.m4a', '.wav'];
      if (!allowed.includes(ext)) add('error', 'AUDIO_EXTENSION', `不支持的音频格式 ${ext}，允许：${allowed.join('、')}`, 'audio');
      if (stat.size <= 0) add('error', 'AUDIO_EMPTY', '音频文件为空。', 'audio');
      for (const platform of audioPlatforms) {
        const max = show.platforms?.[platform]?.limits?.audio_max_bytes;
        if (Number.isFinite(max) && stat.size > max) add('error', 'AUDIO_TOO_LARGE', `${platform} 音频上限为 ${humanBytes(max)}，当前 ${humanBytes(stat.size)}。`, `${platform}.audio`);
      }
      const reported = episode.media?.audio?.reported_duration_sec;
      const probe = probeAudio(audioPath, reported, { dataDir });
      if (probe.unavailable) add('warning', 'AUDIO_PROBE_UNAVAILABLE', '无法读取音频时长和码率，建议安装 ffprobe 或使用 MP3/M4A/WAV。', 'audio');
      else {
        durationSec = probe.durationSec;
        audioInfo = probe;
        for (const platform of audioPlatforms) {
          const min = show.platforms?.[platform]?.limits?.audio_min_bitrate_bps;
          if (Number.isFinite(min) && Number.isFinite(probe.bitrateBps) && probe.bitrateBps < min) {
            add('error', 'AUDIO_BITRATE', `${platform} 要求至少 ${Math.round(min / 1000)} kbps，当前约 ${Math.round(probe.bitrateBps / 1000)} kbps。`, `${platform}.audio`);
          }
        }
        add('info', 'AUDIO', `音频：${formatDuration(probe.durationSec)}，约 ${Number.isFinite(probe.bitrateBps) ? Math.round(probe.bitrateBps / 1000) + ' kbps' : '未知码率'}，${humanBytes(stat.size)}。`);
      }
      const audioHash = sha256File(audioPath);
      audioInfo = { ...(audioInfo || {}), sha256: audioHash, sizeBytes: stat.size };
      add('info', 'AUDIO_SHA256', `音频 SHA-256：${audioHash}`);
    }

    let coverInfo = null;
    let coverHash = null;
    let coverDims = null;
    const needsSquareCover = audioPlatforms.length > 0;
    const coverPath = isNonEmptyString(meta.cover) ? resolveFrom(episode.dir, meta.cover) : null;
    if (!coverPath) add('error', 'COVER_PATH_MISSING', '请先生成 16:9 主封面。', 'cover');
    else if (!fs.existsSync(coverPath)) add('error', 'COVER_NOT_FOUND', `找不到主封面图：${path.basename(coverPath)}`, 'cover');
    else {
      const stat = fs.statSync(coverPath);
      const ext = path.extname(coverPath).toLowerCase();
      const allowed = show.validation?.allowed_cover_extensions || ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
      if (!allowed.includes(ext)) add('error', 'COVER_EXTENSION', `不支持的封面格式 ${ext}。`, 'cover');
      coverDims = readImageDimensions(coverPath);
      if (!coverDims?.width || !coverDims?.height) add('error', 'COVER_DIMENSIONS', '无法读取封面尺寸。', 'cover');
      coverHash = sha256File(coverPath);
      for (const platform of selected) {
        const maxBytes = show.platforms?.[platform]?.limits?.cover_max_bytes;
        const minPx = show.platforms?.[platform]?.limits?.cover_min_px;
        if (Number.isFinite(maxBytes) && stat.size > maxBytes) add('error', 'COVER_TOO_LARGE', `${platform} 封面文件过大（${humanBytes(stat.size)}）。`, `${platform}.cover`);
        if (Number.isFinite(minPx) && coverDims && Math.min(coverDims.width, coverDims.height) < minPx) add('error', 'COVER_TOO_SMALL', `${platform} 封面至少需要 ${minPx}px，当前 ${coverDims.width}×${coverDims.height}。`, `${platform}.cover`);
      }
      if (videoPlatforms.length && coverDims && (coverDims.width !== 1920 || coverDims.height !== 1080)) {
        add('error', 'COVER_VIDEO_DIMENSIONS', `视频平台要求 1920×1080 主封面，当前 ${coverDims.width}×${coverDims.height}。`, 'cover');
      }
      coverInfo = { width: coverDims?.width, height: coverDims?.height, format: coverDims?.format, sizeBytes: stat.size, sha256: coverHash };
      add('info', 'COVER', `主封面：${coverDims?.width || '?'}×${coverDims?.height || '?'}，${humanBytes(stat.size)}。`);
      if (needsSquareCover) {
        const isSquare = coverDims?.width === coverDims?.height;
        const squareName = meta.cover_square;
        if (!isSquare && !isNonEmptyString(squareName)) add('error', 'COVER_SQUARE_MISSING', '16:9 主封面尚未确认 1080×1080 方形裁切。', 'cover_square');
        if (isNonEmptyString(squareName)) {
          const squarePath = resolveFrom(episode.dir, squareName);
          if (!fs.existsSync(squarePath)) add('error', 'COVER_SQUARE_NOT_FOUND', '找不到已生成的方形封面。', 'cover_square');
          else {
            const sqStat = fs.statSync(squarePath);
            const dims = readImageDimensions(squarePath);
            if (!dims?.width || dims.width !== dims.height) add('error', 'COVER_SQUARE_NOT_SQUARE', '方形封面尺寸不正确。', 'cover_square');
            for (const platform of audioPlatforms) {
              const minPx = show.platforms?.[platform]?.limits?.cover_min_px;
              const maxBytes = show.platforms?.[platform]?.limits?.cover_max_bytes;
              if (Number.isFinite(minPx) && dims && dims.width < minPx) add('error', 'COVER_SQUARE_TOO_SMALL', `平台 ${platform} 要求方形封面至少 ${minPx}px。`, `${platform}.cover_square`);
              if (Number.isFinite(maxBytes) && sqStat.size > maxBytes) add('error', 'COVER_SQUARE_TOO_LARGE', `平台 ${platform} 方形封面超过 ${humanBytes(maxBytes)}。`, `${platform}.cover_square`);
            }
            if (isSquare && !meta.cover_square) add('info', 'COVER_SQUARE', '主封面已经是正方形。');
            else add('info', 'COVER_SQUARE', `方形封面：${dims?.width || '?'}×${dims?.height || '?'}。`);
          }
        }
        const crop = readCoverCrop(dataDir, id);
        if (!isSquare) {
          if (!crop) add('error', 'COVER_CROP_UNCONFIRMED', '需要先在网页中确认 1080×1080 方形封面裁切。', 'cover_square');
          else if (crop.sourceSha256 !== coverHash) add('error', 'COVER_CROP_STALE', '16:9 主封面已更新，需要重新确认方形裁切。', 'cover_square');
        } else if (crop && crop.sourceSha256 && crop.sourceSha256 !== coverHash) {
          add('error', 'COVER_CROP_STALE', '16:9 主封面已更新，需要重新生成方形封面。', 'cover_square');
        }
      }
    }
    coverInfo = coverInfo ? { ...coverInfo, crop: needsSquareCover ? (coverInfo.width === coverInfo.height ? { autoSquare: true } : readCoverCrop(dataDir, id)) : null } : null;

    let videoInfo = null;
    if (videoPlatforms.length) {
      const state = getVideoState(episode);
      const videoPath = path.join(episode.dir, 'video.mp4');
      if (!state.exists || !fs.existsSync(videoPath)) add('error', 'VIDEO_MISSING', '视频平台需要先生成 720p 或 1080p 视频版。', 'video');
      else if (!state.fresh) {
        const reasons = (state.staleReasons || []).map((reason) => ({ audio: '音频', cover: '主封面', metadata: '生成记录' }[reason] || reason)).join('、') || '来源文件已变化';
        add('error', 'VIDEO_STALE', `视频版已过期（${reasons}），请重新生成。`, 'video');
      } else {
        const stat = fs.statSync(videoPath);
        const actual = state.metadata?.actual || {};
        const actualDuration = Number(actual.durationSec);
        if (!Number.isFinite(durationSec) && Number.isFinite(actualDuration)) durationSec = actualDuration;
        videoInfo = {
          sizeBytes: stat.size,
          width: Number(actual.width) || null,
          height: Number(actual.height) || null,
          durationSec: Number.isFinite(actualDuration) ? actualDuration : null,
          totalBitrateBps: Number.isFinite(Number(actual.totalBitrateBps)) ? Number(actual.totalBitrateBps) : null,
          generatedAt: state.metadata?.generatedAt || null,
        };
        if (!isSupportedVideoSize(videoInfo.width, videoInfo.height)) add('error', 'VIDEO_DIMENSIONS', `视频版必须是 1280×720 或 1920×1080，当前 ${videoInfo.width || '?'}×${videoInfo.height || '?'}。`, 'video');
        add('info', 'VIDEO', `视频版：${videoInfo.width || '?'}×${videoInfo.height || '?'}，${formatDuration(videoInfo.durationSec)}，${humanBytes(stat.size)}。`);
      }
    }

    if (isNonEmptyString(episode.description)) validateTimepoints(episode.description, durationSec, add);

    const modes = show.validation?.publish_modes || ['draft_then_confirm', 'immediate', 'scheduled'];
    const privacyValues = show.validation?.privacy_values || ['public', 'private'];
    if (!modes.includes(meta.publish_mode)) add('error', 'PUBLISH_MODE', '发布方式配置无效。', 'publish_mode');
    if (!privacyValues.includes(meta.privacy)) add('error', 'PRIVACY', '可见范围配置无效。', 'privacy');
    if (typeof meta.ai_generated !== 'boolean') add('error', 'AI_FLAG', 'AI 生成内容标记必须是 true 或 false。', 'ai_generated');
    if (meta.publish_mode === 'scheduled') {
      if (!isNonEmptyString(meta.publish_at) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(meta.publish_at)) {
        add('error', 'PUBLISH_AT_REQUIRED', '定时发布需要带时区的日期时间。', 'publish_at');
      } else {
        const ts = Date.parse(meta.publish_at);
        if (!Number.isFinite(ts)) add('error', 'PUBLISH_AT_INVALID', '定时发布时间无效。', 'publish_at');
        else if (ts <= Date.now()) add('error', 'PUBLISH_AT_PAST', '定时发布时间已经过去。', 'publish_at');
        else if (ts - Date.now() < 30 * 60 * 1000) add('warning', 'PUBLISH_AT_SOON', '发布时间不足 30 分钟，平台可能无法按时处理。', 'publish_at');
      }
    } else if (meta.publish_at != null) add('warning', 'PUBLISH_AT_IGNORED', '当前不是定时发布，publish_at 会被忽略。', 'publish_at');

    for (const platform of selected) {
      const status = episode.state?.platforms?.[platform]?.status;
      if (status && !['not_started', 'none', 'skipped'].includes(status)) {
        add('warning', 'EXISTING_STATE', `${platform} 已有状态“${status}”，发布前会检查重名，避免重复创建。`, `state.${platform}`);
      }
    }

    return finish(issues, id, { episode, show, audioInfo, videoInfo, coverInfo, coverHash, durationSec }, options);
  } catch (err) {
    add('error', 'VALIDATION_FATAL', `校验失败：${err.message}`);
    return finish(issues, id, null, options);
  }
}

function finish(issues, id, context, options) {
  const errors = issues.filter((item) => item.level === 'error');
  const warnings = issues.filter((item) => item.level === 'warning');
  const infos = issues.filter((item) => item.level === 'info');
  const ok = errors.length === 0 && (!options.strict || warnings.length === 0);
  return {
    ok,
    strict: Boolean(options.strict),
    episodeId: id,
    title: context?.episode?.meta?.title || null,
    counts: { errors: errors.length, warnings: warnings.length, infos: infos.length },
    issues,
    media: { audio: context?.audioInfo || null, video: context?.videoInfo || null, cover: context?.coverInfo || null },
    coverSha256: context?.coverHash || '',
  };
}
