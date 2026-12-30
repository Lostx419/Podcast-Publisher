import { sleep } from '../browser.mjs';
import { AdapterError, looksLikeLoginUrl, pageText } from './common.mjs';
import { assertNotLogin, currentUrl, fillField, requireFile, setFileInput } from './video-common.mjs';
import { assertSupportedPublishOptions, pad2, resolvePublishPlan } from '../publish-mode.mjs';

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
  if (/season-item|topic-card/.test(className)) return 5;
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
    if (/create-card/.test(String(candidate.className || ''))) continue;
    const text = normalizedTopic(candidate.text);
    const aria = normalizedTopic(candidate.aria);
    const title = normalizedTopic(candidate.title);
    if (text !== wanted && aria !== wanted && title !== wanted) continue;
    matches.push({ candidate, score: candidatePriority(candidate) });
  }
  return pickUniqueCandidate(matches);
}

async function clickMarked(page, attribute, value = '1') {
  return page.evaluate(`(() => {
    const el = document.querySelector('[${attribute}="${value}"]');
    if (!el) return false;
    el.click();
    return true;
  })()`).catch(() => false);
}

async function openCollectionPicker(page) {
  const clicked = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const trigger = [...document.querySelectorAll('.video-season .season-enter')].find(visible)
      || [...document.querySelectorAll('button,a,[role="button"],div,span')].filter(visible).find((el) => /^(加入合集|选择合集|合集设置)$/.test((el.innerText || '').replace(/\\s+/g, ' ').trim()) && ![...el.children].some((child) => (child.innerText || '').replace(/\\s+/g, ' ').trim() === (el.innerText || '').replace(/\\s+/g, ' ').trim()));
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`).catch(() => false);
  if (clicked) await sleep(600);
  return clicked;
}

export async function selectBilibiliCollection(page, ctx) {
  const cfg = ctx.show?.platforms?.bilibili || {};
  const id = String(cfg.collection_id || '').trim();
  const name = String(cfg.collection_name || '').trim();
  if (!id && !name) return { status: 'skipped', warnings: [] };
  if (!(await openCollectionPicker(page))) {
    return { status: 'not_found', warnings: [`未找到 Bilibili 合集入口，未能选择${name ? `“${name}”` : ` ID ${id}`}。`] };
  }
  const dropdownReady = await page.waitFor(`Boolean([...document.querySelectorAll('.season-list.season-dropdown .season-item')].find((el) => el.getClientRects().length > 0 || el.offsetParent !== null))`, { timeoutMs: 5000, label: 'Bilibili 合集列表' }).then(() => true).catch(() => false);
  if (!dropdownReady) return { status: 'not_found', warnings: [`Bilibili 合集列表没有加载，未能选择${name ? `“${name}”` : ` ID ${id}`}。`] };
  const candidates = await page.evaluate(`(() => {
    document.querySelectorAll('[data-pp-bili-collection]').forEach((el) => el.removeAttribute('data-pp-bili-collection'));
    const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    return [...document.querySelectorAll('.season-list.season-dropdown .season-item')].filter(visible).map((el, index) => {
      el.setAttribute('data-pp-bili-collection', String(index));
      return {
        index,
        text: normalize(el.querySelector('.season-item-title')?.innerText || el.innerText || el.textContent),
        aria: normalize(el.getAttribute('aria-label')),
        title: normalize(el.getAttribute('title')),
        dataId: String(el.getAttribute('data-id') || el.dataset?.id || ''),
        dataValue: String(el.getAttribute('data-value') || el.dataset?.value || ''),
        href: String(el.getAttribute('href') || ''),
        tag: el.tagName.toLowerCase(),
        role: String(el.getAttribute('role') || 'option'),
        className: String(el.className || 'season-item'),
      };
    });
  })()`).catch(() => []);
  const chosen = chooseBilibiliCollectionCandidate(candidates, { id, name });
  if (chosen.status !== 'selected') {
    const reason = chosen.status === 'ambiguous' ? '存在多个精确匹配项' : '没有精确匹配项';
    return { status: chosen.status, warnings: [`Bilibili 合集${name ? `“${name}”` : ` ID ${id}`}${reason}，为避免投错合集已停止。`] };
  }
  const clicked = await clickMarked(page, 'data-pp-bili-collection', String(chosen.candidate.index));
  if (!clicked) return { status: 'not_found', warnings: ['无法点击匹配的 Bilibili 合集。'] };
  await sleep(500);
  const actual = await page.evaluate(`String(document.querySelector('.video-season .season-enter-text')?.innerText || document.querySelector('.video-season .season-enter')?.innerText || '').replace(/\\s+/g, ' ').trim()`);
  if (name ? !actual.includes(name) : !candidates.some((item) => item.text === actual)) {
    return { status: 'not_applied', warnings: [`Bilibili 合集选择后未在页面确认${name ? `“${name}”` : ''}。`], actual };
  }
  ctx.log('info', `Bilibili：已选择合集${name ? `“${name}”` : ''}`, { collectionId: id || chosen.candidate.dataId || null });
  return { status: 'selected', warnings: [], candidate: chosen.candidate, actual };
}

const MAIN_TAGS_EXPRESSION = `(() => [...document.querySelectorAll('.tag-pre-wrp .label-item-v2-container')].map((el) => ({
  text: String(el.querySelector('.label-item-v2-content')?.innerText || el.innerText || '').replace(/\\s+/g, ' ').trim(),
  topic: Boolean(el.querySelector('.topic-icon')),
})).filter((item) => item.text))()`;

async function openTopicDialog(page) {
  const already = await page.evaluate(`Boolean([...document.querySelectorAll('.bcc-dialog')].find((el) => (el.getClientRects().length > 0 || el.offsetParent !== null) && /参与话题|搜索更多话题|话题/.test(el.innerText || '')))`);
  if (already) return true;
  const opened = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const direct = [...document.querySelectorAll('.tag-more,button,a,[role="button"],div,span')].filter(visible).find((el) => normalize(el.innerText || el.textContent).includes('搜索更多话题'));
    if (!direct) return false;
    const leaf = direct.querySelector?.('.tag-more') || direct;
    leaf.click();
    return true;
  })()`).catch(() => false);
  if (opened) await sleep(650);
  return opened;
}

