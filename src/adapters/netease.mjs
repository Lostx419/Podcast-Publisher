import { sleep } from '../browser.mjs';
import { AdapterError, hasLoginPrompts, pageText } from './common.mjs';
import { assertSupportedPublishOptions, pad2, resolvePublishPlan } from '../publish-mode.mjs';

const LOGIN_URL = 'https://music.163.com/st/ncreator';
const UPLOAD_URL = 'https://music.163.com/st/ncreator/upload?userType=3';

function managementUrl(show) {
  const id = String(show.platforms?.netease?.voicelist_id || '').trim();
  return `https://music.163.com/st/ncreator/manage/voice/manage${id ? `?voicelistId=${encodeURIComponent(id)}` : ''}`;
}

async function markAndRealClick(page, expression, marker = '1') {
  const marked = await page.evaluate(`(() => {
    document.querySelectorAll('[data-pp-nes-click]').forEach((el) => el.removeAttribute('data-pp-nes-click'));
    const el = ${expression};
    if (!el) return false;
    el.setAttribute('data-pp-nes-click', ${JSON.stringify(marker)});
    return true;
  })()`).catch(() => false);
  if (!marked) return false;
  await page.realClick(`[data-pp-nes-click="${marker}"]`);
  return true;
}

async function markAudioInput(page) {
  return page.evaluate(`(() => {
    const inputs = [...document.querySelectorAll('input[type="file"]')];
    const target = document.querySelector('input.uploader') || inputs.find((item) => /mp3|m4a|wav|audio/i.test(item.accept || '')) || document.querySelector('.uploader input[type="file"]');
    if (!target) return false;
    target.setAttribute('data-pp-audio', '1');
    return true;
  })()`);
}

async function markCoverInput(page) {
  return page.evaluate(`(() => {
    const inputs = [...document.querySelectorAll('input[type="file"]')];
    const target = document.querySelector('input.cover-input') || inputs.find((item) => /jpg|jpeg|png|image/i.test(item.accept || ''));
    if (!target) return false;
    target.setAttribute('data-pp-cover', '1');
    return true;
  })()`);
}

async function clickSaveDialog(page) {
  return page.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button,a,[role="button"]')];
    const target = buttons.find((item) => /^保\\s*存$/.test((item.innerText || item.textContent || '').replace(/\\s+/g, '')));
    if (!target) return false;
    target.click();
    return true;
  })()`);
}

async function selectPublishRadio(page, labelText) {
  const result = await page.evaluate(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, '');
    const wanted = normalize(${JSON.stringify(labelText)});
    const label = [...document.querySelectorAll('.publish-radio label.mrc-radio-label')].find((item) => normalize(item.innerText || item.textContent) === wanted);
    if (!label) return { found: false, checked: false };
    const input = label.querySelector('input.mrc-radio-input,input[type="radio"]');
    if (input && !input.checked) input.click();
    return { found: true, checked: Boolean(input?.checked) };
  })()`);
  if (!result.found) throw new AdapterError('SELECTOR_NOT_FOUND', `找不到网易云“${labelText}”选项。`);
  await sleep(350);
  const checked = await page.evaluate(`(() => {
    const normalize = (value) => String(value || '').replace(/\\s+/g, '');
    const wanted = normalize(${JSON.stringify(labelText)});
    const label = [...document.querySelectorAll('.publish-radio label.mrc-radio-label')].find((item) => normalize(item.innerText || item.textContent) === wanted);
    return Boolean(label?.querySelector('input.mrc-radio-input,input[type="radio"]')?.checked);
  })()`);
  if (!checked) throw new AdapterError('OPTION_NOT_APPLIED', `网易云“${labelText}”没有成功选中。`);
}

