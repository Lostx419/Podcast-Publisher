import { sleep } from '../browser.mjs';
import { AdapterError, looksLikeLoginUrl, pageText } from './common.mjs';
import { assertNotLogin, clickFirstMatching, currentUrl, fillField, requireFile, setFileInput, trySetCover } from './video-common.mjs';

const LOGIN_URL = 'https://member.bilibili.com/platform/home';
const UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame';

function normalizedText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizedTopic(value) {
  return normalizedText(value).replace(/^#+|#+$/g, '').trim();
}

function candidatePriority(candidate) {
  const role = String(candidate?.role || '').toLowerCase();
  const tag = String(candidate?.tag || '').toLowerCase();
  const className = String(candidate?.className || '');
  if (/^(option|menuitem|treeitem)$/.test(role)) return 4;
  if (['button', 'a', 'label', 'li'].includes(tag)) return 3;
  if (/option|item|collection|topic/i.test(className)) return 2;
  return 1;
}

function pickUniqueCandidate(matches) {
  if (!matches.length) return { status: 'not_found', candidates: [] };
  const best = Math.max(...matches.map((item) => item.score));
  const top = matches.filter((item) => item.score === best).map((item) => item.candidate);
  if (top.length === 1) return { status: 'selected', candidate: top[0] };
  return { status: 'ambiguous', candidates: top };
}

export function chooseBilibiliCollectionCandidate(candidates, { id = '', name = '' } = {}) {
  const wantedId = String(id || '').trim().toLowerCase();
  const wantedName = normalizedText(name);
  if (!wantedId && !wantedName) return { status: 'skipped', candidates: [] };
  const matches = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const text = normalizedText(candidate.text);
    const aria = normalizedText(candidate.aria);
    const title = normalizedText(candidate.title);
    const idValues = [candidate.dataId, candidate.dataValue]
      .map((value) => normalizedText(value).toLowerCase()).filter(Boolean);
    const href = String(candidate.href || '').toLowerCase();
    const idMatch = Boolean(wantedId && (idValues.includes(wantedId) || href.includes(wantedId)));
    const nameMatch = Boolean(wantedName && (text === wantedName || aria === wantedName || title === wantedName));
    if (!idMatch && !nameMatch) continue;
    const score = candidatePriority(candidate) * 10 + (idMatch && nameMatch ? 3 : idMatch ? 2 : 1);
    matches.push({ candidate, score });
  }
  return pickUniqueCandidate(matches);
}

export function chooseExactTopicCandidate(candidates, tag) {
  const wanted = normalizedTopic(tag);
  if (!wanted) return { status: 'skipped', candidates: [] };
  const matches = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const text = normalizedTopic(candidate.text);
    const aria = normalizedTopic(candidate.aria);
    const title = normalizedTopic(candidate.title);
    if (text !== wanted && aria !== wanted && title !== wanted) continue;
    matches.push({ candidate, score: candidatePriority(candidate) });
  }
  return pickUniqueCandidate(matches);
}

const COLLECT_CANDIDATES_EXPRESSION = `(() => {
  document.querySelectorAll('[data-pp-bili-candidate]').forEach((el) => el.removeAttribute('data-pp-bili-candidate'));
  const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => Boolean(el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && (el.getClientRects().length > 0 || el.offsetParent !== null));
  const nodes = [...document.querySelectorAll('[role="option"],[role="menuitem"],li,button,a,label,[class*="option"],[class*="item"],[class*="collection"],[class*="topic"],div,span')];
  const out = [];
  for (const el of nodes) {
    if (!visible(el) || el.matches('input,textarea,script,style')) continue;
    const text = normalize(el.innerText || el.textContent || '');
    if (!text || text.length > 160) continue;
    const tag = el.tagName.toLowerCase();
    if ((tag === 'div' || tag === 'span') && [...el.children].some((child) => normalize(child.innerText || child.textContent || '') === text)) continue;
    const index = out.length;
    el.setAttribute('data-pp-bili-candidate', String(index));
    out.push({
      index,
      text,
      aria: normalize(el.getAttribute('aria-label')),
      title: normalize(el.getAttribute('title')),
      dataId: String(el.getAttribute('data-id') || el.dataset?.id || ''),
      dataValue: String(el.getAttribute('data-value') || el.dataset?.value || ''),
      href: String(el.getAttribute('href') || ''),
      tag,
      role: String(el.getAttribute('role') || ''),
      className: String(el.className || '').slice(0, 160),
    });
    if (out.length >= 400) break;
  }
  return out;
})()`;

