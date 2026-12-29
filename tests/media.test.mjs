import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeAudio, readImageDimensions, formatDuration } from '../src/media.mjs';

function wavBuffer(seconds = 1, sampleRate = 8000, channels = 1) {
  const bits = 16;
  const byteRate = sampleRate * channels * bits / 8;
  const dataSize = Math.floor(byteRate * seconds);
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(channels * bits / 8, 32);
  buffer.writeUInt16LE(bits, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

function pngBuffer(width, height) {
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; ihdr[17] = 2; ihdr[18] = 0; ihdr[19] = 0; ihdr[20] = 0;
  const iend = Buffer.from([0,0,0,0,73,69,78,68,174,66,96,130]);
  return Buffer.concat([signature, ihdr, iend]);
}

test('WAV probe reads duration and bitrate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-media-'));
  try {
    const file = path.join(dir, 'sample.wav');
    fs.writeFileSync(file, wavBuffer(1));
    const info = probeAudio(file, null);
    assert.equal(info.codec, 'pcm_s16le');
    assert.equal(info.durationSec, 1);
    assert.equal(info.bitrateBps, 128000);
    assert.match(formatDuration(info.durationSec), /^00:00:01/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('PNG dimensions are parsed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-media-'));
  try {
    const file = path.join(dir, 'cover.png');
    fs.writeFileSync(file, pngBuffer(1920, 1080));
    assert.deepEqual(readImageDimensions(file), { format: 'png', width: 1920, height: 1080 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
