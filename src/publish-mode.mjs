import { AdapterError } from './adapters/common.mjs';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const SCHEDULE_RULES = Object.freeze({
  xiaoyuzhou: { minLeadMs: 0, maxLeadMs: null, minuteStep: 1, secondsSupported: false },
  ximalaya: { minLeadMs: 2 * HOUR, maxLeadMs: null, minuteStep: 1, secondsSupported: true },
  netease: { minLeadMs: 0, maxLeadMs: null, minuteStep: 1, secondsSupported: false },
  bilibili: { minLeadMs: 5 * MINUTE, maxLeadMs: 15 * DAY, minuteStep: 5, secondsSupported: false },
});

export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function localScheduleParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid schedule date.');
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: date.getSeconds(),
    date: `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
    timeWithSeconds: `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  };
}

export function formatLocalSchedule(value) {
  const parts = localScheduleParts(value);
  return `${parts.date} ${parts.timeWithSeconds}`;
}

export function resolvePublishPlan(platform, meta, { now = Date.now() } = {}) {
  const publishMode = String(meta?.publish_mode || 'draft_then_confirm');
  if (!['draft_then_confirm', 'immediate', 'scheduled'].includes(publishMode)) {
    throw new AdapterError('PUBLISH_MODE_INVALID', `不支持的发布方式：${publishMode}`, { publishMode });
  }
  if (publishMode !== 'scheduled') {
    return { mode: publishMode, scheduled: false, date: null, parts: null, scheduledAt: null };
  }

  const raw = String(meta?.publish_at || '').trim();
  if (!raw) throw new AdapterError('PUBLISH_AT_REQUIRED', '定时发布缺少发布时间。');
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) throw new AdapterError('PUBLISH_AT_INVALID', '定时发布时间格式无效。', { publishAt: raw });
  if (timestamp <= now) throw new AdapterError('PUBLISH_AT_PAST', '定时发布时间已经过去，请选择未来时间。', { publishAt: raw });

  const rule = SCHEDULE_RULES[platform] || {};
  const date = new Date(timestamp);
  const parts = localScheduleParts(date);
  if (rule.minLeadMs && timestamp < now + rule.minLeadMs) {
    const minutes = Math.ceil(rule.minLeadMs / MINUTE);
    throw new AdapterError('SCHEDULE_TOO_SOON', `${platform} 的最早定时时间必须晚于当前至少 ${minutes} 分钟。`, { publishAt: raw, minLeadMs: rule.minLeadMs });
  }
  if (rule.maxLeadMs && timestamp > now + rule.maxLeadMs) {
    const days = Math.floor(rule.maxLeadMs / DAY);
    throw new AdapterError('SCHEDULE_TOO_FAR', `${platform} 最晚只能设置到当前 ${days} 天以内。`, { publishAt: raw, maxLeadMs: rule.maxLeadMs });
  }
  if (rule.minuteStep && parts.minute % rule.minuteStep !== 0) {
    throw new AdapterError('SCHEDULE_GRANULARITY', `${platform} 的定时分钟必须是 ${rule.minuteStep} 的倍数。`, { publishAt: raw, minuteStep: rule.minuteStep });
  }
  if (rule.secondsSupported === false && (parts.second !== 0 || date.getMilliseconds() !== 0)) {
    throw new AdapterError('SCHEDULE_GRANULARITY', `${platform} 的定时时间只能精确到分钟，请把秒和毫秒设为 00。`, { publishAt: raw });
  }
  return { mode: publishMode, scheduled: true, date, parts, scheduledAt: date.toISOString() };
}

export function assertSupportedPublishOptions(platform, meta) {
  if (platform === 'xiaoyuzhou' && meta?.privacy === 'private') {
    throw new AdapterError('UNSUPPORTED_OPTION', '小宇宙创建页没有可自动设置的私密选项，请改为公开后重试。');
  }
  if (platform === 'ximalaya' && meta?.privacy === 'private') {
    throw new AdapterError('UNSUPPORTED_OPTION', '喜马拉雅上传表单没有可自动设置的私密选项，请改为公开后重试。');
  }
  if (platform === 'bilibili' && meta?.privacy === 'private') {
    throw new AdapterError('UNSUPPORTED_OPTION', 'Bilibili 的私密可见性尚未接入自动设置，请改为公开后重试。');
  }
}