const OPEN_COLLECTION_PICKER_EXPRESSION = `(() => {
  const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => Boolean(el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && (el.getClientRects().length > 0 || el.offsetParent !== null));
  const labels = ['选择合集', '加入合集', '合集设置', '添加合集', '合集'];
  const nodes = [...document.querySelectorAll('button,a,[role="button"],div,span')].filter(visible);
  for (const label of labels) {
    const wanted = normalize(label);
    const matches = nodes.filter((el) => normalize(el.innerText || el.textContent || el.getAttribute('aria-label') || '') === wanted);
    if (!matches.length) continue;
    const actionable = matches.find((el) => ['BUTTON', 'A'].includes(el.tagName) || el.getAttribute('role') === 'button');
    const leaf = matches.find((el) => ![...el.children].some((child) => normalize(child.innerText || child.textContent || '') === wanted));
    const el = actionable || leaf;
    if (!el) continue;
    el.setAttribute('data-pp-collection-trigger', '1');
    el.click();
    return { clicked: true, label };
  }
  return { clicked: false };
})()`;

const OPEN_TOPIC_PICKER_EXPRESSION = `(() => {
  const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => Boolean(el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && (el.getClientRects().length > 0 || el.offsetParent !== null));
  const labels = ['添加话题', '参与话题', '选择话题', '话题'];
  const nodes = [...document.querySelectorAll('button,a,[role="button"],div,span')].filter(visible);
  for (const label of labels) {
    const wanted = normalize(label);
    const matches = nodes.filter((el) => normalize(el.innerText || el.textContent || el.getAttribute('aria-label') || '') === wanted);
    if (!matches.length) continue;
    const actionable = matches.find((el) => ['BUTTON', 'A'].includes(el.tagName) || el.getAttribute('role') === 'button');
    const leaf = matches.find((el) => ![...el.children].some((child) => normalize(child.innerText || child.textContent || '') === wanted));
    const el = actionable || leaf;
    if (!el) continue;
    el.click();
    return true;
  }
  return false;
})()`;

const MARK_TOPIC_INPUT_EXPRESSION = `(() => {
  document.querySelectorAll('[data-pp-bili-topic-input]').forEach((el) => el.removeAttribute('data-pp-bili-topic-input'));
  const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
  const nodes = [...document.querySelectorAll('input:not([type="file"]):not([type="hidden"]),textarea')].filter(visible);
  const el = nodes.find((node) => /话题|topic/i.test([
    node.getAttribute('placeholder'), node.getAttribute('aria-label'), node.getAttribute('name'), node.id, node.className,
  ].filter(Boolean).join(' ')));
  if (!el) return false;
  el.setAttribute('data-pp-bili-topic-input', '1');
  return true;
})()`;

async function openBilibiliCollectionPicker(page) {
  const result = await page.evaluate(OPEN_COLLECTION_PICKER_EXPRESSION).catch(() => ({ clicked: false }));
  if (result?.clicked) await sleep(600);
  return result || { clicked: false };
}

async function clickCandidate(page, candidate) {
  if (!candidate || !Number.isInteger(Number(candidate.index))) return false;
  const index = Number(candidate.index);
  return page.evaluate(`(() => {
    const el = document.querySelector('[data-pp-bili-candidate="${index}"]');
    if (!el) return false;
    el.click();
    return true;
  })()`).catch(() => false);
}

