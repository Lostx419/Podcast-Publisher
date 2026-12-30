import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_VIDEO_RESOLUTION,
  VIDEO_PROFILES,
  VIDEO_PROFILE,
  buildFfmpegArgs,
  buildVideoSourceRecord,
  detectMediaTools,
  getVideoState,
  isSupportedVideoSize,
  normalizeVideoResolution,
  probeVideo,
  renderVideo,
  videoProfileFor,
} from '../src/video.mjs';

function wavBuffer(seconds = 1, sampleRate = 44100) {
  const samples = Math.floor(sampleRate * seconds);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return buffer;
}

function bmpBuffer(width, height) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelSize = rowSize * height;
  const buffer = Buffer.alloc(54 + pixelSize);
  buffer.write('BM', 0, 'ascii');
  buffer.writeUInt32LE(54 + pixelSize, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(height, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(pixelSize, 34);
  for (let offset = 54; offset < buffer.length; offset += 3) {
    buffer[offset] = 34;
    buffer[offset + 1] = 82;
    buffer[offset + 2] = 190;
  }
  return buffer;
}

test('FFmpeg arguments match the default 720p video profile', () => {
  const args = buildFfmpegArgs({ coverPath: 'cover.jpg', audioPath: 'audio.wav', outputPath: 'video.mp4' });
  assert.equal(VIDEO_PROFILE.width, 1280);
  assert.equal(VIDEO_PROFILE.height, 720);
  assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
  assert.equal(args[args.indexOf('-preset') + 1], 'veryfast');
  assert.equal(args[args.indexOf('-tune') + 1], 'stillimage');
  assert.equal(args[args.indexOf('-crf') + 1], '30');
  assert.equal(args[args.indexOf('-maxrate') + 1], '500k');
  assert.equal(args[args.indexOf('-pix_fmt') + 1], 'yuv420p');
  assert.equal(args[args.indexOf('-r') + 1], '30');
  assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
  assert.equal(args[args.indexOf('-b:a') + 1], '128k');
  assert.equal(args[args.indexOf('-movflags') + 1], '+faststart');
  assert.match(args[args.indexOf('-vf') + 1], /scale=1280:720/);
  assert.equal(args.at(-1), 'video.mp4');
});

test('1080p profile renders 1920x1080 and resolution names are normalized', () => {
  assert.equal(DEFAULT_VIDEO_RESOLUTION, '720p');
  assert.equal(VIDEO_PROFILE, VIDEO_PROFILES['720p']);
  assert.equal(normalizeVideoResolution(undefined), '720p');
  assert.equal(normalizeVideoResolution('720'), '720p');
  assert.equal(normalizeVideoResolution('1080'), '1080p');
  assert.equal(normalizeVideoResolution('1080p'), '1080p');
  assert.equal(normalizeVideoResolution('4k'), null);
  assert.equal(isSupportedVideoSize(1280, 720), true);
  assert.equal(isSupportedVideoSize(1920, 1080), true);
  assert.equal(isSupportedVideoSize(3840, 2160), false);

  const args = buildFfmpegArgs({ coverPath: 'cover.jpg', audioPath: 'audio.wav', outputPath: 'video.mp4', resolution: '1080p' });
  assert.match(args[args.indexOf('-vf') + 1], /scale=1920:1080/);
  assert.equal(args[args.indexOf('-level') + 1], '4.0');
  assert.equal(args[args.indexOf('-maxrate') + 1], '1000k');
  assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
  assert.equal(args[args.indexOf('-b:a') + 1], '128k');
  assert.equal(videoProfileFor('1080p').width, 1920);
  assert.equal(videoProfileFor('invalid').width, 1280);
});

test('video freshness compares source fingerprints without rehashing full media', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-video-state-'));
  try {
    const audioPath = path.join(dir, 'audio.wav');
    const coverPath = path.join(dir, 'cover.bmp');
    fs.writeFileSync(audioPath, wavBuffer(0.1, 8000));
    fs.writeFileSync(coverPath, bmpBuffer(64, 36));
    const sourceAudio = await buildVideoSourceRecord(audioPath);
    const sourceCover = await buildVideoSourceRecord(coverPath);
    fs.writeFileSync(path.join(dir, 'video.mp4'), Buffer.from('fake-video'));
    fs.writeFileSync(path.join(dir, 'video.json'), JSON.stringify({ version: 1, sourceAudio, sourceCover }));
    const episode = { dir, meta: { audio: 'audio.wav', cover: 'cover.bmp' } };

    let state = getVideoState(episode);
    assert.equal(state.exists, true);
    assert.equal(state.fresh, true);
    assert.deepEqual(state.staleReasons, []);

    fs.appendFileSync(audioPath, Buffer.from([0]));
    state = getVideoState(episode);
    assert.equal(state.fresh, false);
    assert.deepEqual(state.staleReasons, ['audio']);

    fs.appendFileSync(coverPath, Buffer.from([0]));
    state = getVideoState(episode);
    assert.deepEqual(state.staleReasons, ['audio', 'cover']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('probeVideo keeps the requested resolution when ffprobe is unavailable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-video-fallback-'));
  try {
    const videoPath = path.join(dir, 'video.mp4');
    fs.writeFileSync(videoPath, Buffer.from('fake-video'));
    const tools = {
      ffmpeg: { available: false, command: 'ffmpeg', version: '' },
      ffprobe: { available: false, command: 'ffprobe', version: '' },
    };
    const info = probeVideo(videoPath, { durationSec: 1, width: 1920, height: 1080 }, tools);
    assert.equal(info.width, 1920);
    assert.equal(info.height, 1080);
    assert.equal(info.durationSec, 1);
    assert.equal(info.probeSource, 'fallback');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const mediaTools = detectMediaTools();
test('real FFmpeg render creates a 1280x720 H.264/AAC MP4', { skip: !mediaTools.ffmpeg.available }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-video-render-'));
  try {
    const audioPath = path.join(dir, 'audio.wav');
    const coverPath = path.join(dir, 'cover.bmp');
    const outputPath = path.join(dir, 'video.mp4');
    const tempPath = path.join(dir, 'video.rendering.mp4');
    fs.writeFileSync(audioPath, wavBuffer(1));
    fs.writeFileSync(coverPath, bmpBuffer(64, 36));
    const progress = [];
    const result = await renderVideo({
      audioPath,
      coverPath,
      outputPath,
      tempPath,
      durationSec: 1,
      onProgress: (value) => progress.push(value),
    });
    assert.equal(result.outputPath, outputPath);
    assert.ok(result.sizeBytes > 0);
    assert.ok(fs.existsSync(outputPath));
    assert.equal(progress.at(-1).percent, 100);
    const info = probeVideo(outputPath, { durationSec: 1 });
    assert.equal(info.width, 1280);
    assert.equal(info.height, 720);
    assert.equal(info.pixelFormat, 'yuv420p');
    assert.ok(info.durationSec >= 0.8 && info.durationSec <= 1.3, `duration=${info.durationSec}`);
    if (mediaTools.ffprobe.available) {
      assert.equal(info.videoCodec, 'h264');
      assert.equal(info.audioCodec, 'aac');
      assert.equal(info.probeSource, 'ffprobe');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('real FFmpeg render creates a 1920x1080 H.264/AAC MP4', { skip: !mediaTools.ffmpeg.available }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-video-render-1080-'));
  try {
    const audioPath = path.join(dir, 'audio.wav');
    const coverPath = path.join(dir, 'cover.bmp');
    const outputPath = path.join(dir, 'video.mp4');
    const tempPath = path.join(dir, 'video.rendering.mp4');
    fs.writeFileSync(audioPath, wavBuffer(1));
    fs.writeFileSync(coverPath, bmpBuffer(64, 36));
    const result = await renderVideo({
      audioPath,
      coverPath,
      outputPath,
      tempPath,
      durationSec: 1,
      resolution: '1080p',
    });
    assert.equal(result.outputPath, outputPath);
    assert.ok(result.sizeBytes > 0);
    const info = probeVideo(outputPath, { durationSec: 1 });
    assert.equal(info.width, 1920);
    assert.equal(info.height, 1080);
    assert.equal(info.pixelFormat, 'yuv420p');
    assert.ok(info.durationSec >= 0.8 && info.durationSec <= 1.3, `duration=${info.durationSec}`);
    if (mediaTools.ffprobe.available) {
      assert.equal(info.videoCodec, 'h264');
      assert.equal(info.audioCodec, 'aac');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