async function closeTopicDialog(page) {
  await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const dialog = [...document.querySelectorAll('.bcc-dialog')].filter(visible).find((el) => /参与话题|搜索更多话题|话题/.test(el.innerText || ''));
    const button = dialog ? [...dialog.querySelectorAll('button,.bcc-button')].find((el) => /^取消$/.test((el.innerText || '').trim())) : null;
    if (button) button.click();
    return Boolean(button);
  })()`).catch(() => false);
  await sleep(350);
}

async function selectExistingTopic(page, tag) {
  if (!(await openTopicDialog(page))) return { status: 'dialog_missing' };
  const search = '.bcc-dialog .bcc-search-input';
  const filled = await page.fillInput(search, tag).catch(() => false);
  if (!filled) return { status: 'search_missing' };
  await sleep(1000);
  const candidates = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    document.querySelectorAll('[data-pp-bili-topic]').forEach((el) => el.removeAttribute('data-pp-bili-topic'));
    return [...document.querySelectorAll('.bcc-dialog .topic-card')].filter(visible).map((el, index) => {
      el.setAttribute('data-pp-bili-topic', String(index));
      return {
        index,
        text: normalize(el.querySelector('.topic-tag-name')?.innerText || el.innerText || el.textContent),
        aria: normalize(el.getAttribute('aria-label')),
        title: normalize(el.getAttribute('title')),
        tag: el.tagName.toLowerCase(),
        role: String(el.getAttribute('role') || 'option'),
        className: String(el.className || 'topic-card'),
      };
    });
  })()`).catch(() => []);
  const chosen = chooseExactTopicCandidate(candidates, tag);
  if (chosen.status !== 'selected') return { status: chosen.status };
  const clicked = await clickMarked(page, 'data-pp-bili-topic', String(chosen.candidate.index));
  if (!clicked) return { status: 'click_failed' };
  await sleep(350);
  const confirmed = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const dialog = [...document.querySelectorAll('.bcc-dialog')].filter(visible).find((el) => /参与话题|话题/.test(el.innerText || ''));
    const button = dialog ? [...dialog.querySelectorAll('button,.bcc-button')].find((el) => /^确定$/.test((el.innerText || '').trim())) : null;
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`).catch(() => false);
  if (!confirmed) {
    await closeTopicDialog(page);
    return { status: 'confirm_failed' };
  }
  await sleep(500);
  const selected = (await page.evaluate(MAIN_TAGS_EXPRESSION).catch(() => [])).some((item) => item.topic && normalizedTopic(item.text) === normalizedTopic(tag));
  return { status: selected ? 'selected' : 'unverified' };
}

async function remainingTagSlots(page) {
  return page.evaluate(`(() => {
    const match = String(document.body?.innerText || '').match(/还可以添加\\s*(\\d+)\\s*个标签/);
    return match ? Number(match[1]) : null;
  })()`).catch(() => null);
}

async function addOrdinaryTag(page, tag) {
  const selector = 'input[placeholder*="按回车键Enter创建标签"]';
  const filled = await page.fillInput(selector, tag).catch(() => false);
  if (!filled) return false;
  await sleep(120);
  const entered = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    return true;
  })()`).catch(() => false);
  await sleep(550);
  if (!entered) return false;
  const exists = (await page.evaluate(MAIN_TAGS_EXPRESSION).catch(() => [])).some((item) => !item.topic && normalizedText(item.text) === normalizedText(tag));
  if (!exists) await page.fillInput(selector, '').catch(() => {});
  return exists;
}

