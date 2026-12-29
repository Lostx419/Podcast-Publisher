import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BrowserManager } from './browser.mjs';
import { getAdapter } from './adapters/index.mjs';
import { validateEpisode } from './validation.mjs';
import { loadShow, platformKind, readEpisode, readState, updatePlatformState } from './store.mjs';
import { logEvent, captureFailureScreenshot } from './logs.mjs';

function resolveEpisodePath(episodeDir, value) {
  if (!value) return null;
  return path.isAbsolute(value) ? value : path.resolve(episodeDir, value);
}

export class JobManager {
  constructor({ dataDir, browser = null, headless = false }) {
    this.dataDir = dataDir;
    this.browser = browser || new BrowserManager(dataDir, { headless });
    this.jobs = new Map();
    this.activeJobId = null;
    this.jobsDir = path.join(dataDir, 'logs', 'jobs');
    fs.mkdirSync(this.jobsDir, { recursive: true });
  }

  async start({ episodeId, action, platforms, confirmation }) {
    if (this.activeJobId) {
      const active = this.get(this.activeJobId);
      if (active && ['queued', 'running'].includes(active.status)) throw new Error('已有发布任务正在运行，请等待完成。');
      this.activeJobId = null;
    }
    if (!['prepare', 'publish'].includes(action)) throw new Error('action 必须是 prepare 或 publish。');
    if (action === 'publish' && String(confirmation || '') !== String(episodeId)) {
      throw new Error('正式发布需要输入节目编号确认。');
    }
    const episode = readEpisode(this.dataDir, episodeId);
    if (!episode) throw new Error(`找不到第 ${episodeId} 期节目。`);
    const show = loadShow(this.dataDir);
    const selected = Array.isArray(platforms) && platforms.length ? [...new Set(platforms)] : [...new Set(episode.meta.platforms || [])];
    if (!selected.length) throw new Error('请至少选择一个平台。');
    for (const platform of selected) {
      if (!show.platforms?.[platform]?.enabled) throw new Error(`平台 ${platform} 未启用。`);
    }
    const validation = validateEpisode(this.dataDir, episodeId, { platforms: selected });
    if (!validation.ok) {
      const error = new Error('节目尚未通过检查，不能开始浏览器任务。');
      error.code = 'VALIDATION_FAILED';
      error.validation = validation;
      throw error;
    }
    const job = {
      id: crypto.randomUUID(),
      episodeId: String(episodeId),
      action,
      platforms: selected,
      status: 'queued',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentPlatform: null,
      steps: [],
      result: {},
      error: null,
    };
    this.jobs.set(job.id, job);
    this.persist(job);
    this.activeJobId = job.id;
    logEvent(this.dataDir, { level: 'info', scope: 'job', message: `Job queued (${action})`, episodeId, jobId: job.id, platforms: selected });
    setImmediate(() => this.run(job, episode, show).catch((err) => this.finishWithUnexpectedError(job, err)));
    return job;
  }