export async function selectBilibiliCollection(page, ctx) {
  const cfg = ctx.show?.platforms?.bilibili || {};
  const id = String(cfg.collection_id || '').trim();
  const name = String(cfg.collection_name || '').trim();
  if (!id && !name) return { status: 'skipped', warnings: [] };
  const trigger = await openBilibiliCollectionPicker(page);
  if (!trigger.clicked) {
    return {
      status: 'not_found',
      warnings: [`未找到 Bilibili 合集入口，未能自动选择合集${name ? `“${name}”` : id ? `（ID: ${id}）` : ''}，请手动核对。`],
    };
  }
  const candidates = await page.evaluate(COLLECT_CANDIDATES_EXPRESSION).catch(() => []);
  const chosen = chooseBilibiliCollectionCandidate(candidates, { id, name });
  if (chosen.status === 'selected') {
    await clickCandidate(page, chosen.candidate);
    await sleep(450);
    ctx.log('info', `Bilibili：已选择合集${name ? `“${name}”` : ''}`, { collectionId: id || null });
    return { status: 'selected', warnings: [], candidate: chosen.candidate };
  }
  if (chosen.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      warnings: [`Bilibili 合集存在多个精确匹配项，未自动选择${name ? `“${name}”` : ''}，请手动核对。`],
    };
  }
  return {
    status: 'not_found',
    warnings: [`未找到精确匹配的 Bilibili 合集${name ? `“${name}”` : id ? `（ID: ${id}）` : ''}，请手动核对。`],
  };
}

async function ensureBilibiliTopicInput(page) {
  let found = await page.evaluate(MARK_TOPIC_INPUT_EXPRESSION).catch(() => false);
  if (found) return true;
  const opened = await page.evaluate(OPEN_TOPIC_PICKER_EXPRESSION).catch(() => false);
  if (!opened) return false;
  await sleep(500);
  found = await page.evaluate(MARK_TOPIC_INPUT_EXPRESSION).catch(() => false);
  return Boolean(found);
}

export async function selectBilibiliTopics(page, tags) {
  const items = [...new Set((Array.isArray(tags) ? tags : []).map((tag) => normalizedTopic(tag)).filter(Boolean))];
  if (!items.length) return { status: 'skipped', selected: 0, total: 0, warnings: [] };
  const warnings = [];
  let selected = 0;
  for (let index = 0; index < items.length; index++) {
    const tag = items[index];
    if (!(await ensureBilibiliTopicInput(page))) {
      warnings.push(`未找到 Bilibili 话题输入框，剩余话题需手动添加：${items.slice(index).join('、')}。`);
      break;
    }
    const inputSelector = '[data-pp-bili-topic-input="1"]';
    const filled = await page.fillInput(inputSelector, tag).catch(() => false);
    if (!filled) {
      warnings.push(`未能填写 Bilibili 话题“${tag}”，请手动添加。`);
      continue;
    }
    await sleep(650);
    const candidates = await page.evaluate(COLLECT_CANDIDATES_EXPRESSION).catch(() => []);
    const chosen = chooseExactTopicCandidate(candidates, tag);
    if (chosen.status === 'selected') {
      const clicked = await clickCandidate(page, chosen.candidate);
      if (clicked) {
        selected++;
        await sleep(350);
      } else {
        warnings.push(`未能点击 Bilibili 话题“${tag}”的匹配项，请手动添加。`);
      }
    } else if (chosen.status === 'ambiguous') {
      warnings.push(`Bilibili 话题“${tag}”存在多个精确匹配项，未自动选择，请手动添加。`);
    } else {
      warnings.push(`未找到与“${tag}”完全匹配的 Bilibili 话题候选，请手动添加。`);
    }
    await page.fillInput(inputSelector, '').catch(() => {});
  }
  const status = selected === items.length ? 'selected' : selected ? 'partial' : 'not_found';
  return { status, selected, total: items.length, warnings };
}