async function removeExtraTags(page, items) {
  const wanted = new Set(items.map((tag) => normalizedTopic(tag)));
  const removed = [];
  for (let pass = 0; pass < 3; pass++) {
    const current = await page.evaluate(MAIN_TAGS_EXPRESSION).catch(() => []);
    const extras = current.filter((item) => !wanted.has(normalizedTopic(item.text)));
    if (!extras.length) break;
    for (const extra of extras) {
      const clicked = await page.evaluate(`(() => {
        const target = ${JSON.stringify(normalizedTopic(extra.text))};
        const norm = (value) => String(value || '').replace(/\\s+/g, ' ').trim().replace(/^#+|#+$/g, '').trim();
        const el = [...document.querySelectorAll('.tag-pre-wrp .label-item-v2-container')].find((item) => norm(item.querySelector('.label-item-v2-content')?.innerText || item.innerText) === target);
        const close = el?.querySelector('.close');
        if (!close) return false;
        close.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      })()`).catch(() => false);
      if (clicked) removed.push(extra.text);
      await sleep(250);
    }
  }
  return removed;
}

export async function selectBilibiliTopics(page, tags) {
  const items = [...new Set((Array.isArray(tags) ? tags : []).map(normalizedTopic).filter(Boolean))];
  if (!items.length) return { status: 'skipped', selected: 0, total: 0, warnings: [] };
  const warnings = [];
  let topicCount = 0;
  let tagCount = 0;
  let processed = 0;
  for (const tag of items) {
    const current = await page.evaluate(MAIN_TAGS_EXPRESSION).catch(() => []);
    if (current.some((item) => normalizedTopic(item.text) === normalizedTopic(tag))) {
      if (current.some((item) => item.topic && normalizedTopic(item.text) === normalizedTopic(tag))) topicCount++;
      else tagCount++;
      processed++;
      continue;
    }
    const topic = await selectExistingTopic(page, tag);
    if (topic.status === 'selected') {
      topicCount++;
      processed++;
      continue;
    }
    await closeTopicDialog(page);
    const slots = await remainingTagSlots(page);
    if (slots !== null && slots <= 0) {
      warnings.push(`Bilibili 标签已达上限，未能添加“${tag}”。`);
      continue;
    }
    const added = await addOrdinaryTag(page, tag);
    if (added) {
      tagCount++;
      processed++;
      if (topic.status !== 'dialog_missing' && topic.status !== 'search_missing') {
        warnings.push(`Bilibili 没有与“${tag}”完全匹配的已有话题，已改为普通标签。`);
      }
    } else {
      warnings.push(`未能添加 Bilibili 话题或普通标签“${tag}”。`);
      await closeTopicDialog(page);
    }
  }
  const removedExtras = await removeExtraTags(page, items);
  const status = processed === items.length ? (topicCount && tagCount ? 'mixed' : topicCount ? 'topics' : 'tags') : processed ? 'partial' : 'not_found';
  return { status, selected: processed, topicCount, tagCount, total: items.length, warnings, removedExtras };
}


