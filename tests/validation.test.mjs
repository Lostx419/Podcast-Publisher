import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDataDirs } from '../src/paths.mjs';
import { createEpisode, saveEpisode, setEpisodeAudio, setEpisodeCover, setEpisodeSquareCover, readEpisode } from '../src/store.mjs';
import { validateEpisode } from '../src/validation.mjs';
import { sha256File } from '../src/media.mjs';

function wavBuffer(seconds = 2, sampleRate = 8000) {
  const dataSize = sampleRate * 2 * seconds;
  const b = Buffer.alloc(44 + dataSize);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + dataSize, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(dataSize, 40);
  return b;
}

function pngBuffer(width, height) {
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); ihdr.write('IHDR', 4, 'ascii'); ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; ihdr[17] = 2;
  const iend = Buffer.from([0,0,0,0,73,69,78,68,174,66,96,130]);
  return Buffer.concat([signature, ihdr, iend]);
}

test('episode can be created, cropped, and validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-validation-'));
  try {
    ensureDataDirs(dir);
    const episode = createEpisode(dir, '101');
    saveEpisode(dir, '101', {
      title: '测试节目',
      description: '第一段简介\n00:00 开场\n00:01 结束',
      platforms: ['xiaoyuzhou', 'ximalaya', 'netease'],
      publish_mode: 'draft_then_confirm',
      privacy: 'public',
      ai_generated: false,
    });
    const audioPath = path.join(episode.dir, 'audio.wav');
    fs.writeFileSync(audioPath, wavBuffer(2));
    setEpisodeAudio(dir, '101', 'audio.wav', { name: 'audio.wav', sizeBytes: fs.statSync(audioPath).size, durationSec: 2 });
    const coverPath = path.join(episode.dir, 'cover.png');
    fs.writeFileSync(coverPath, pngBuffer(1920, 1080));
    setEpisodeCover(dir, '101', 'cover.png', { width: 1920, height: 1080, sha256: sha256File(coverPath) });
    const squarePath = path.join(episode.dir, 'cover-square.jpg');
    fs.writeFileSync(squarePath, pngBuffer(1080, 1080));
    setEpisodeSquareCover(dir, '101', 'cover-square.jpg', { sourceSha256: sha256File(coverPath), cx: 0.5, cy: 0.5, side: 1, imageWidth: 1920, imageHeight: 1080 });
    const result = validateEpisode(dir, '101');
    assert.equal(result.ok, true, JSON.stringify(result.issues, null, 2));
    assert.equal(result.media.audio.durationSec, 2);
    assert.equal(readEpisode(dir, '101').meta.title, '测试节目');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('timeline after audio end is rejected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-validation-'));
  try {
    ensureDataDirs(dir);
    const episode = createEpisode(dir, '102');
    saveEpisode(dir, '102', { title: '测试节目', description: '00:00 开始\n00:05 超时', platforms: ['ximalaya'] });
    const audioPath = path.join(episode.dir, 'audio.wav');
    fs.writeFileSync(audioPath, wavBuffer(2));
    setEpisodeAudio(dir, '102', 'audio.wav', { name: 'audio.wav', sizeBytes: fs.statSync(audioPath).size, durationSec: 2 });
    const coverPath = path.join(episode.dir, 'cover.png');
    fs.writeFileSync(coverPath, pngBuffer(800, 800));
    setEpisodeCover(dir, '102', 'cover.png', { width: 800, height: 800, sha256: sha256File(coverPath) });
    const result = validateEpisode(dir, '102');
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === 'TIMEPOINT_RANGE'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('video platforms require a fresh 720p or 1080p video and do not require a square crop', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-validation-video-'));
  try {
    ensureDataDirs(dir);
    const episode = createEpisode(dir, '103');
    saveEpisode(dir, '103', {
      title: '视频测试节目',
      description: '00:00 开场\n00:01 结束',
      platforms: ['bilibili'],
      publish_mode: 'draft_then_confirm',
      privacy: 'public',
      ai_generated: false,
    });
    const audioPath = path.join(episode.dir, 'audio.wav');
    fs.writeFileSync(audioPath, wavBuffer(2));
    setEpisodeAudio(dir, '103', 'audio.wav', { name: 'audio.wav', sizeBytes: fs.statSync(audioPath).size, durationSec: 2 });
    const coverPath = path.join(episode.dir, 'cover.png');
    fs.writeFileSync(coverPath, pngBuffer(1920, 1080));
    setEpisodeCover(dir, '103', 'cover.png', { width: 1920, height: 1080, sha256: sha256File(coverPath) });
    const videoPath = path.join(episode.dir, 'video.mp4');
    fs.writeFileSync(videoPath, Buffer.from('fake-mp4-for-validation'));
    const audioStat = fs.statSync(audioPath);
    const coverStat = fs.statSync(coverPath);
    const writeVideoMetadata = (width, height) => fs.writeFileSync(path.join(episode.dir, 'video.json'), JSON.stringify({
      version: 1,
      generatedAt: new Date().toISOString(),
      file: 'video.mp4',
      sourceAudio: { sizeBytes: audioStat.size, mtimeMs: Math.trunc(audioStat.mtimeMs) },
      sourceCover: { sizeBytes: coverStat.size, mtimeMs: Math.trunc(coverStat.mtimeMs) },
      actual: { width, height, durationSec: 2, totalBitrateBps: 210000 },
    }, null, 2));

    writeVideoMetadata(1280, 720);
    const result = validateEpisode(dir, '103');
    assert.equal(result.ok, true, JSON.stringify(result.issues, null, 2));
    assert.equal(result.media.video.width, 1280);
    assert.equal(result.media.video.height, 720);
    assert.ok(!result.issues.some((issue) => issue.code === 'COVER_SQUARE_MISSING'));

    writeVideoMetadata(1920, 1080);
    const fullHd = validateEpisode(dir, '103');
    assert.equal(fullHd.ok, true, JSON.stringify(fullHd.issues, null, 2));
    assert.equal(fullHd.media.video.width, 1920);
    assert.equal(fullHd.media.video.height, 1080);

    writeVideoMetadata(640, 360);
    const unsupported = validateEpisode(dir, '103');
    assert.equal(unsupported.ok, false);
    assert.ok(unsupported.issues.some((issue) => issue.code === 'VIDEO_DIMENSIONS' && issue.field === 'video'));

    writeVideoMetadata(1280, 720);
    fs.appendFileSync(coverPath, Buffer.from('changed'));
    const stale = validateEpisode(dir, '103');
    assert.equal(stale.ok, false);
    assert.ok(stale.issues.some((issue) => issue.code === 'VIDEO_STALE' && issue.field === 'video'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('validation can target only the selected platform subset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-validation-subset-'));
  try {
    ensureDataDirs(dir);
    const episode = createEpisode(dir, '104');
    saveEpisode(dir, '104', {
      title: '平台子集测试',
      description: '00:00 开场',
      platforms: ['xiaoyuzhou'],
      publish_mode: 'draft_then_confirm',
      privacy: 'public',
      ai_generated: false,
    });
    const audioPath = path.join(episode.dir, 'audio.wav');
    fs.writeFileSync(audioPath, wavBuffer(2));
    setEpisodeAudio(dir, '104', 'audio.wav', { name: 'audio.wav', sizeBytes: fs.statSync(audioPath).size, durationSec: 2 });
    const coverPath = path.join(episode.dir, 'cover.png');
    fs.writeFileSync(coverPath, pngBuffer(1920, 1080));
    setEpisodeCover(dir, '104', 'cover.png', { width: 1920, height: 1080, sha256: sha256File(coverPath) });
    fs.writeFileSync(path.join(episode.dir, 'video.mp4'), Buffer.from('fake-mp4-for-validation'));
    const audioStat = fs.statSync(audioPath);
    const coverStat = fs.statSync(coverPath);
    fs.writeFileSync(path.join(episode.dir, 'video.json'), JSON.stringify({
      version: 1,
      generatedAt: new Date().toISOString(),
      file: 'video.mp4',
      sourceAudio: { sizeBytes: audioStat.size, mtimeMs: Math.trunc(audioStat.mtimeMs) },
      sourceCover: { sizeBytes: coverStat.size, mtimeMs: Math.trunc(coverStat.mtimeMs) },
      actual: { width: 1280, height: 720, durationSec: 2 },
    }, null, 2));

    const result = validateEpisode(dir, '104', { platforms: ['youtube'] });
    assert.equal(result.ok, true, JSON.stringify(result.issues, null, 2));
    assert.ok(!result.issues.some((issue) => issue.code === 'COVER_SQUARE_MISSING'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scheduled publishing requires a future timestamp with a timezone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-validation-schedule-'));
  try {
    ensureDataDirs(dir);
    const episode = createEpisode(dir, '105');
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    saveEpisode(dir, '105', {
      title: '定时发布测试',
      description: '定时发布简介',
      platforms: ['youtube'],
      publish_mode: 'scheduled',
      publish_at: future,
      privacy: 'public',
      ai_generated: false,
    });
    const audioPath = path.join(episode.dir, 'audio.wav');
    fs.writeFileSync(audioPath, wavBuffer(2));
    setEpisodeAudio(dir, '105', 'audio.wav', { name: 'audio.wav', sizeBytes: fs.statSync(audioPath).size, durationSec: 2 });
    const coverPath = path.join(episode.dir, 'cover.png');
    fs.writeFileSync(coverPath, pngBuffer(1920, 1080));
    setEpisodeCover(dir, '105', 'cover.png', { width: 1920, height: 1080, sha256: sha256File(coverPath) });
    fs.writeFileSync(path.join(episode.dir, 'video.mp4'), Buffer.from('fake-mp4-for-schedule-validation'));
    const audioStat = fs.statSync(audioPath);
    const coverStat = fs.statSync(coverPath);
    fs.writeFileSync(path.join(episode.dir, 'video.json'), JSON.stringify({
      version: 1,
      generatedAt: new Date().toISOString(),
      file: 'video.mp4',
      sourceAudio: { sizeBytes: audioStat.size, mtimeMs: Math.trunc(audioStat.mtimeMs) },
      sourceCover: { sizeBytes: coverStat.size, mtimeMs: Math.trunc(coverStat.mtimeMs) },
      actual: { width: 1280, height: 720, durationSec: 2, totalBitrateBps: 210000 },
    }, null, 2));

    let result = validateEpisode(dir, '105', { platforms: ['youtube'] });
    assert.equal(result.ok, true, JSON.stringify(result.issues, null, 2));

    saveEpisode(dir, '105', { publish_at: null });
    result = validateEpisode(dir, '105', { platforms: ['youtube'] });
    assert.ok(result.issues.some((issue) => issue.code === 'PUBLISH_AT_REQUIRED'));

    saveEpisode(dir, '105', { publish_at: '2020-01-01T00:00:00.000Z' });
    result = validateEpisode(dir, '105', { platforms: ['youtube'] });
    assert.ok(result.issues.some((issue) => issue.code === 'PUBLISH_AT_PAST'));

    saveEpisode(dir, '105', { publish_at: '2030-01-02T00:00:00+08:00' });
    result = validateEpisode(dir, '105', { platforms: ['youtube'] });
    assert.equal(result.ok, true, JSON.stringify(result.issues, null, 2));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