export const bilibili = {
  id: 'bilibili',
  kind: 'video',
  name: 'Bilibili',
  loginUrl: LOGIN_URL,
  authType: 'browser',
  experimental: true,

  async checkLogin({ browser }) {
    const page = await browser.openPage(LOGIN_URL, /member\.bilibili\.com\/platform/i);
    await sleep(1800);
    const url = await currentUrl(page);
    const text = await pageText(page);
    const loggedIn = /member\.bilibili\.com\/platform/i.test(url)
      && !looksLikeLoginUrl(url, 'bilibili')
      && !/扫码登录|密码登录|请先登录/.test(String(text || '').replace(/\s+/g, ''));
    return { loggedIn, url, message: loggedIn ? '已登录' : '需要登录', page };
  },

  async prepare(ctx) {
    requireFile(ctx.files.video, '视频');
    requireFile(ctx.files.cover, '主封面');
    const page = await ctx.browser.openPage(UPLOAD_URL, /member\.bilibili\.com\/platform\/upload\/video/i);
    ctx.attachPage(page);
    await sleep(2000);
    await assertNotLogin(page, 'bilibili', 'Bilibili 登录已失效，请先在专用浏览器中登录。');

    ctx.log('info', 'Bilibili：已打开视频投稿页');
    await setFileInput(page, {
      kind: 'video', filePath: ctx.files.video, label: 'Bilibili 视频', timeoutMs: 30000,
    });
    ctx.log('info', 'Bilibili：已选择 video.mp4，等待投稿表单');

    await fillField(page, {
      marker: 'Bilibili 标题',
      selectors: [
        'input[placeholder*="标题"]', 'input[placeholder*="稿件"]', '.video-title input',
        '.title-input input', 'input[maxlength="80"]',
      ],
      hints: '标题|title',
      value: ctx.episode.meta.title,
      timeoutMs: 30 * 60 * 1000,
    });
    await fillField(page, {
      marker: 'Bilibili 简介',
      selectors: [
        'textarea[placeholder*="简介"]', 'textarea[placeholder*="描述"]', 'textarea[name*="desc"]',
        '.ql-editor', '[contenteditable="true"][data-placeholder*="简介"]',
        '[contenteditable="true"][data-placeholder*="描述"]',
      ],
      hints: '简介|描述|description',
      value: ctx.episode.description,
      required: false,
      timeoutMs: 8000,
    });

    let coverUploaded = await trySetCover(page, ctx.files.cover);
    if (!coverUploaded) {
      await clickFirstMatching(page, ['上传封面', '更换封面', '上传图片']);
      await sleep(600);
      coverUploaded = await trySetCover(page, ctx.files.cover);
    }

    const warnings = [];
    if (!coverUploaded) warnings.push('未自动上传封面，请在 Bilibili 页面手动选择 1920×1080 主封面。');
    const collection = await selectBilibiliCollection(page, ctx);
    warnings.push(...collection.warnings);
    const topics = await selectBilibiliTopics(page, ctx.episode.meta.tags);
    warnings.push(...topics.warnings);
    if (topics.selected) ctx.log('info', `Bilibili：已选择 ${topics.selected}/${topics.total} 个话题`);
    ctx.log('info', 'Bilibili：视频、可识别的表单项、合集与话题已准备，尚未点击投稿');
    return {
      status: 'prepared',
      pageId: page.id,
      warnings,
      message: warnings.length ? warnings.join(' ') : '已准备 Bilibili 投稿表单，请在浏览器中核对后手动提交。',
    };
  },

  async publish(ctx) {
    const result = await this.prepare(ctx);
    throw new AdapterError(
      'AUTO_SUBMIT_UNSUPPORTED',
      'Bilibili 视频与可识别的表单项已准备到浏览器；自动点击投稿尚未在已登录页面验证，请核对后手动提交。',
      { pageId: result.pageId },
    );
  },
};