export async function setCreationDeclaration(page, aiGenerated) {
  const wanted = aiGenerated ? '含AI生成内容' : '内容无需标注';
  const current = await page.evaluate(`String(document.querySelector('input[placeholder*="创作声明"]')?.value || '').trim()`);
  if (current === wanted) return;
  const opened = await page.evaluate(`(() => {
    const input = document.querySelector('input[placeholder*="创作声明"]');
    if (!input) return false;
    input.click();
    return true;
  })()`).catch(() => false);
  if (!opened) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到 Bilibili 创作声明输入框。');
  await sleep(450);
  const marked = await page.evaluate(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const wanted = ${JSON.stringify(wanted)};
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    document.querySelectorAll('[data-pp-bili-declaration]').forEach((el) => el.removeAttribute('data-pp-bili-declaration'));
    const nodes = [...document.querySelectorAll('li,[role="option"],[class*="option"],[class*="item"]')].filter(visible);
    const target = nodes.find((el) => normalize(el.innerText || el.textContent) === wanted)
      || nodes.find((el) => normalize(el.innerText || el.textContent).startsWith(wanted) && el.children.length === 0);
    if (!target) return false;
    target.setAttribute('data-pp-bili-declaration', '1');
    return true;
  })()`).catch(() => false);
  if (!marked) throw new AdapterError('SELECTOR_NOT_FOUND', `找不到 Bilibili 创作声明选项“${wanted}”。`);
  await page.realClick('[data-pp-bili-declaration="1"]').catch(async () => { await clickMarked(page, 'data-pp-bili-declaration'); });
  await sleep(450);
  const value = await page.evaluate(`String(document.querySelector('input[placeholder*="创作声明"]')?.value || '').trim()`);
  if (value !== wanted) throw new AdapterError('OPTION_NOT_APPLIED', `Bilibili 创作声明未设置为“${wanted}”。`, { actual: value });
}

const BILIBILI_DEFAULT_CATEGORY = '游戏';

export function resolveBilibiliCategory(meta = {}, show = {}) {
  const raw = meta?.bilibili_category ?? show?.defaults?.bilibili_category ?? BILIBILI_DEFAULT_CATEGORY;
  return normalizedText(raw) || BILIBILI_DEFAULT_CATEGORY;
}

const CATEGORY_ITEM_EXPRESSION = `[...document.querySelectorAll('.form-item')].find((el) => String(el.querySelector('.section-title-content-main')?.innerText || '').replace(/\\s+/g, ' ').trim() === '分区')`;

export async function readBilibiliCategory(page) {
  const result = await page.evaluate(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const item = ${CATEGORY_ITEM_EXPRESSION};
    if (!item) return { found: false, value: '' };
    const value = normalize(item.querySelector('.select-item-cont')?.innerText || item.querySelector('.select-controller')?.innerText || '');
    return { found: true, value };
  })()`).catch(() => ({ found: false, value: '' }));
  return { found: Boolean(result?.found), value: normalizedText(result?.value) };
}