async function selectCalendarDay(page, parts) {
  const isCalendarOpen = () => page.evaluate(`Boolean([...document.querySelectorAll('ul')].filter((el) => el.getClientRects().length > 0).find((ul) => /^日\\s*一\\s*二\\s*三\\s*四\\s*五\\s*六/.test((ul.innerText || '').replace(/\\s+/g, ' ').trim())))`);
  if (!(await isCalendarOpen())) await page.realClick('.publish-picker input[placeholder="请选择日期"]');
  await page.waitFor(`Boolean([...document.querySelectorAll('ul')].filter((el) => el.getClientRects().length > 0).find((ul) => /^日\\s*一\\s*二\\s*三\\s*四\\s*五\\s*六/.test((ul.innerText || '').replace(/\\s+/g, ' ').trim())))`, { timeoutMs: 5000, label: '网易云日期面板' });
  await sleep(250);

  const targetLabel = `${parts.year}-${pad2(parts.month)}`;
  let monthReady = false;
  for (let attempt = 0; attempt < 24; attempt++) {
    const title = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const ul = [...document.querySelectorAll('ul')].filter(visible).filter((item) => /^日\\s*一\\s*二\\s*三\\s*四\\s*五\\s*六/.test(normalize(item.innerText))).at(-1);
      const header = ul?.parentElement?.parentElement?.firstElementChild;
      return String(header?.children?.[2]?.innerText || '').trim();
    })()`);
    if (title === targetLabel) { monthReady = true; break; }
    const match = /^(\d{4})-(\d{1,2})$/.exec(title);
    if (!match) break;
    const currentMonth = Number(match[1]) * 12 + (Number(match[2]) - 1);
    const targetMonth = parts.year * 12 + (parts.month - 1);
    const arrowIndex = targetMonth > currentMonth ? 3 : 1;
    const moved = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const ul = [...document.querySelectorAll('ul')].filter(visible).filter((item) => /^日\\s*一\\s*二\\s*三\\s*四\\s*五\\s*六/.test(normalize(item.innerText))).at(-1);
      const header = ul?.parentElement?.parentElement?.firstElementChild;
      const arrow = header?.children?.[${arrowIndex}];
      if (!arrow) return false;
      arrow.click();
      return true;
    })()`);
    if (!moved) break;
    await sleep(320);
  }
  if (!monthReady) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `网易云日期面板无法翻到 ${targetLabel}。`);
  const daySelected = await markAndRealClick(page, `(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const ul = [...document.querySelectorAll('ul')].filter(visible).filter((item) => /^日\\s*一\\s*二\\s*三\\s*四\\s*五\\s*六/.test((item.innerText || '').replace(/\\s+/g, ' ').trim())).at(-1);
    if (!ul) return null;
    const cells = [...ul.querySelectorAll('li')].slice(7);
    const firstWeekday = new Date(${parts.year}, ${parts.month - 1}, 1).getDay();
    return cells[firstWeekday + ${parts.day - 1}] || null;
  })()`, 'day').catch(() => false);
  if (!daySelected) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `网易云日期面板中找不到 ${parts.date}。`);
  await sleep(450);
  const value = await page.evaluate(`document.querySelector('.publish-picker input[placeholder="请选择日期"]')?.value || ''`);
  if (value !== parts.date) throw new AdapterError('SCHEDULE_NOT_APPLIED', `网易云日期未设置为 ${parts.date}。`, { actual: value });
}

async function selectTimePart(page, index, value) {
  const selectExpression = `[...document.querySelectorAll('.publish-picker .mc-select')].filter((el) => el.getClientRects().length > 0)[${index}]`;
  const opened = await markAndRealClick(page, selectExpression, `select-${index}`).catch(() => false);
  if (!opened) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云定时小时或分钟选择框。');
  await sleep(300);
  const optionSelected = await markAndRealClick(page, `(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    return [...document.querySelectorAll('.mc-select-option')].filter(visible).find((el) => {
      const match = String(el.innerText || el.textContent || '').match(/\\d+/);
      return match && Number(match[0]) === ${value};
    }) || null;
  })()`, `option-${index}`).catch(() => false);
  if (!optionSelected) throw new AdapterError('SCHEDULE_TIME_NOT_FOUND', `找不到网易云定时时间选项 ${pad2(value)}。`);
  await sleep(300);
}

async function setSchedule(page, plan) {
  if (!plan.scheduled) {
    await selectPublishRadio(page, '立即发布');
    return;
  }
  await selectPublishRadio(page, '定时发布');
  await page.waitFor(`Boolean(document.querySelector('.publish-picker'))`, { timeoutMs: 5000, label: '网易云定时选择器' });
  await selectCalendarDay(page, plan.parts);
  await selectTimePart(page, 0, plan.parts.hour);
  await selectTimePart(page, 1, plan.parts.minute);
  const actual = await page.evaluate(`(() => ({
    date: document.querySelector('.publish-picker input[placeholder="请选择日期"]')?.value || '',
    values: [...document.querySelectorAll('.publish-picker .m-select-input')].map((el) => Number((el.innerText || '').replace(/[^0-9]/g, ''))),
  }))()`);
  if (actual.date !== plan.parts.date || actual.values[0] !== plan.parts.hour || actual.values[1] !== plan.parts.minute) {
    throw new AdapterError('SCHEDULE_NOT_APPLIED', '网易云定时日期或时间未完整生效。', { actual, expected: plan.parts });
  }
}

