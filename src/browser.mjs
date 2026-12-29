import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ensureDataDirs } from './paths.mjs';

export function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

export function findBrowserExecutable() {
  const candidates = [];
  if (process.env.PODCAST_PUBLISHER_BROWSER) candidates.push(process.env.PODCAST_PUBLISHER_BROWSER);
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  for (const candidate of candidates) {
    try { if (candidate && fs.existsSync(candidate)) return candidate; } catch {}
  }
  return null;
}

export async function browserVersion(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    const data = await response.json();
    return { browser: data.Browser, protocol: data['Protocol-Version'], websocket: data.webSocketDebuggerUrl };
  } catch { return null; }
}

export async function listPages(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) throw new Error(`Browser list failed: HTTP ${response.status}`);
  return (await response.json()).filter((item) => item.type === 'page');
}

export async function createPage(port, url = 'about:blank') {
  const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Creating browser tab failed: HTTP ${response.status}`);
  return response.json();
}

export async function closePage(port, id) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

class CdpConnection {
  constructor(webSocketUrl, options = {}) {
    this.webSocketUrl = webSocketUrl;
    this.createWebSocket = options.createWebSocket || ((url) => new WebSocket(url));
    this.handshakeTimeoutMs = Number(options.handshakeTimeoutMs) || 8000;
    this.commandTimeoutMs = Number(options.commandTimeoutMs) || 30000;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Set();
    this.contexts = new Map();
    this.events = [];
  }

  isOpen() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  async connect() {
    this.ws = this.createWebSocket(this.webSocketUrl);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out connecting to browser tab.')), this.handshakeTimeoutMs);
        this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
        this.ws.addEventListener('error', (event) => { clearTimeout(timer); reject(new Error(event?.message || 'Browser tab WebSocket error.')); }, { once: true });
      });
      this.ws.addEventListener('message', (event) => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.id && this.pending.has(message.id)) {
          const { resolve, reject } = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
          else resolve(message.result || {});
          return;
        }
        if (message.method) {
          this.events.push(message);
          if (message.method === 'Runtime.executionContextCreated') {
            const context = message.params?.context;
            if (context?.id) this.contexts.set(context.id, context);
          } else if (message.method === 'Runtime.executionContextDestroyed') {
            this.contexts.delete(message.params?.executionContextId);
          } else if (message.method === 'Runtime.executionContextsCleared') {
            this.contexts.clear();
          }
          for (const waiter of [...this.waiters]) {
            if (waiter.method === message.method && (!waiter.predicate || waiter.predicate(message.params))) {
              clearTimeout(waiter.timer);
              this.waiters.delete(waiter);
              waiter.resolve(message.params);
            }
          }
        }
      });
      await this.send('Page.enable', {}, this.handshakeTimeoutMs);
      await this.send('Runtime.enable', {}, this.handshakeTimeoutMs);
    } catch (err) {
      this.close();
      throw err;
    }
    await sleep(250);
  }

  send(method, params = {}, timeoutMs = this.commandTimeoutMs) {
    if (!this.isOpen()) return Promise.reject(new Error('Browser tab connection is closed.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, predicate, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const waiter = { method, predicate, resolve };
      waiter.timer = setTimeout(() => { this.waiters.delete(waiter); reject(new Error(`Timed out waiting for ${method}.`)); }, timeoutMs);
      this.waiters.add(waiter);
    });
  }

  async evaluate(expression, contextId) {
    const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
    if (contextId) params.contextId = contextId;
    const result = await this.send('Runtime.evaluate', params);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Page JavaScript failed.');
    return result.result?.value;
  }

  async setFile(selector, filePath, contextId) {
    const params = { expression: `document.querySelector(${JSON.stringify(selector)})` };
    if (contextId) params.contextId = contextId;
    const result = await this.send('Runtime.evaluate', params);
    const objectId = result.result?.objectId;
    if (!objectId) throw new Error(`File input not found: ${selector}`);
    await this.send('DOM.setFileInputFiles', { files: [path.resolve(filePath)], objectId });
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

export class PageSession {
  constructor(browser, target) {
    this.browser = browser;
    this.target = target;
    this.id = target.id;
    this.connection = null;
  }

  async connect() {
    if (this.connection?.isOpen()) return this;
    if (this.connection) await this.closeConnection();
    const pages = await this.browser.listPagesImpl(this.browser.port);
    const target = pages.find((item) => item.id === this.id);
    if (!target) throw new Error('Browser tab no longer exists.');
    this.target = target;
    const connection = new CdpConnection(target.webSocketDebuggerUrl, {
      createWebSocket: this.browser.createWebSocket,
      handshakeTimeoutMs: this.browser.handshakeTimeoutMs,
      commandTimeoutMs: this.browser.commandTimeoutMs,
    });
    try {
      await connection.connect();
      this.connection = connection;
    } catch (err) {
      connection.close();
      throw err;
    }
    return this;
  }

  async closeConnection() { this.connection?.close(); this.connection = null; }

  async bringToFront() { await this.connect(); await this.connection.send('Page.bringToFront'); }

  async navigate(url, timeoutMs = 20000) {
    await this.connect();
    const loaded = this.connection.waitForEvent('Page.loadEventFired', null, timeoutMs).catch(() => null);
    await this.connection.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(1800)]);
    await sleep(600);
  }

  async evaluate(expression, contextId) {
    await this.connect();
    return this.connection.evaluate(expression, contextId);
  }

  async contexts() {
    await this.connect();
    await this.connection.send('Runtime.enable');
    await sleep(300);
    return [...this.connection.contexts.values()];
  }

  async contextFor(pattern) {
    const re = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
    for (let attempt = 0; attempt < 20; attempt++) {
      const contexts = await this.contexts();
      const found = contexts.find((item) => re.test(item.origin || '') || re.test(item.name || ''));
      if (found) return found;
      await sleep(300);
    }
    throw new Error(`Browser frame not found: ${pattern}`);
  }

  async waitFor(expression, { contextId, timeoutMs = 30000, intervalMs = 500, label = expression } = {}) {
    const started = Date.now();
    let lastError = null;
    while (Date.now() - started < timeoutMs) {
      try {
        const value = await this.evaluate(expression, contextId);
        if (value) return value;
      } catch (err) { lastError = err; }
      await sleep(intervalMs);
    }
    throw new Error(`等待超时：${label}${lastError ? ` (${lastError.message})` : ''}`);
  }

  async setFile(selector, filePath, contextId) {
    await this.connect();
    await this.connection.setFile(selector, filePath, contextId);
  }

  async clickText(text, { contextId, exact = true, selector = 'button,a,[role="button"]' } = {}) {
    const source = JSON.stringify(String(text));
    const expression = `(() => {
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const wanted = normalize(${source});
      const items = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const el = items.find((item) => ${exact ? 'normalize(item.innerText || item.textContent) === wanted' : 'normalize(item.innerText || item.textContent).includes(wanted)'});
      if (!el) return false;
      el.click();
      return true;
    })()`;
    return this.evaluate(expression, contextId);
  }

  async fillInput(selector, value, contextId) {
    const expression = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(String(value))}); else el.value = ${JSON.stringify(String(value))};
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(String(value))} }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value === ${JSON.stringify(String(value))};
    })()`;
    return this.evaluate(expression, contextId);
  }

  async fillEditable(selector, text, contextId) {
    const expression = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      let ok = false;
      try { ok = document.execCommand('insertText', false, ${JSON.stringify(String(text))}); } catch {}
      if (!ok) el.innerText = ${JSON.stringify(String(text))};
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(String(text))} }));
      return true;
    })()`;
    return this.evaluate(expression, contextId);
  }

  async realClick(selector, { button = 'left', clickCount = 1 } = {}) {
    await this.connect();
    const locate = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { disabled: true };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return { hidden: true };
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`;
    let point = await this.evaluate(locate);
    if (!point) throw new Error(`Real click target not found: ${selector}`);
    if (point.disabled) throw new Error(`Real click target is disabled: ${selector}`);
    if (point.hidden) throw new Error(`Real click target is not visible: ${selector}`);
    await sleep(80);
    point = await this.evaluate(locate) || point;
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button, clickCount });
    await this.connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button, clickCount });
    return point;
  }

  async screenshot() {
    await this.connect();
    const result = await this.connection.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return Buffer.from(result.data, 'base64');
  }
}