export async function selectBilibiliCategory(page, ctx) {
  const wanted = resolveBilibiliCategory(ctx?.episode?.meta, ctx?.show);
  const current = await readBilibiliCategory(page);
  if (!current.found) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到 Bilibili 分区选择器。');
  if (current.value === wanted) return { status: 'already_set', category: wanted };

  const opened = await page.evaluate(`(() => {
    const item = ${CATEGORY_ITEM_EXPRESSION};
    const trigger = item?.querySelector('.select-controller');
    if (!trigger) return false;
    document.querySelectorAll('[data-pp-bili-category]').forEach((el) => el.removeAttribute('data-pp-bili-category'));
    trigger.setAttribute('data-pp-bili-category', '1');
    const rect = trigger.getBoundingClientRect();
    if (!rect.width || !rect.height) trigger.click();
    return true;
  })()`).catch(() => false);
  if (!opened) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到 Bilibili 分区下拉按钮。');
  await page.realClick('[data-pp-bili-category="1"]').catch(async () => {
    await page.evaluate(`(() => { const el = document.querySelector('[data-pp-bili-category="1"]'); if (el) el.click(); })()`).catch(() => {});
  });

  const optionReady = await page.waitFor(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    return Boolean([...document.querySelectorAll('.drop-list-v2-item')].filter(visible).find((el) => normalize(el.innerText || el.textContent) === ${JSON.stringify(wanted)}));
  })()`, { timeoutMs: 5000, label: `Bilibili 分区选项“${wanted}”` }).then(() => true).catch(() => false);
  if (!optionReady) {
    const available = await page.evaluate(`(() => {
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      return [...document.querySelectorAll('.drop-list-v2-item')].filter(visible).map((el) => normalize(el.innerText || el.textContent)).filter(Boolean);
    })()`).catch(() => []);
    throw new AdapterError('OPTION_NOT_FOUND', `找不到 Bilibili 分区选项“${wanted}”。`, { available });
  }

  const marked = await page.evaluate(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    document.querySelectorAll('[data-pp-bili-category-option]').forEach((el) => el.removeAttribute('data-pp-bili-category-option'));
    const option = [...document.querySelectorAll('.drop-list-v2-item')].filter(visible).find((el) => normalize(el.innerText || el.textContent) === ${JSON.stringify(wanted)});
    if (!option) return false;
    option.setAttribute('data-pp-bili-category-option', '1');
    return true;
  })()`).catch(() => false);
  if (!marked) throw new AdapterError('OPTION_NOT_FOUND', `找不到 Bilibili 分区选项“${wanted}”。`);
  await page.realClick('[data-pp-bili-category-option="1"]').catch(async () => {
    await page.evaluate(`(() => { const el = document.querySelector('[data-pp-bili-category-option="1"]'); if (el) el.click(); })()`).catch(() => {});
  });

  const applied = await page.waitFor(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const item = ${CATEGORY_ITEM_EXPRESSION};
    if (!item) return false;
    return normalize(item.querySelector('.select-item-cont')?.innerText || item.querySelector('.select-controller')?.innerText || '') === ${JSON.stringify(wanted)};
  })()`, { timeoutMs: 5000, label: `Bilibili 分区“${wanted}”生效` }).then(() => true).catch(() => false);
  await sleep(350);
  if (!applied) throw new AdapterError('OPTION_NOT_APPLIED', `Bilibili 分区未设置为“${wanted}”。`, await readBilibiliCategory(page));
  return { status: 'selected', category: wanted };
}

export async function setBilibiliCover(page, coverPath) {
  const editorVisible = async () => page.evaluate(`Boolean([...document.querySelectorAll('.cover-editor')].find((el) => el.getClientRects().length > 0 || el.offsetParent !== null))`);
  if (!(await editorVisible())) {
    const clicked = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const nodes = [...document.querySelectorAll('button,a,[role="button"],div,span,p')].filter(visible);
      const direct = nodes.find((el) => /^(添加封面|上传封面|更换封面)$/.test(normalize(el.innerText || el.textContent)) && ![...el.children].some((child) => normalize(child.innerText || child.textContent) === normalize(el.innerText || el.textContent)));
      if (!direct) return false;
      direct.click();
      return true;
    })()`).catch(() => false);
    if (clicked) await sleep(700);
  }

  const editorNow = await editorVisible();
  if (editorNow) {
    const pill = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const editor = [...document.querySelectorAll('.cover-editor')].filter(visible)[0];
      const target = editor ? [...editor.querySelectorAll('.cover-empty-pill,button,div,span')].filter(visible).find((el) => /上传封面|点击上传|添加图片/.test(el.innerText || el.textContent || '')) : null;
      if (!target) return false;
      target.click();
      return true;
    })()`).catch(() => false);
    if (pill) await sleep(450);
  }

  const marked = await page.evaluate(`(() => {
    document.querySelectorAll('[data-pp-bili-cover]').forEach((el) => el.removeAttribute('data-pp-bili-cover'));
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const strict = [...document.querySelectorAll('input[type="file"][accept*="image/png"],input[type="file"][accept*="image/jpeg"]')];
    const editor = [...document.querySelectorAll('.cover-editor')].filter(visible)[0];
    const target = editor ? [...editor.querySelectorAll('input[type="file"][accept*="image/png"],input[type="file"][accept*="image/jpeg"]')].at(-1) : null;
    const fallback = strict.filter((el) => !el.disabled).at(-1);
    const input = target || fallback;
    if (!input) return false;
    input.setAttribute('data-pp-bili-cover', '1');
    return true;
  })()`).catch(() => false);
  if (!marked) return false;
  await page.setFile('[data-pp-bili-cover="1"]', coverPath);
  await sleep(1200);

  for (let attempt = 0; attempt < 30; attempt++) {
    const state = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const editor = [...document.querySelectorAll('.cover-editor')].filter(visible)[0];
      if (!editor) return { editor: false };
      const button = [...editor.querySelectorAll('button,.button,.bcc-button,.bili-button,[role="button"]')]
        .filter(visible)
        .find((el) => normalize(el.innerText || el.textContent) === '完成' && el.children.length === 0);
      return { editor: true, ready: Boolean(button && !button.disabled && button.getAttribute('aria-disabled') !== 'true'), text: String(editor.innerText || '').replace(/\\s+/g, ' ').trim().slice(-500) };
    })()`).catch(() => ({ editor: false }));
    if (!state.editor) return true;
    if (state.ready) {
      const done = await page.evaluate(`(() => {
        const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
        const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
        const editor = [...document.querySelectorAll('.cover-editor')].filter(visible)[0];
        const button = editor ? [...editor.querySelectorAll('button,.button,.bcc-button,.bili-button,[role="button"]')]
          .filter(visible)
          .find((el) => normalize(el.innerText || el.textContent) === '完成' && el.children.length === 0) : null;
        if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
        button.click();
        return true;
      })()`).catch(() => false);
      if (done) {
        await sleep(1200);
        if (!(await editorVisible())) return true;
        const synced = await page.evaluate(`(() => {
          const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
          const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
          const dialogs = [...document.querySelectorAll('.bcc-dialog,[class*="modal"]')].filter(visible).filter((el) => /确认同步/.test(normalize(el.innerText || el.textContent)));
          const button = dialogs.flatMap((dialog) => [...dialog.querySelectorAll('button,.button,.bcc-button,[role="button"]')]).filter(visible)
            .find((el) => normalize(el.innerText || el.textContent) === '确认同步');
          if (!button) return false;
          button.click();
          return true;
        })()`).catch(() => false);
        if (synced) {
          await sleep(1200);
          if (!(await editorVisible())) return true;
        }
      }
    }
    await sleep(600);
  }
  return !(await editorVisible());
}

