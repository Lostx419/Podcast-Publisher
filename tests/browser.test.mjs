import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager } from '../src/browser.mjs';

class FakeWebSocket {
  constructor(url, { responsive = true } = {}) {
    this.url = url;
    this.responsive = responsive;
    this.readyState = 0;
    this.listeners = new Map();
    this.closed = false;
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit('open', {});
    });
  }

  addEventListener(type, callback, options = {}) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push({ callback, once: Boolean(options.once) });
  }

  removeEventListener(type, callback) {
    const items = this.listeners.get(type) || [];
    this.listeners.set(type, items.filter((item) => item.callback !== callback));
  }

  emit(type, event) {
    for (const item of [...(this.listeners.get(type) || [])]) {
      if (item.once) this.removeEventListener(type, item.callback);
      item.callback(event);
    }
  }

  send(payload) {
    if (!this.responsive) return;
    const message = JSON.parse(payload);
    queueMicrotask(() => this.emit('message', { data: JSON.stringify({ id: message.id, result: {} }) }));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit('close', {});
  }
}

test('openPage replaces an unresponsive matching browser tab', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-browser-'));
  const targets = [{ id: 'frozen', type: 'page', url: 'https://example.com/page', webSocketDebuggerUrl: 'ws://fake/frozen' }];
  const closed = [];
  const created = [];
  const sockets = new Map();
  const manager = new BrowserManager(dataDir, {
    handshakeTimeoutMs: 30,
    commandTimeoutMs: 120,
    listPages: async () => targets,
    createPage: async (port, url) => {
      const target = { id: 'fresh', type: 'page', url, webSocketDebuggerUrl: 'ws://fake/fresh' };
      targets.push(target);
      created.push(target);
      return target;
    },
    closePage: async (port, id) => {
      closed.push(id);
      const index = targets.findIndex((item) => item.id === id);
      if (index >= 0) targets.splice(index, 1);
      return true;
    },
    createWebSocket: (url) => {
      const socket = new FakeWebSocket(url, { responsive: !url.endsWith('/frozen') });
      sockets.set(url, socket);
      return socket;
    },
  });
  manager.ensureRunning = async () => ({ running: true, port: 9222 });
  try {
    const session = await manager.openPage('https://example.com/page', /example\.com/);
    assert.equal(session.id, 'fresh');
    assert.deepEqual(closed, ['frozen']);
    assert.equal(created.length, 1);
    assert.equal(sockets.get('ws://fake/frozen').closed, true);
    await session.closeConnection();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('findPage reports an unresponsive tab with a recoverable error code', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-browser-'));
  const target = { id: 'frozen', type: 'page', url: 'https://example.com/page', webSocketDebuggerUrl: 'ws://fake/frozen' };
  let socket;
  const manager = new BrowserManager(dataDir, {
    handshakeTimeoutMs: 30,
    commandTimeoutMs: 120,
    listPages: async () => [target],
    createWebSocket: (url) => {
      socket = new FakeWebSocket(url, { responsive: false });
      return socket;
    },
  });
  manager.status = async () => ({ running: true, port: 9222 });
  try {
    await assert.rejects(
      () => manager.findPage(/example\.com/),
      (err) => err.code === 'BROWSER_PAGE_UNRESPONSIVE' && /重新准备/.test(err.message),
    );
    assert.equal(socket.closed, true);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});