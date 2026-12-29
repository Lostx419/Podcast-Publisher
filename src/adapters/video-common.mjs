import fs from 'node:fs';
import { AdapterError, looksLikeLoginUrl, pageText } from './common.mjs';

export function requireFile(filePath, label) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new AdapterError('FILE_MISSING', `缺少${label}文件，无法准备上传。`);
  }
  return filePath;
}

export async function currentUrl(page, contextId) {
  return page.evaluate('location.href', contextId).catch(() => '');
}

export async function assertNotLogin(page, platform, message, contextId) {
  const url = await currentUrl(page, contextId);
  const text = await pageText(page, contextId);
  if (looksLikeLoginUrl(url, platform) || /扫码登录|密码登录|请先登录/.test(String(text || '').replace(/\s+/g, ''))) {
    throw new AdapterError('LOGIN_REQUIRED', message, { url });
  }
}

const FILE_RULES = {
  video: ['video/', '.mp4', '.mov', '.mkv'],
  image: ['image/', '.jpg', '.jpeg', '.png', '.webp'],
};

export async function setFileInput(page, { kind, filePath, label, contextId, required = true, timeoutMs = 30000 }) {
  const keywords = FILE_RULES[kind] || [];
  const rejectKeywords = kind === 'video' ? FILE_RULES.image : [];
  const expression = `(() => {
    const keywords = ${JSON.stringify(keywords)};
    const rejectKeywords = ${JSON.stringify(rejectKeywords)};
    const strict = ${kind === 'image' ? 'true' : 'false'};
    document.querySelectorAll('input[data-pp-file]').forEach((el) => el.removeAttribute('data-pp-file'));
    const inputs = [...document.querySelectorAll('input[type="file"]')].filter((el) => !el.disabled);
    const scored = inputs.map((el, index) => {
      const accept = String(el.accept || '').toLowerCase();
      let score = keywords.some((word) => accept.includes(word)) ? 10 : 0;
      if (rejectKeywords.some((word) => accept.includes(word)) && score === 0) score = -100;
      if (el.multiple) score += 1;
      return { el, index, score };
    }).filter((item) => !strict || item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
    const chosen = scored[0]?.el || (strict ? null : inputs[0]);
    if (!chosen) return false;
    chosen.setAttribute('data-pp-file', ${JSON.stringify(kind)});
    return { accept: chosen.accept || '', multiple: Boolean(chosen.multiple) };
  })()`;
  try {
    const info = await page.waitFor(expression, { contextId, timeoutMs, intervalMs: 500, label });
    await page.setFile(`input[data-pp-file="${kind}"]`, filePath, contextId);
    return info;
  } catch (err) {
    if (!required) return null;
    throw new AdapterError('SELECTOR_NOT_FOUND', `找不到${label}上传控件。`, { label, cause: err.message });
  }
}

export async function clickFirstMatching(page, labels, { selector = 'button,a,[role="button"],ytcp-button', contextId, timeoutMs = 0 } = {}) {
  const expression = `(() => {
    const labels = ${JSON.stringify(labels)};
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = nodes.find((node) => {
      const text = normalize(node.innerText || node.textContent || node.getAttribute('aria-label'));
      return labels.some((label) => text === normalize(label) || text.includes(normalize(label)));
    });
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    el.click();
    return true;
  })()`;
  if (timeoutMs > 0) {
    try {
      return await page.waitFor(expression, { contextId, timeoutMs, intervalMs: 500, label: labels.join(' / ') });
    } catch {
      return false;
    }
  }
  return page.evaluate(expression, contextId).catch(() => false);
}

export async function fillField(page, {
  marker, selectors = [], hints = '', value, contextId, required = true, timeoutMs = 10000,
}) {
  const expression = `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const hintText = ${JSON.stringify(hints)};
    const hint = hintText ? new RegExp(hintText, 'i') : null;
    const visible = (el) => el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null);
    document.querySelectorAll('input[data-pp-field]').forEach((el) => el.removeAttribute('data-pp-field'));
    let el = null;
    for (const selector of selectors) {
      el = [...document.querySelectorAll(selector)].find(visible) || null;
      if (el) break;
    }
    if (!el && hint) {
      const nodes = [...document.querySelectorAll('input:not([type="file"]):not([type="hidden"]),textarea,[contenteditable="true"],[role="textbox"]')].filter(visible);
      el = nodes.find((node) => hint.test([
        node.getAttribute('placeholder'), node.getAttribute('aria-label'), node.getAttribute('data-placeholder'),
        node.id, node.name, node.className,
      ].filter(Boolean).join(' '))) || null;
    }
    if (!el) return false;
    el.setAttribute('data-pp-field', ${JSON.stringify(marker)});
    return { editable: Boolean(el.isContentEditable), tag: el.tagName, id: el.id || '' };
  })()`;
  try {
    const info = await page.waitFor(expression, { contextId, timeoutMs, intervalMs: 500, label: marker });
    const selector = `[data-pp-field="${marker}"]`;
    const filled = info.editable
      ? await page.fillEditable(selector, value, contextId)
      : await page.fillInput(selector, value, contextId);
    if (filled === false) throw new Error('input rejected the value');
    return info;
  } catch (err) {
    if (!required) return null;
    throw new AdapterError('SELECTOR_NOT_FOUND', `找不到${marker}输入框。`, { marker, cause: err.message });
  }
}

export async function trySetCover(page, coverPath, contextId) {
  const result = await setFileInput(page, {
    kind: 'image', filePath: coverPath, label: '封面', contextId, required: false, timeoutMs: 3500,
  });
  return Boolean(result);
}