export async function setBilibiliSchedule(page, plan) {
  const active = async () => page.evaluate(`Boolean(document.querySelector('.time-container .switch-container.switch-container-active'))`);
  if (!plan.scheduled) {
    if (await active()) {
      await page.evaluate(`document.querySelector('.time-container .switch-container')?.click()`);
      await sleep(300);
    }
    return;
  }
  if (!(await active())) {
    const clicked = await page.evaluate(`(() => { const el = document.querySelector('.time-container .switch-container'); if (!el) return false; el.click(); return true; })()`);
    if (!clicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到 Bilibili 定时发布开关。');
  }
  await page.waitFor(`Boolean(document.querySelector('.time-picker'))`, { timeoutMs: 5000, label: 'Bilibili 定时选择器' });
  await sleep(250);
  const datePanelOpen = await page.evaluate(`Boolean([...document.querySelectorAll('.date-picker-container')].find((el) => el.getClientRects().length > 0 || el.offsetParent !== null))`);
  if (!datePanelOpen) await page.evaluate(`document.querySelector('.time-picker .date-picker-date')?.click()`);
  await page.waitFor(`Boolean(document.querySelector('.time-picker .date-picker-container'))`, { timeoutMs: 5000, label: 'Bilibili 日期面板' });
  await sleep(250);

  const expectedMonth = `${plan.parts.year}年${plan.parts.month}月`;
  const targetMonth = plan.parts.year * 12 + (plan.parts.month - 1);
  let monthReady = false;
  for (let attempt = 0; attempt < 24; attempt++) {
    const title = await page.evaluate(`String(document.querySelector('.date-picker-container .date-picker-nav-title')?.innerText || '').trim()`);
    if (title === expectedMonth) { monthReady = true; break; }
    const parts = /^(\d+)\u5e74(\d+)\u6708$/.exec(title);
    if (!parts) break;
    const currentMonth = Number(parts[1]) * 12 + (Number(parts[2]) - 1);
    const buttonClass = targetMonth > currentMonth ? 'next-btn-month' : 'prev-btn-month';
    const canMove = await page.evaluate(`(() => {
      const button = document.querySelector('.date-picker-container .' + ${JSON.stringify(buttonClass)});
      if (!button) return false;
      return !/date-select-disabled/.test(String(button.getAttribute('class') || ''));
    })()`);
    if (!canMove) break;
    await page.realClick('.date-picker-container .' + buttonClass);
    await sleep(300);
  }
  if (!monthReady) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `Bilibili 日期面板中找不到 ${plan.parts.year}年${plan.parts.month}月。`);
  const dayClicked = await page.evaluate(`(() => {
    const target = [...document.querySelectorAll('.date-picker-container .date-wrp .date-picker-body-item')].find((el) => !/date-item-disabled/.test(String(el.className || '')) && Number((el.innerText || el.textContent || '').trim()) === ${plan.parts.day});
    if (!target) return false;
    target.click();
    return true;
  })()`);
  if (!dayClicked) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `Bilibili 日期面板中找不到 ${plan.parts.date}。`);
  await sleep(350);

  await page.evaluate(`document.querySelector('.time-picker .date-picker-timer')?.click()`);
  await page.waitFor(`Boolean(document.querySelector('.time-picker .time-picker-container'))`, { timeoutMs: 5000, label: 'Bilibili 时间面板' });
  await sleep(200);
  const markTimeItem = (index, value, attr) => page.evaluate(`(() => {
    document.querySelectorAll('[' + ${JSON.stringify(attr)} + ']').forEach((el) => el.removeAttribute(${JSON.stringify(attr)}));
    const panels = [...document.querySelectorAll('.time-picker-container .time-picker-panel-select-wrp')];
    const panel = panels[${index}];
    const target = panel ? [...panel.querySelectorAll('.time-picker-panel-select-item')].find((el) => String(el.innerText || el.textContent || '').trim() === ${JSON.stringify(value)}) : null;
    if (!target) return false;
    target.setAttribute(${JSON.stringify(attr)}, '1');
    return true;
  })()`);
  const hourMarked = await markTimeItem(0, pad2(plan.parts.hour), 'data-pp-bili-hour');
  if (!hourMarked) throw new AdapterError('SCHEDULE_TIME_NOT_FOUND', `Bilibili 找不到定时时间 ${plan.parts.time}。`);
  await page.realClick('[data-pp-bili-hour="1"]');
  await sleep(350);
  const minuteMarked = await markTimeItem(1, pad2(plan.parts.minute), 'data-pp-bili-minute');
  if (!minuteMarked) throw new AdapterError('SCHEDULE_TIME_NOT_FOUND', `Bilibili 找不到定时时间 ${plan.parts.time}。`);
  await page.realClick('[data-pp-bili-minute="1"]');
  await sleep(350);
  await page.realClick('.time-container .section-title-content-main').catch(() => {});
  await sleep(250);
  const actual = await page.evaluate(`(() => ({
    date: String(document.querySelector('.time-picker .date-picker-date .date-show')?.innerText || '').trim(),
    time: String(document.querySelector('.time-picker .date-picker-timer .date-show')?.innerText || '').trim(),
  }))()`);
  if (actual.date !== plan.parts.date || actual.time !== plan.parts.time) {
    throw new AdapterError('SCHEDULE_NOT_APPLIED', 'Bilibili 定时日期或时间未完整生效。', { actual, expected: { date: plan.parts.date, time: plan.parts.time } });
  }
}