  async run(job, episode, show) {
    job.status = 'running';
    job.updatedAt = new Date().toISOString();
    this.persist(job);
    const files = this.resolveFiles(episode, job.platforms);
    const stateBefore = readState(this.dataDir, episode.id);
    let successCount = 0;
    let failureCount = 0;

    for (const platform of job.platforms) {
      job.currentPlatform = platform;
      job.updatedAt = new Date().toISOString();
      const step = {
        platform,
        action: job.action,
        status: 'running',
        startedAt: new Date().toISOString(),
        message: '',
        warnings: [],
      };
      job.steps.push(step);
      this.persist(job);

      const previousStatus = stateBefore.platforms?.[platform]?.status;
      if (job.action === 'publish' && ['submitted', 'submitted_unverified', 'scheduled', 'scheduled_unverified', 'published', 'under_review'].includes(previousStatus)) {
        step.status = 'failed';
        step.error = `该平台已记录状态“${previousStatus}”，为避免重复创建已停止。请先在平台确认或清理旧记录。`;
        step.code = 'ALREADY_SUBMITTED';
        failureCount++;
        updatePlatformState(this.dataDir, episode.id, platform, { status: 'blocked_duplicate', message: step.error, job_id: job.id });
        this.log(job, 'error', platform, step.error);
        continue;
      }

      updatePlatformState(this.dataDir, episode.id, platform, {
        status: job.action === 'publish' ? 'publishing' : 'preparing',
        message: job.action === 'publish' ? '正在准备并提交' : '正在检查并准备',
        job_id: job.id,
      });

      let attachedPage = null;
      const ctx = {
        browser: this.browser,
        dataDir: this.dataDir,
        episode,
        show,
        files,
        platform,
        action: job.action,
        attachPage: (page) => { attachedPage = page; },
        findPage: (pattern) => this.browser.findPage(pattern),
        log: (level, message, data = {}) => this.log(job, level, platform, message, data),
      };

      try {
        const adapter = getAdapter(platform);
        this.log(job, 'info', platform, job.action === 'publish' ? '开始准备并正式发布' : '开始准备（不会正式提交）');
        const result = job.action === 'publish' ? await adapter.publish(ctx) : await adapter.prepare(ctx);
        step.status = 'completed';
        step.message = result.message || '';
        step.warnings = Array.isArray(result.warnings) ? result.warnings : [];
        step.finishedAt = new Date().toISOString();
        successCount++;
        job.result[platform] = { ...result, status: result.status || (job.action === 'publish' ? 'submitted' : 'prepared') };
        updatePlatformState(this.dataDir, episode.id, platform, {
          status: result.status || (job.action === 'publish' ? 'submitted' : 'prepared'),
          code: null,
          message: result.message || '',
          warnings: step.warnings,
          page_id: result.pageId || null,
          external_id: result.videoId || null,
          url: result.url || null,
          job_id: job.id,
        });
        this.log(job, 'info', platform, result.message || '步骤完成', { status: result.status });
      } catch (err) {
        failureCount++;
        const code = err.code || 'ADAPTER_ERROR';
        step.status = 'failed';
        step.code = code;
        step.error = err.message || String(err);
        step.details = err.details || null;
        step.finishedAt = new Date().toISOString();
        job.result[platform] = { status: 'failed', code, message: step.error };
        updatePlatformState(this.dataDir, episode.id, platform, {
          status: 'failed',
          code,
          message: step.error,
          job_id: job.id,
        });
        this.log(job, 'error', platform, `${code}: ${step.error}`, err.details || {});
        if (attachedPage) {
          try {
            const shot = await this.browser.captureScreenshot(attachedPage);
            if (shot) captureFailureScreenshot(this.dataDir, episode.id, job.id, shot);
          } catch {}
        }
      }
      job.updatedAt = new Date().toISOString();
      this.persist(job);
    }

    job.currentPlatform = null;
    job.status = failureCount === 0 ? 'completed' : successCount ? 'partial' : 'failed';
    job.updatedAt = new Date().toISOString();
    this.persist(job);
    this.log(job, job.status === 'completed' ? 'info' : 'error', null, `任务结束：${job.status}`);
    if (this.activeJobId === job.id) this.activeJobId = null;
  }

  resolveFiles(episode, platforms = []) {
    const kinds = new Set(platforms.map((platform) => platformKind(platform)));
    const needsAudio = kinds.has('audio');
    const needsVideo = kinds.has('video');
    const files = {};
    const requireFile = (name, file) => {
      if (!file || !fs.existsSync(file)) throw new Error(`缺少 ${name} 文件，无法启动任务。`);
      files[name] = file;
    };
    if (needsAudio || needsVideo) requireFile('cover', resolveEpisodePath(episode.dir, episode.meta.cover));
    if (needsAudio) {
      requireFile('audio', resolveEpisodePath(episode.dir, episode.meta.audio));
      let squareCover = resolveEpisodePath(episode.dir, episode.meta.cover_square);
      if (!squareCover && files.cover) squareCover = files.cover;
      requireFile('squareCover', squareCover);
    }
    if (needsVideo) requireFile('video', path.join(episode.dir, 'video.mp4'));
    return files;
  }

  log(job, level, platform, message, data = {}) {
    const event = logEvent(this.dataDir, { level, scope: 'job', message, episodeId: job.episodeId, jobId: job.id, platform, data });
    job.updatedAt = new Date().toISOString();
    this.persist(job);
    return event;
  }

  finishWithUnexpectedError(job, err) {
    job.status = 'failed';
    job.error = err.message || String(err);
    job.updatedAt = new Date().toISOString();
    this.persist(job);
    this.log(job, 'error', job.currentPlatform, `任务异常：${job.error}`);
    if (this.activeJobId === job.id) this.activeJobId = null;
  }

  persist(job) {
    try { fs.writeFileSync(path.join(this.jobsDir, `${job.id}.json`), JSON.stringify(job, null, 2) + '\n', 'utf8'); }
    catch {}
  }

  get(id) {
    if (this.jobs.has(id)) return this.jobs.get(id);
    const file = path.join(this.jobsDir, `${id}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      const job = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.jobs.set(id, job);
      return job;
    } catch { return null; }
  }

  list(episodeId = null) {
    const items = new Map();
    for (const name of fs.existsSync(this.jobsDir) ? fs.readdirSync(this.jobsDir) : []) {
      if (!name.endsWith('.json')) continue;
      const job = this.get(name.slice(0, -5));
      if (job) items.set(job.id, job);
    }
    for (const [id, job] of this.jobs) items.set(id, job);
    return [...items.values()]
      .filter((job) => !episodeId || String(job.episodeId) === String(episodeId))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 30);
  }
}

