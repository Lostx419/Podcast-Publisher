import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDataDirs } from '../src/paths.mjs';
import { logEvent, readRecentEvents } from '../src/logs.mjs';

test('log events redact tokens, contact data, and local paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-log-'));
  try {
    ensureDataDirs(dir);
    logEvent(dir, {
      level: 'error',
      scope: 'test',
      message: `token=verysecret https://example.com/a?code=abc123 ${dir} user@example.com 13800138000`,
      data: { cookie: 'sid=secret', path: path.join(dir, 'episodes', '1') },
    });
    const line = JSON.stringify(readRecentEvents(dir));
    assert.ok(!line.includes('verysecret'));
    assert.ok(!line.includes('abc123'));
    assert.ok(!line.includes('sid=secret'));
    assert.ok(!line.includes('user@example.com'));
    assert.ok(!line.includes('13800138000'));
    assert.ok(!line.includes(dir.replace(/\\/g, '\\\\')));
    assert.match(line, /<redacted>/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