export async function submitPreparedBilibili(page, ctx, plan) {
  const uploadReady = await page.waitFor(`(() => {
    const text = String(document.body ? document.body.innerText : '');
    return /上传完成/.test(text) || Boolean(document.querySelector('.file-item-content-progress-inner.success'));
  })()`, { timeoutMs: 30 * 60 * 1000, intervalMs: 2000, label: 'Bilibili 视频上传完成' }).then(() => true).catch(() => false);
  if (!uploadReady) throw new AdapterError('UPLOAD_TIMEOUT', '等待 Bilibili 视频上传完成超时。');
  const wantedCategory = resolveBilibiliCategory(ctx?.episode?.meta, ctx?.show);
  const categoryNow = await readBilibiliCategory(page);
  if (categoryNow.found && categoryNow.value !== wantedCategory) {
    throw new AdapterError('CATEGORY_NOT_APPLIED', `提交前核对发现 Bilibili 分区为“${categoryNow.value || '未选择'}”，预期为“${wantedCategory}”。`, { actual: categoryNow.value, expected: wantedCategory });
  }
  if (plan.scheduled) {
    const actual = await page.evaluate(`(() => ({
      active: Boolean(document.querySelector('.time-container .switch-container.switch-container-active')),
      date: String(document.querySelector('.time-picker .date-picker-date .date-show')?.innerText || '').trim(),
      time: String(document.querySelector('.time-picker .date-picker-timer .date-show')?.innerText || '').trim(),
    }))()`);
    if (!actual.active || actual.date !== plan.parts.date || actual.time !== plan.parts.time) {
      throw new AdapterError('SCHEDULE_NOT_APPLIED', '提交前核对发现 Bilibili 定时设置未生效。', actual);
    }
  }
  const beforeUrl = await currentUrl(page);
  const clicked = await page.evaluate(`(() => {
    const button = document.querySelector('button.submit-add,.submit-add');
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return { clicked: false, text: String(button?.innerText || '') };
    button.click();
    return { clicked: true, text: String(button.innerText || '').trim() };
  })()`);
  if (!clicked.clicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到可用的 Bilibili 投稿按钮。', clicked);
  ctx.log('info', `Bilibili：已点击“${clicked.text || '投稿'}”，等待平台响应`);

  let confirmed = false;
  let lastText = '';
  for (let attempt = 0; attempt < 45; attempt++) {
    await sleep(1500);
    const state = await page.evaluate(`(() => ({ url: location.href, text: String(document.body ? document.body.innerText : '') }))()`).catch(() => ({ url: '', text: '' }));
    lastText = state?.text || '';
    const confirmButton = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const dialogs = [...document.querySelectorAll('.bcc-dialog,.modal,.dialog')].filter(visible).filter((el) => /投稿|提交|确认/.test(el.innerText || ''));
      for (const dialog of dialogs) {
        const button = [...dialog.querySelectorAll('button,.bcc-button')].filter(visible).find((el) => /^(确认投稿|继续投稿|确认提交)$/.test((el.innerText || '').trim()));
        if (button) { button.click(); return true; }
      }
      return false;
    })()`).catch(() => false);
    if (confirmButton) { ctx.log('info', 'Bilibili：已确认投稿弹窗'); continue; }
    if (state.url && state.url !== beforeUrl && !/\/platform\/upload\/video\/frame/i.test(state.url)) { confirmed = true; break; }
    if (/投稿成功|稿件投递成功|稿件已提交|定时发布成功|发布成功/.test(state.text)) { confirmed = true; break; }
    if (/投稿失败|提交失败|请填写|请选择.*声明|定时时间不可用/.test(state.text) && attempt > 5) {
      throw new AdapterError('PLATFORM_REJECTED', 'Bilibili 拒绝了本次投稿，请在浏览器中查看表单提示。', { tail: state.text.slice(-1000) });
    }
  }
  if (!confirmed) throw new AdapterError('SUBMIT_UNVERIFIED', '已点击投稿，但页面没有出现成功状态或离开投稿页。请在浏览器中核对。', { tail: String(lastText || '').slice(-1200) });
  return {
    status: plan.scheduled ? 'scheduled' : 'submitted',
    pageId: page.id,
    url: await currentUrl(page),
    message: plan.scheduled ? `Bilibili 已提交定时发布，发布时间为 ${plan.parts.date} ${plan.parts.time}。` : 'Bilibili 已提交投稿。',
  };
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
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    requireFile(ctx.files.video, '视频');
    requireFile(ctx.files.cover, '主封面');
    const page = await ctx.browser.openFreshPage(UPLOAD_URL, /member\.bilibili\.com\/platform\/upload\/video/i);
    ctx.attachPage(page);
    await sleep(2000);
    await assertNotLogin(page, 'bilibili', 'Bilibili 登录已失效，请先在专用浏览器中登录。');

    ctx.log('info', 'Bilibili：已打开视频投稿页');
    await setFileInput(page, { kind: 'video', filePath: ctx.files.video, label: 'Bilibili 视频', timeoutMs: 30000 });
    ctx.log('info', 'Bilibili：已选择 video.mp4，等待投稿表单');

    await fillField(page, {
      marker: 'Bilibili 标题',
      selectors: ['input[placeholder*="标题"]', 'input[placeholder*="稿件"]', '.video-title input', '.title-input input', 'input[maxlength="80"]'],
      hints: '标题|title',
      value: ctx.episode.meta.title,
      timeoutMs: 30 * 60 * 1000,
    });
    await fillField(page, {
      marker: 'Bilibili 简介',
      selectors: ['textarea[placeholder*="简介"]', 'textarea[placeholder*="描述"]', 'textarea[name*="desc"]', '.ql-editor', '[contenteditable="true"][data-placeholder*="简介"]', '[contenteditable="true"][data-placeholder*="描述"]'],
      hints: '简介|描述|description',
      value: ctx.episode.description,
      required: false,
      timeoutMs: 8000,
    });

    const warnings = [];
    const collection = await selectBilibiliCollection(page, ctx);
    if (!['selected', 'skipped'].includes(collection.status)) {
      throw new AdapterError('COLLECTION_NOT_SELECTED', collection.warnings.join(' ') || 'Bilibili 合集未能自动选择。', { status: collection.status, actual: collection.actual || null });
    }
    warnings.push(...collection.warnings);

    const category = await selectBilibiliCategory(page, ctx);
    ctx.log('info', `Bilibili：已选择分区“${category.category}”`);

    const topics = await selectBilibiliTopics(page, ctx.episode.meta.tags);
    warnings.push(...topics.warnings);
    if (topics.selected) ctx.log('info', `Bilibili：已处理 ${topics.selected}/${topics.total} 个标签（话题 ${topics.topicCount || 0}，普通标签 ${topics.tagCount || 0}）`);
    if (topics.removedExtras?.length) ctx.log('info', `Bilibili：已移除多余标签 ${topics.removedExtras.join('、')}`);
    else if (ctx.episode.meta.tags?.length) throw new AdapterError('TAGS_NOT_APPLIED', 'Bilibili 未能添加任何标签或话题。', topics);

    await setCreationDeclaration(page, ctx.episode.meta.ai_generated);
    const coverUploaded = await setBilibiliCover(page, ctx.files.cover);
    if (!coverUploaded) throw new AdapterError('COVER_NOT_UPLOADED', 'Bilibili 封面未能完成上传，请在浏览器中核对。');
    await setBilibiliSchedule(page, plan);

    const optionSummary = plan.scheduled ? `定时 ${plan.parts.date} ${plan.parts.time}` : '立即发布';
    ctx.log('info', `Bilibili：视频、标题、简介、封面、合集、分区、标签、创作声明与${optionSummary}已准备，尚未点击投稿`);
    return {
      status: 'prepared',
      pageId: page.id,
      warnings,
      message: warnings.length ? warnings.join(' ') : `已准备 Bilibili 投稿表单并设为${optionSummary}，请核对后提交。`,
    };
  },

  async publish(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    await this.prepare(ctx);
    const page = await ctx.findPage(/member\.bilibili\.com\/platform\/upload\/video/i);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', 'Bilibili 投稿页已关闭，请重新准备。');
    return submitPreparedBilibili(page, ctx, plan);
  },
};

