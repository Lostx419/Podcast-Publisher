import { sleep } from '../browser.mjs';

export class AdapterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.details = details;
  }
}

export function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function plainTextToParagraphs(text) {
  return String(text || '').replace(/\r\n/g, '\n').split('\n').filter((line) => line.trim()).map((line) => `<p>${escapeHtml(line)}</p>`).join('');
}

export async function pageText(page, contextId) {
  try { return await page.evaluate('document.body ? document.body.innerText : ""', contextId); }
  catch { return ''; }
}

export async function waitForLoginReady(page, check, timeoutMs = 120000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true;
    await sleep(1000);
  }
  throw new AdapterError('LOGIN_REQUIRED', '平台登录未完成。请在弹出的浏览器窗口中完成登录，然后重试。');
}

export async function clickButtonByText(page, text, options = {}) {
  const clicked = await page.clickText(text, options);
  if (!clicked) throw new AdapterError('SELECTOR_NOT_FOUND', `页面上找不到按钮：${text}`, { text });
  await sleep(400);
  return true;
}

export function looksLikeLoginUrl(url, platform) {
  const value = String(url || '');
  if (/accounts\.xiaoyuzhoufm\.com|login/i.test(value) && platform === 'xiaoyuzhou') return true;
  if (/passport\.ximalaya\.com/i.test(value) && platform === 'ximalaya') return true;
  if (/passport\.bilibili\.com/i.test(value) && platform === 'bilibili') return true;
  if (/accounts\.google\.com|accounts\.youtube\.com/i.test(value) && platform === 'youtube') return true;
  return /passport|login|signin/i.test(value);
}

export function hasLoginPrompts(text) {
  const normalized = String(text || '').replace(/\s+/g, '');
  return /点击登录|扫码登录|请先登录|登录后发布/.test(normalized);
}

export async function closeExtraTabs(browser, keepIds = []) {
  try {
    const info = await browser.status();
    if (!info.running) return;
    const pages = await (await import('../browser.mjs')).listPages(info.port);
    for (const page of pages) {
      if (!keepIds.includes(page.id) && /^https?:/.test(page.url)) {
        try { await fetch(`http://127.0.0.1:${info.port}/json/close/${page.id}`); } catch {}
      }
    }
  } catch {}
}

export async function findContextWithExpression(page, expression, { timeoutMs = 30000, intervalMs = 400, label = '页面表单' } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const contexts = await page.contexts().catch(() => []);
    for (const context of contexts) {
      try {
        if (await page.evaluate(expression, context.id)) return context;
      } catch {}
    }
    await sleep(intervalMs);
  }
  throw new AdapterError('FRAME_NOT_FOUND', `等待超时：${label}`, { label });
}