export class BrowserManager {
  constructor(dataDir, options = {}) {
    this.dataDir = ensureDataDirs(dataDir);
    this.profileDir = path.join(this.dataDir, 'browser-profile');
    this.sessionFile = path.join(this.dataDir, 'browser-session.json');
    this.headless = Boolean(options.headless);
    this.listPagesImpl = options.listPages || listPages;
    this.createPageImpl = options.createPage || createPage;
    this.closePageImpl = options.closePage || closePage;
    this.createWebSocket = options.createWebSocket || ((url) => new WebSocket(url));
    this.handshakeTimeoutMs = Number(options.handshakeTimeoutMs) || 6000;
    this.commandTimeoutMs = Number(options.commandTimeoutMs) || 30000;
    this.port = null;
    this.pages = new Map();
  }

  readSession() {
    try { return JSON.parse(fs.readFileSync(this.sessionFile, 'utf8')); }
    catch { return null; }
  }

  saveSession(session) {
    fs.writeFileSync(this.sessionFile, JSON.stringify(session, null, 2) + '\n', 'utf8');
  }

  async status() {
    const session = this.readSession();
    const port = session?.port;
    if (!port) return { running: false, executable: findBrowserExecutable(), profileDir: this.profileDir };
    const version = await browserVersion(port);
    if (!version) return { running: false, executable: findBrowserExecutable(), profileDir: this.profileDir, stalePort: port };
    this.port = port;
    return { running: true, port, executable: session.executable || findBrowserExecutable(), profileDir: this.profileDir, ...version };
  }

