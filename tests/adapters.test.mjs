import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_META } from '../src/adapters/index.mjs';
import { assertNotLogin, setFileInput } from '../src/adapters/video-common.mjs';
import { JobManager } from '../src/jobs.mjs';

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