async function setAiAndPrivacy(page, meta) {
  const aiValue = meta.ai_generated ? 'true' : 'false';
  const aiClicked = await page.evaluate(`(() => {
    const input = document.querySelector('input[name="aiGenerated"][value="${aiValue}"]');
    if (!input) return false;
    if (!input.checked) input.click();
    return true;
  })()`);
  if (!aiClicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云 AI 内容声明选项。');
  await sleep(200);

  const wantPrivate = meta.privacy === 'private';
  const privacy = await page.evaluate(`(() => {
    const label = [...document.querySelectorAll('label.n-checkbox-wrapper')].find((el) => /隐私单集|隐私/.test(el.innerText || ''));
    const input = label?.querySelector('input.rc-checkbox-input,input[type="checkbox"]');
    if (!input) return { found: false, checked: false };
    if (input.checked !== ${wantPrivate}) input.click();
    return { found: true, before: Boolean(input.checked) };
  })()`);
  if (wantPrivate && !privacy.found) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云“设为隐私单集”复选框。');
  if (privacy.found) {
    await sleep(200);
    const checked = await page.evaluate(`(() => {
      const label = [...document.querySelectorAll('label.n-checkbox-wrapper')].find((el) => /隐私单集|隐私/.test(el.innerText || ''));
      return Boolean(label?.querySelector('input.rc-checkbox-input,input[type="checkbox"]')?.checked);
    })()`);
    if (checked !== wantPrivate) throw new AdapterError('OPTION_NOT_APPLIED', '网易云隐私选项未能按设置生效。');
  }
}

async function waitForAudioUpload(page) {
  const started = Date.now();
  let last = {};
  while (Date.now() - started < 30 * 60 * 1000) {
    const state = await page.evaluate(`(() => {
      const card = document.querySelector('.u-voice-card');
      const text = String(card ? card.innerText : '').replace(/\\s+/g, ' ');
      const bar = document.querySelector('.u-voice-card .upload-progress');
      return {
        text: text.slice(0, 160),
        progress: bar ? String(bar.style?.width || '') : '',
        done: /上传成功/.test(text),
        failed: /上传失败/.test(text),
      };
    })()`).catch(() => ({}));
    last = state || {};
    if (last.failed) throw new AdapterError('UPLOAD_FAILED', '网易云音乐提示音频上传失败。', last);
    if (last.done) return last;
    await sleep(1500);
  }
  throw new AdapterError('UPLOAD_TIMEOUT', '网易云音乐音频上传超时，请检查浏览器页面。', last);
}

export const netease = {
  id: 'netease',
  name: '网易云音乐',
  loginUrl: LOGIN_URL,
  experimental: true,

  async checkLogin({ browser }) {
    const page = await browser.openPage(LOGIN_URL, /music\.163\.com\/st\/ncreator/i);
    await sleep(1500);
    const url = await page.evaluate('location.href').catch(() => '');
    const text = await pageText(page);
    const loggedIn = /发布作品/.test(text) && !hasLoginPrompts(text) && !/扫码登录/.test(text);
    return { loggedIn, url, message: loggedIn ? '已登录' : '需要登录', page };
  },

  async prepare(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    const statePage = await ctx.browser.openPage(managementUrl(ctx.show), /music\.163\.com\/st\/ncreator\/manage/i);
    await sleep(1500);
    if (hasLoginPrompts(await pageText(statePage))) throw new AdapterError('LOGIN_REQUIRED', '网易云音乐登录已失效，请扫码登录。');
    const listText = await pageText(statePage);
    if (listText.includes(String(ctx.episode.meta.title || '')) && ctx.episode.meta.title) {
      throw new AdapterError('DUPLICATE_TITLE', '网易云作品管理中已出现相同标题，已停止以避免重复创建。');
    }
    const page = await ctx.browser.openFreshPage(UPLOAD_URL, /music\.163\.com\/st\/ncreator\/upload/i);
    ctx.attachPage(page);
    await sleep(1800);
    if (hasLoginPrompts(await pageText(page))) throw new AdapterError('LOGIN_REQUIRED', '网易云音乐登录已失效，请扫码登录。');
    if (!(await markAudioInput(page))) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云音频上传控件。');
    await page.setFile('[data-pp-audio="1"]', ctx.files.audio);
    ctx.log('info', '网易云音乐：已选择音频，等待平台完成上传');
    await waitForAudioUpload(page);
    ctx.log('info', '网易云音乐：音频上传完成，开始填写单集信息');
    await page.waitFor('Boolean(document.querySelector(\'input[name="name"]\'))', { timeoutMs: 60000, intervalMs: 1000, label: '网易云单集表单' });
    await page.fillInput('input[name="name"]', ctx.episode.meta.title);
    const descOk = await page.evaluate(`(() => {
      const container = document.querySelector('.ql-container');
      const quill = container?.__quill;
      if (!quill) return false;
      quill.setText(${JSON.stringify(String(ctx.episode.description || ''))}, 'user');
      return true;
    })()`);
    if (!descOk) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云简介编辑器。');
    if (await markCoverInput(page)) {
      await page.setFile('[data-pp-cover="1"]', ctx.files.squareCover);
      await sleep(1200);
      await clickSaveDialog(page);
      await sleep(700);
    } else {
      ctx.log('warning', '网易云音乐：无法定位封面控件，请手动上传方形封面');
    }
    await setAiAndPrivacy(page, ctx.episode.meta);
    await setSchedule(page, plan);
    const optionSummary = plan.scheduled ? `定时 ${plan.parts.date} ${plan.parts.time}` : '立即发布';
    ctx.log('info', `网易云音乐：音频、标题、简介、封面与${optionSummary}已填入，尚未点击提交`);
    return { status: 'prepared', pageId: page.id, message: `已填入表单并设为${optionSummary}，请在浏览器窗口核对后点击提交。` };
  },

  async publish(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    await this.prepare(ctx);
    const page = await ctx.findPage(/music\.163\.com\/st\/ncreator\/upload/i);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', '网易云发布页已关闭，请重新准备。');
    if (plan.scheduled) {
      const actual = await page.evaluate(`(() => ({
        date: document.querySelector('.publish-picker input[placeholder="请选择日期"]')?.value || '',
        values: [...document.querySelectorAll('.publish-picker .m-select-input')].map((el) => Number((el.innerText || '').replace(/[^0-9]/g, ''))),
      }))()`);
      if (actual.date !== plan.parts.date || actual.values[0] !== plan.parts.hour || actual.values[1] !== plan.parts.minute) {
        throw new AdapterError('SCHEDULE_NOT_APPLIED', '提交前核对发现网易云定时日期或时间未生效。', { actual });
      }
    }
    const ready = await page.waitFor(`(() => {
      const target = [...document.querySelectorAll('button,a,[role="button"]')].find((item) => /^提\\s*交$/.test((item.innerText || item.textContent || '').replace(/\\s+/g, '')));
      return Boolean(target && !target.disabled);
    })()`, { timeoutMs: 30 * 60 * 1000, intervalMs: 1500, label: '网易云提交按钮可用' }).then(() => true).catch(() => false);
    if (!ready) throw new AdapterError('SELECTOR_NOT_FOUND', '网易云“提交”按钮不可用（可能音频仍在上传或表单未填完整）。');
    const clicked = await page.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button,a,[role="button"]')];
      const target = buttons.find((item) => /^提\\s*交$/.test((item.innerText || item.textContent || '').replace(/\\s+/g, '')));
      if (!target || target.disabled) return false;
      target.click();
      return true;
    })()`);
    if (!clicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云“提交”按钮或按钮未启用。');
    ctx.log('info', plan.scheduled ? '网易云音乐：已点击提交，等待定时结果' : '网易云音乐：已点击提交');
    await sleep(2500);
    const redirected = await page.waitFor(`location.pathname.includes('/manage/')`, { timeoutMs: 120000, intervalMs: 2000, label: '网易云提交结果' }).then(() => true).catch(() => false);
    if (!redirected) throw new AdapterError('SUBMIT_UNVERIFIED', '已点击提交，但页面没有进入作品管理页。请在浏览器中核对是否出现必填或平台提示。');
    const text = await pageText(page);
    const found = text.includes(String(ctx.episode.meta.title || ''));
    return {
      status: plan.scheduled ? (found ? 'scheduled' : 'scheduled_unverified') : (found ? 'submitted' : 'submitted_unverified'),
      pageId: page.id,
      message: plan.scheduled
        ? (found ? `作品列表中已看到定时内容，发布时间为 ${plan.parts.date} ${plan.parts.time}。` : '已提交定时发布并跳转到作品管理页，但暂未看到标题，请稍后刷新确认。')
        : (found ? '作品列表中已看到提交内容。' : '已跳转到作品管理页，但暂未看到标题，请稍后刷新确认。'),
    };
  },
};
