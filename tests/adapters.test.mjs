import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_META } from '../src/adapters/index.mjs';
import { assertNotLogin, setFileInput } from '../src/adapters/video-common.mjs';
import { JobManager } from '../src/jobs.mjs';
import { chooseBilibiliCollectionCandidate, chooseExactTopicCandidate, resolveBilibiliCategory } from '../src/adapters/bilibili.mjs';
import { updatePlatformState } from '../src/store.mjs';
import { assertSupportedPublishOptions, resolvePublishPlan } from '../src/publish-mode.mjs';

test('video platforms expose video metadata', () => {
  assert.equal(PLATFORM_META.bilibili.kind, 'video');
  assert.equal(PLATFORM_META.youtube.kind, 'video');
  assert.equal(PLATFORM_META.ximalaya.kind, 'audio');
});

test('job file routing is split between audio and video platforms', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-job-files-'));
  try {
    const episodeDir = path.join(dataDir, 'episodes', '1');
    fs.mkdirSync(episodeDir, { recursive: true });
    for (const name of ['audio.wav', 'cover.jpg', 'cover-square.jpg', 'video.mp4']) fs.writeFileSync(path.join(episodeDir, name), 'x');
    const manager = new JobManager({ dataDir, browser: {} });
    const episode = { dir: episodeDir, meta: { audio: 'audio.wav', cover: 'cover.jpg', cover_square: 'cover-square.jpg' } };
    const videoFiles = manager.resolveFiles(episode, ['bilibili']);
    assert.equal(videoFiles.video, path.join(episodeDir, 'video.mp4'));
    assert.equal(videoFiles.cover, path.join(episodeDir, 'cover.jpg'));
    assert.ok(!('audio' in videoFiles));
    assert.ok(!('squareCover' in videoFiles));
    const audioFiles = manager.resolveFiles(episode, ['netease']);
    assert.equal(audioFiles.audio, path.join(episodeDir, 'audio.wav'));
    assert.equal(audioFiles.squareCover, path.join(episodeDir, 'cover-square.jpg'));
    assert.ok(!('video' in audioFiles));
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('video adapter rejects login redirects before upload', async () => {
  const page = { evaluate: async () => 'https://passport.bilibili.com/login?gourl=upload' };
  await assert.rejects(() => assertNotLogin(page, 'bilibili', '需要登录'), (err) => err.code === 'LOGIN_REQUIRED');
});

test('image file selection never falls back to a video input', async () => {
  let expression = '';
  const page = { waitFor: async (value) => { expression = value; return { accept: '', multiple: false }; }, setFile: async () => {} };
  await setFileInput(page, { kind: 'image', filePath: 'cover.jpg', label: '封面', required: false, timeoutMs: 1 });
  assert.match(expression, /const strict = true/);
});

test('bilibili collection selection requires a unique exact match', () => {
  const candidates = [
    { index: 0, text: '走神大师', role: 'option', tag: 'div', dataId: '12345', className: 'collection-item' },
    { index: 1, text: '走神大师 第二季', role: 'option', tag: 'div', dataId: '12346', className: 'collection-item' },
    { index: 2, text: '其他合集', role: 'option', tag: 'div', dataId: '99999', className: 'collection-item' },
  ];
  const selected = chooseBilibiliCollectionCandidate(candidates, { id: '12345', name: '走神大师' });
  assert.equal(selected.status, 'selected');
  assert.equal(selected.candidate.dataId, '12345');
  assert.equal(chooseBilibiliCollectionCandidate(candidates, { name: '走神' }).status, 'not_found');
  assert.equal(chooseBilibiliCollectionCandidate([{ index: 9, text: '12345', role: 'option', tag: 'div' }], { id: '12345' }).status, 'not_found');
  assert.equal(chooseBilibiliCollectionCandidate(candidates, { id: '', name: '' }).status, 'skipped');
  const ambiguous = chooseBilibiliCollectionCandidate([
    { index: 0, text: '同名合集', role: 'option', tag: 'div', dataId: '1' },
    { index: 1, text: '同名合集', role: 'option', tag: 'div', dataId: '2' },
  ], { name: '同名合集' });
  assert.equal(ambiguous.status, 'ambiguous');
});

test('bilibili category defaults to the game category with optional overrides', () => {
  assert.equal(resolveBilibiliCategory({}, {}), '游戏');
  assert.equal(resolveBilibiliCategory({}, { defaults: { bilibili_category: '知识' } }), '知识');
  assert.equal(resolveBilibiliCategory({ bilibili_category: ' 游戏 ' }, { defaults: { bilibili_category: '知识' } }), '游戏');
  assert.equal(resolveBilibiliCategory({ bilibili_category: '  ' }, {}), '游戏');
});

test('bilibili topic selection only accepts an exact existing topic', () => {
  const candidates = [
    { index: 0, text: '#游戏#', role: 'option', tag: 'div', className: 'topic-option' },
    { index: 1, text: '游戏杂谈', role: 'option', tag: 'div', className: 'topic-option' },
  ];
  const selected = chooseExactTopicCandidate(candidates, '游戏');
  assert.equal(selected.status, 'selected');
  assert.equal(selected.candidate.index, 0);
  assert.equal(chooseExactTopicCandidate(candidates, '游').status, 'not_found');
  assert.equal(chooseExactTopicCandidate([{ index: 2, text: '走神大师', className: 'topic-card create-card' }], '走神大师').status, 'not_found');
  const preferred = chooseExactTopicCandidate([
    { index: 0, text: '游戏', role: 'option', tag: 'div' },
    { index: 1, text: '游戏', role: '', tag: 'span' },
  ], '游戏');
  assert.equal(preferred.status, 'selected');
  assert.equal(preferred.candidate.index, 0);
  assert.equal(chooseExactTopicCandidate([
    { index: 0, text: '游戏', role: 'option', tag: 'div' },
    { index: 1, text: '游戏', role: 'option', tag: 'div' },
  ], '游戏').status, 'ambiguous');
});

test('publish plans enforce platform schedule windows and granularity', () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z');
  const base = { publish_mode: 'scheduled', publish_at: '2026-12-21T00:00:00.000Z' };
  assert.equal(resolvePublishPlan('xiaoyuzhou', base, { now }).scheduled, true);
  assert.equal(resolvePublishPlan('xiaoyuzhou', { publish_mode: 'immediate' }, { now }).scheduled, false);
  assert.throws(() => resolvePublishPlan('xiaoyuzhou', { publish_mode: 'scheduled', publish_at: '2026-12-19T00:00:00.000Z' }, { now }), (err) => err.code === 'PUBLISH_AT_PAST');
  assert.throws(() => resolvePublishPlan('ximalaya', { publish_mode: 'scheduled', publish_at: '2026-12-20T01:00:00.000Z' }, { now }), (err) => err.code === 'SCHEDULE_TOO_SOON');
  assert.throws(() => resolvePublishPlan('bilibili', { publish_mode: 'scheduled', publish_at: '2027-01-10T00:00:00.000Z' }, { now }), (err) => err.code === 'SCHEDULE_TOO_FAR');
  assert.throws(() => resolvePublishPlan('bilibili', { publish_mode: 'scheduled', publish_at: '2026-12-21T00:03:00.000Z' }, { now }), (err) => err.code === 'SCHEDULE_GRANULARITY');
  assert.throws(() => resolvePublishPlan('xiaoyuzhou', { publish_mode: 'scheduled', publish_at: '2026-12-21T00:00:05.000Z' }, { now }), (err) => err.code === 'SCHEDULE_GRANULARITY');
  assert.throws(() => assertSupportedPublishOptions('xiaoyuzhou', { privacy: 'private' }), (err) => err.code === 'UNSUPPORTED_OPTION');
});

test('scheduled platform state blocks duplicate submission', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-job-duplicate-'));
  try {
    const episodeDir = path.join(dataDir, 'episodes', '1');
    fs.mkdirSync(episodeDir, { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'state'), { recursive: true });
    fs.writeFileSync(path.join(episodeDir, 'cover.jpg'), 'x');
    fs.writeFileSync(path.join(episodeDir, 'video.mp4'), 'x');
    updatePlatformState(dataDir, '1', 'bilibili', { status: 'scheduled' });
    const manager = new JobManager({ dataDir, browser: { captureScreenshot: async () => null } });
    const job = { id: 'test-job', episodeId: '1', action: 'publish', platforms: ['bilibili'], status: 'queued', steps: [], result: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const episode = { id: '1', dir: episodeDir, meta: { cover: 'cover.jpg', platforms: ['bilibili'] } };
    await manager.run(job, episode, {});
    assert.equal(job.status, 'failed');
    assert.equal(job.steps[0].code, 'ALREADY_SUBMITTED');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

