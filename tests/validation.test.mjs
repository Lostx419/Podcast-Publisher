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
