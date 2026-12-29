import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_META } from '../src/adapters/index.mjs';
import { assertNotLogin, setFileInput } from '../src/adapters/video-common.mjs';
import { JobManager } from '../src/jobs.mjs';
import { chooseBilibiliCollectionCandidate, chooseExactTopicCandidate } from '../src/adapters/bilibili.mjs';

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
    for (const name of ['audio.wav', 'cover.jpg', 'cover-square.jpg', 'video.mp4']) {
      fs.writeFileSync(path.join(episodeDir, name), 'x');
    }
    const manager = new JobManager({ dataDir, browser: {} });
    const episode = {
      dir: episodeDir,
      meta: { audio: 'audio.wav', cover: 'cover.jpg', cover_square: 'cover-square.jpg' },
    };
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
  await assert.rejects(
    () => assertNotLogin(page, 'bilibili', '需要登录'),
    (err) => err.code === 'LOGIN_REQUIRED',
  );
});

test('image file selection never falls back to a video input', async () => {
  let expression = '';
  const page = {
    waitFor: async (value) => { expression = value; return { accept: '', multiple: false }; },
    setFile: async () => {},
  };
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

test('bilibili topic selection only accepts an exact normalized topic', () => {
  const candidates = [
    { index: 0, text: '#游戏#', role: 'option', tag: 'div', className: 'topic-option' },
    { index: 1, text: '游戏杂谈', role: 'option', tag: 'div', className: 'topic-option' },
  ];
  const selected = chooseExactTopicCandidate(candidates, '游戏');
  assert.equal(selected.status, 'selected');
  assert.equal(selected.candidate.index, 0);
  assert.equal(chooseExactTopicCandidate(candidates, '游').status, 'not_found');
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
