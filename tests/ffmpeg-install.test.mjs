import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  ffmpegBinDir,
  ffmpegInstallPlans,
  ffmpegToolsDir,
  installFfmpegPortable,
  isFfmpegAutoInstallSupported,
  managedFfmpegPath,
  readManagedFfmpegInfo,
} from '../src/ffmpeg-install.mjs';
import { detectMediaTools } from '../src/video.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pp-ffmpeg-'));
}

test('FFmpeg auto install targets the user data directory without touching system paths', () => {
  const dataDir = tempDir();
  try {
    assert.equal(isFfmpegAutoInstallSupported(), process.platform === 'win32');
    const expectedSuffix = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const expected = path.join(dataDir, 'tools', 'ffmpeg', 'bin', expectedSuffix);
    assert.equal(ffmpegToolsDir(dataDir), path.join(dataDir, 'tools', 'ffmpeg'));
    assert.equal(ffmpegBinDir(dataDir), path.join(dataDir, 'tools', 'ffmpeg', 'bin'));
    assert.equal(managedFfmpegPath(dataDir), expected);
    assert.equal(managedFfmpegPath(dataDir, 'ffprobe'), path.join(dataDir, 'tools', 'ffmpeg', 'bin', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('FFmpeg install plans prefer the fast mirror and keep official fallbacks', () => {
  const previous = process.env.PODCAST_PUBLISHER_FFMPEG_URL;
  try {
    delete process.env.PODCAST_PUBLISHER_FFMPEG_URL;
    const plans = ffmpegInstallPlans();
    if (process.platform === 'win32') {
      assert.equal(plans[0].id, 'npmmirror');
      assert.equal(plans[0].artifacts.length, 2);
      assert.match(plans[0].artifacts[0].url, /registry\.npmmirror\.com.*win32-x64.*\.tgz/);
      assert.match(plans[0].artifacts[1].url, /registry\.npmmirror\.com.*ffprobe.*\.tgz/);
      assert.deepEqual(plans.map((plan) => plan.id), ['npmmirror', 'github', 'gyan']);
      assert.match(plans[1].artifacts[0].url, /github\.com\/BtbN\/FFmpeg-Builds/);
      assert.match(plans[2].artifacts[0].url, /gyan\.dev/);
    } else {
      assert.deepEqual(plans, []);
    }

    process.env.PODCAST_PUBLISHER_FFMPEG_URL = 'https://mirror.example.test/ffmpeg.zip';
    const custom = ffmpegInstallPlans();
    assert.equal(custom[0].id, 'custom');
    assert.equal(custom[0].artifacts[0].url, 'https://mirror.example.test/ffmpeg.zip');
    if (process.platform === 'win32') assert.equal(custom.length, 4);
    else assert.equal(custom.length, 1);
  } finally {
    if (previous == null) delete process.env.PODCAST_PUBLISHER_FFMPEG_URL;
    else process.env.PODCAST_PUBLISHER_FFMPEG_URL = previous;
  }
});

test('readManagedFfmpegInfo is tolerant of missing or broken metadata', () => {
  const dataDir = tempDir();
  try {
    assert.equal(readManagedFfmpegInfo(dataDir), null);
    const dir = ffmpegToolsDir(dataDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'install.json'), '{broken', 'utf8');
    assert.equal(readManagedFfmpegInfo(dataDir), null);
    fs.writeFileSync(path.join(dir, 'install.json'), '\uFEFF{"version":"ffmpeg version test","sourceUrl":"https://example.test/ffmpeg.zip"}', 'utf8');
    assert.deepEqual(readManagedFfmpegInfo(dataDir), { version: 'ffmpeg version test', sourceUrl: 'https://example.test/ffmpeg.zip' });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('detectMediaTools prefers the managed FFmpeg binaries inside the data directory', () => {
  const dataDir = tempDir();
  try {
    fs.mkdirSync(ffmpegBinDir(dataDir), { recursive: true });
    fs.writeFileSync(managedFfmpegPath(dataDir, 'ffmpeg'), 'stub');
    fs.writeFileSync(managedFfmpegPath(dataDir, 'ffprobe'), 'stub');
    const seen = [];
    const tools = detectMediaTools({
      dataDir,
      detectTool: (command) => {
        seen.push(command);
        return { available: true, command, version: 'stub version' };
      },
    });
    assert.equal(tools.ffmpeg.available, true);
    assert.equal(tools.ffmpeg.source, 'managed');
    assert.equal(tools.ffmpeg.command, managedFfmpegPath(dataDir, 'ffmpeg'));
    assert.equal(tools.ffprobe.available, true);
    assert.equal(tools.ffprobe.source, 'managed');
    assert.equal(tools.ffprobe.command, managedFfmpegPath(dataDir, 'ffprobe'));
    assert.deepEqual(seen, [managedFfmpegPath(dataDir, 'ffmpeg'), managedFfmpegPath(dataDir, 'ffprobe')]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('portable FFmpeg install reports failed download sources cleanly', async () => {
  const server = http.createServer((req, res) => {
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const dataDir = tempDir();
  try {
    await assert.rejects(
      () => installFfmpegPortable({
        dataDir,
        plans: [{ id: 'test', artifacts: [{ url: `http://127.0.0.1:${port}/ffmpeg.zip`, kind: 'bundle' }] }],
      }),
      (error) => {
        assert.equal(error.code, 'FFMPEG_INSTALL_FAILED');
        assert.equal(error.details?.attempts?.length, 1);
        assert.equal(error.details.attempts[0].source, 'test');
        assert.match(error.message, /HTTP 404/);
        return true;
      },
    );
    assert.equal(fs.existsSync(managedFfmpegPath(dataDir, 'ffmpeg')), false);
    await assert.rejects(
      () => installFfmpegPortable({ dataDir, plans: [] }),
      (error) => error.code === 'FFMPEG_INSTALL_NO_SOURCE',
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