  async ensureRunning() {
    const existing = await this.status();
    if (existing.running) { this.port = existing.port; return existing; }
    const executable = findBrowserExecutable();
    if (!executable) throw new Error('未找到 Chrome 或 Edge。请安装其中一个，或设置 PODCAST_PUBLISHER_BROWSER。');
    fs.mkdirSync(this.profileDir, { recursive: true });
    for (const candidate of [path.join(this.profileDir, 'DevToolsActivePort'), path.join(this.profileDir, 'Default', 'DevToolsActivePort')]) {
      try { fs.rmSync(candidate, { force: true }); } catch {}
    }
    const args = [
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--start-maximized',
      '--disable-features=Translate,MediaRouter',
    ];
    if (this.headless) args.unshift('--headless=new', '--disable-gpu');
    args.push('about:blank');
    const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: this.headless });
    child.unref();
    const portFile = path.join(this.profileDir, 'DevToolsActivePort');
    let port = null;
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      for (const candidate of [portFile, path.join(this.profileDir, 'Default', 'DevToolsActivePort')]) {
        if (!fs.existsSync(candidate)) continue;
        const text = fs.readFileSync(candidate, 'utf8').split(/\r?\n/);
        const number = Number(text[0]);
        if (Number.isInteger(number) && number > 0) { port = number; break; }
      }
      if (port) break;
    }
    if (!port) throw new Error('浏览器已启动，但没有找到调试端口。请手动关闭本工具的专用浏览器窗口后重试。');
    const version = await browserVersion(port);
    if (!version) throw new Error('浏览器调试端口启动后无法连接。');
    const session = { port, pid: child.pid || null, executable, startedAt: new Date().toISOString(), profileDir: this.profileDir };
    this.saveSession(session);
    this.port = port;
    return { running: true, ...session, ...version };
  }

  async openPage(url, match = null) {
    const info = await this.ensureRunning();
    const pages = await this.listPagesImpl(info.port);
    let target = null;
    if (match) {
      const re = match instanceof RegExp ? match : new RegExp(match, 'i');
      target = pages.find((item) => re.test(item.url));
    }
    if (target) {
      const existing = new PageSession(this, target);
      try {
        await existing.connect();
      } catch {
        await existing.closeConnection();
        await this.closePageImpl(info.port, target.id);
        await sleep(250);
        target = null;
      }
      if (target) {
        if (target.url !== url && url) await existing.navigate(url);
        await existing.bringToFront();
        return existing;
      }
    }
    target = await this.createPageImpl(info.port, url);
    const session = new PageSession(this, target);
    await session.connect();
    await session.bringToFront();
    return session;
  }

  async openFreshPage(url, match = null) {
    const info = await this.ensureRunning();
    if (match) {
      const re = match instanceof RegExp ? match : new RegExp(match, 'i');
      const pages = await this.listPagesImpl(info.port);
      for (const page of pages.filter((item) => re.test(item.url))) {
        await this.closePageImpl(info.port, page.id);
      }
      await sleep(250);
    }
    return this.openPage(url, null);
  }

  async findPage(match) {
    const info = await this.status();
    if (!info.running) return null;
    const re = match instanceof RegExp ? match : new RegExp(match, 'i');
    const pages = await this.listPagesImpl(info.port);
    const target = pages.find((item) => re.test(item.url));
    if (!target) return null;
    const session = new PageSession(this, target);
    try {
      await session.connect();
      return session;
    } catch (err) {
      await session.closeConnection();
      const error = new Error(`浏览器标签页无响应（${err.message}），请重新准备后再试。`);
      error.code = 'BROWSER_PAGE_UNRESPONSIVE';
      throw error;
    }
  }

  async captureScreenshot(pageSession) {
    if (!pageSession) return null;
    try { return await pageSession.screenshot(); }
    catch { return null; }
  }
}

