import { sleep } from '../browser.mjs';
import { AdapterError, clickButtonByText, hasLoginPrompts, pageText } from './common.mjs';
import { assertSupportedPublishOptions, pad2, resolvePublishPlan } from '../publish-mode.mjs';

function podcastId(show) {
  const cfg = show.platforms?.xiaoyuzhou || {};
  const raw = String(cfg.podcast_id || cfg.show_url || '').trim();
  if (raw && /^[A-Za-z0-9_-]{8,}$/.test(raw)) return raw;
  const match = raw.match(/\/podcast\/([^/?#]+)/i);
  return match?.[1] || '';
}

function managementUrl(id) {
  return `https://podcaster.xiaoyuzhoufm.com/podcast/${encodeURIComponent(id)}/episode`;
}

async function collapseUploadPanel(page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const clicked = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && !el.disabled && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const labels = ['收起', '完成', '确定'];
      const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(visible);
      for (const label of labels) {
        const target = buttons.find((item) => normalize(item.innerText || item.textContent) === label);
        if (target) { target.click(); return label; }
      }
      return '';
    })()`).catch(() => '');
    if (!clicked) return '';
    await sleep(700);
    const stillOpen = await page.evaluate(`Boolean([...document.querySelectorAll('[role="dialog"]')].find((el) => el.getClientRects().length > 0 && /上传播客/.test(el.innerText || '')))`).catch(() => false);
    if (!stillOpen) return clicked;
  }
  return 'clicked';
}

async function confirmCoverCrop(page) {
  const cropState = () => page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => /单集封面裁切/.test(normalize(el.innerText || '')));
    if (!dialog) return { open: false };
    const button = [...dialog.querySelectorAll('button')].filter(visible).find((el) => normalize(el.innerText || el.textContent) === '裁切');
    if (button) button.setAttribute('data-pp-xy-crop', '1');
    return { open: true, ready: Boolean(button && !button.disabled) };
  })()`).catch(() => ({ open: false }));

  let appeared = false;
  for (let attempt = 0; attempt < 12; attempt++) {
    const state = await cropState();
    if (state.open) { appeared = true; break; }
    await sleep(300);
  }
  if (!appeared) return true;

  for (let attempt = 0; attempt < 3; attempt++) {
    const state = await cropState();
    if (!state.open) return true;
    if (state.ready) {
      await page.realClick('[data-pp-xy-crop="1"]').catch(async () => {
        await page.evaluate(`document.querySelector('[data-pp-xy-crop="1"]')?.click()`).catch(() => {});
      });
    }
    for (let wait = 0; wait < 30; wait++) {
      await sleep(500);
      const now = await cropState();
      if (!now.open) return true;
    }
  }
  return false;
}

async function setAiDeclaration(page, aiGenerated) {
  const wanted = Boolean(aiGenerated);
  const state = await page.evaluate(`(() => {
    const section = document.querySelector('[data-sentry-source-file="EpisodeAISettingSection.tsx"]')
      || [...document.querySelectorAll('div,section')].find((el) => /本音频为 AI 生成/.test(el.innerText || '') && el.querySelector('input[role="switch"]'));
    const input = section?.querySelector('input[role="switch"]');
    if (!input) return { found: false, checked: null };
    const before = Boolean(input.checked);
    if (before !== ${wanted}) input.click();
    return { found: true, before };
  })()`);
  if (!state?.found) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙“本音频为 AI 生成”开关。');
  await sleep(350);
  const checked = await page.evaluate(`(() => {
    const section = document.querySelector('[data-sentry-source-file="EpisodeAISettingSection.tsx"]')
      || [...document.querySelectorAll('div,section')].find((el) => /本音频为 AI 生成/.test(el.innerText || '') && el.querySelector('input[role="switch"]'));
    return Boolean(section?.querySelector('input[role="switch"]')?.checked);
  })()`);
  if (checked !== wanted) throw new AdapterError('OPTION_NOT_APPLIED', `小宇宙 AI 声明未能设置为“${wanted ? '是' : '否'}”。`);
}

const MONTH_NAMES = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];

function dayLabel(parts) {
  return `${parts.day} ${MONTH_NAMES[parts.month - 1]} ${parts.year}`;
}

async function setSchedule(page, plan) {
  const rowExpression = `[...document.querySelectorAll('[data-sentry-source-file="SchedulePublicationTimingPicker.tsx"]')].find((el) => /定时发布/.test(el.innerText || ''))`;
  const initial = await page.evaluate(`(() => {
    const row = ${rowExpression};
    const input = row?.querySelector('input[role="switch"]');
    if (!input) return null;
    return { checked: Boolean(input.checked), active: row.getAttribute('data-active') === 'true' };
  })()`);
  if (!initial) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙“定时发布”开关。');

  if (!plan.scheduled) {
    if (initial.checked) {
      await page.evaluate(`(() => { const row = ${rowExpression}; row?.querySelector('input[role="switch"]')?.click(); return true; })()`);
      await sleep(350);
    }
    return;
  }

  if (!initial.checked) {
    await page.evaluate(`(() => { const row = ${rowExpression}; row?.querySelector('input[role="switch"]')?.click(); return true; })()`);
  }
  await page.waitFor(`Boolean([...document.querySelectorAll('[role="dialog"]')].find((el) => el.getClientRects().length > 0 && el.querySelector('.mantine-InlineDateTimePicker-root')))`, { timeoutMs: 5000, label: '小宇宙定时日期面板' });
  await sleep(250);

  const { year, month, day, hour, minute } = plan.parts;
  const today = new Date();
  const monthAdvance = Math.max(0, (year - today.getFullYear()) * 12 + (month - (today.getMonth() + 1)));
  for (let attempt = 0; attempt < monthAdvance; attempt++) {
    const moved = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => el.querySelector('.mantine-InlineDateTimePicker-root'));
      const next = dialog?.querySelector('button[data-direction="next"]');
      if (!next || next.disabled) return false;
      next.click();
      return true;
    })()`);
    if (!moved) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `小宇宙日期面板无法翻到 ${year}-${pad2(month)}。`);
    await sleep(180);
  }
  const dayClicked = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => el.querySelector('.mantine-InlineDateTimePicker-root'));
    if (!dialog) return false;
    const days = [...dialog.querySelectorAll('button.mantine-InlineDateTimePicker-day')].filter((el) => !el.disabled && visible(el));
    const target = days.find((el) => String(el.getAttribute('aria-label') || '').trim() === ${JSON.stringify(dayLabel(plan.parts))});
    if (!target) return false;
    document.querySelectorAll('[data-pp-xy-day]').forEach((el) => el.removeAttribute('data-pp-xy-day'));
    target.setAttribute('data-pp-xy-day', '1');
    return true;
  })()`);
  if (!dayClicked) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `小宇宙日期面板中找不到目标日期 ${plan.parts.date}。`);
  await page.realClick('[data-pp-xy-day="1"]');
  await sleep(250);

  const timeValues = [pad2(hour), pad2(minute)];
  const timeSet = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => el.querySelector('.mantine-InlineDateTimePicker-root'));
    const inputs = dialog ? [...dialog.querySelectorAll('input.mantine-TimePicker-field')] : [];
    if (inputs.length < 2) return false;
    const values = ${JSON.stringify(timeValues)};
    inputs.slice(0, 2).forEach((el, index) => {
      const value = values[index];
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, value); else el.value = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
    });
    return true;
  })()`);
  if (!timeSet) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙定时时间输入框。');
  await sleep(350);

  const pending = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => el.querySelector('.mantine-InlineDateTimePicker-root'));
    const selected = dialog?.querySelector('button.mantine-InlineDateTimePicker-day[data-selected="true"]');
    const inputs = dialog ? [...dialog.querySelectorAll('input.mantine-TimePicker-field')].slice(0, 2).map((el) => String(el.value || '').trim()) : [];
    return { label: String(selected?.getAttribute('aria-label') || '').trim(), inputs };
  })()`);
  if (pending.label !== dayLabel(plan.parts) || pending.inputs[0] !== timeValues[0] || pending.inputs[1] !== timeValues[1]) {
    throw new AdapterError('SCHEDULE_NOT_APPLIED', '小宇宙定时日期或时间没有按预期填入。', { expected: { label: dayLabel(plan.parts), time: timeValues }, actual: pending });
  }

  const submitted = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => el.querySelector('.mantine-InlineDateTimePicker-root'));
    const button = dialog?.querySelector('button.mantine-InlineDateTimePicker-submitButton');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!submitted) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙定时时间确认按钮。');
  await sleep(650);

  const applied = await page.evaluate(`(() => {
    const row = ${rowExpression};
    const switchInput = row?.querySelector('input[role="switch"]');
    return {
      active: row?.getAttribute('data-active') === 'true',
      text: String(row?.innerText || '').replace(/\\s+/g, ' ').trim(),
      hasSwitch: Boolean(switchInput),
      checked: Boolean(switchInput?.checked),
    };
  })()`);
  const appliedOk = applied.active && /定时发布/.test(applied.text) && !/立即发布/.test(applied.text) && (!applied.hasSwitch || applied.checked);
  if (!appliedOk) throw new AdapterError('SCHEDULE_NOT_APPLIED', '小宇宙定时发布时间未能保存到表单。', applied);

  const reopened = await page.evaluate(`(() => {
    const button = document.querySelector('button[aria-label="编辑定时发布"]');
    if (!button) return false;
    button.click();
    return true;
  })()`).catch(() => false);
  if (reopened) {
    await page.waitFor(`Boolean([...document.querySelectorAll('[role="dialog"]')].find((el) => el.getClientRects().length > 0 && el.querySelector('.mantine-InlineDateTimePicker-root')))`, { timeoutMs: 5000, label: '小宇宙定时编辑面板' });
    await sleep(250);
    const verified = await page.evaluate(`(() => {
      const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
      const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible).find((el) => el.querySelector('.mantine-InlineDateTimePicker-root'));
      const selected = dialog?.querySelector('button.mantine-InlineDateTimePicker-day[data-selected="true"]');
      const inputs = dialog ? [...dialog.querySelectorAll('input.mantine-TimePicker-field')].slice(0, 2).map((el) => String(el.value || '').trim()) : [];
      return { label: String(selected?.getAttribute('aria-label') || '').trim(), inputs };
    })()`);
    await page.realClick('input[name="title"]').catch(() => {});
    await sleep(250);
    if (verified.label !== dayLabel(plan.parts) || verified.inputs[0] !== timeValues[0] || verified.inputs[1] !== timeValues[1]) {
      throw new AdapterError('SCHEDULE_NOT_APPLIED', '小宇宙保存的定时发布时间与预期不一致。', { expected: { label: dayLabel(plan.parts), time: timeValues }, actual: verified });
    }
  }
}

function resultMessage(plan, found, name) {
  if (plan.scheduled) return found
    ? `${name}已以定时发布状态提交，发布时间为 ${plan.parts.date} ${plan.parts.time}。`
    : `${name}已提交定时发布，但管理列表暂未确认标题；请稍后刷新核对。`;
  return found ? '管理列表中已看到该单集。' : '已提交，但列表中暂未确认，请稍后刷新。';
}

export const xiaoyuzhou = {
  id: 'xiaoyuzhou',
  name: '小宇宙',
  loginUrl: 'https://podcaster.xiaoyuzhoufm.com/podcast',
  experimental: true,

  async checkLogin({ browser }) {
    const page = await browser.openPage(this.loginUrl, /podcaster\.xiaoyuzhoufm\.com\/podcast\/?(?:\?|$)/i);
    await sleep(1200);
    const url = await page.evaluate('location.href').catch(() => '');
    const text = await pageText(page);
    const loggedIn = !/accounts\.xiaoyuzhoufm\.com/i.test(url) && (/创建节目|内容管理|节目设置/.test(text) || !hasLoginPrompts(text));
    return { loggedIn, url, message: loggedIn ? '已登录' : '需要登录', page };
  },

  async prepare(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    const pid = podcastId(ctx.show);
    if (!pid) throw new AdapterError('CONFIG_REQUIRED', '请先在设置中填写小宇宙节目管理链接或 podcast_id。');
    const page = await ctx.browser.openFreshPage(managementUrl(pid), /podcaster\.xiaoyuzhoufm\.com\/podcast\//i);
    ctx.attachPage(page);
    await sleep(1200);
    const listText = await pageText(page);
    if (listText.includes(String(ctx.episode.meta.title || '')) && ctx.episode.meta.title) {
      throw new AdapterError('DUPLICATE_TITLE', '小宇宙管理列表中已出现相同标题，已停止以避免重复创建。');
    }
    await page.navigate(`${managementUrl(pid)}/create?isMediaUploadPopupOpen=true`);
    await sleep(1200);
    const currentUrl = await page.evaluate('location.href').catch(() => '');
    if (/accounts\.xiaoyuzhoufm\.com|login/i.test(currentUrl)) throw new AdapterError('LOGIN_REQUIRED', '小宇宙登录已失效，请点击“打开登录”。');
    ctx.log('info', '小宇宙：已打开发布页');
    await page.waitFor('Boolean(document.querySelector(\'input[type="file"][accept*="audio"]\'))', { timeoutMs: 20000, label: '小宇宙音频上传控件' });
    await page.setFile('input[type="file"][accept*="audio"]', ctx.files.audio);
    ctx.log('info', '小宇宙：已选择音频，等待上传完成');
    const uploadStarted = Date.now();
    let uploaded = false;
    let lastMessage = '';
    while (Date.now() - uploadStarted < 30 * 60 * 1000) {
      const state = await page.evaluate(`(() => {
        const flat = String(document.body ? document.body.innerText : '').replace(/\\s+/g, ' ');
        return {
          uploading: /上传中心/.test(flat),
          durationReady: /音频\\s*·\\s*\\d+:\\d{2}/.test(flat),
          successText: /上传成功|上传完成/.test(flat),
          failed: /上传失败|上传出错/.test(flat),
          tail: flat.slice(-500),
        };
      })()`);
      lastMessage = state.tail;
      if (state.failed) throw new AdapterError('UPLOAD_FAILED', '小宇宙提示音频上传失败。');
      if (state.successText || state.durationReady) { uploaded = true; break; }
      await sleep(2000);
    }
    if (!uploaded) throw new AdapterError('UPLOAD_TIMEOUT', '小宇宙音频上传超时，请检查浏览器页面。', { lastMessage });
    await sleep(700);
    await collapseUploadPanel(page);
    const uploadDialogClosed = await page.waitFor(`!Boolean([...document.querySelectorAll('[role="dialog"]')].find((el) => el.getClientRects().length > 0 && /上传播客/.test(el.innerText || '')))`, { timeoutMs: 8000, label: '小宇宙上传弹窗关闭' }).then(() => true).catch(() => false);
    if (!uploadDialogClosed) throw new AdapterError('UPLOAD_DIALOG_STUCK', '小宇宙上传弹窗没有自动收起，请手动点击“收起”后重试。');
    await page.waitFor('Boolean(document.querySelector(\'input[name="title"]\'))', { timeoutMs: 30000, label: '小宇宙标题输入框' });
    await page.fillInput('input[name="title"]', ctx.episode.meta.title);
    const descOk = await page.fillEditable('.tiptap', ctx.episode.description);
    if (!descOk) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙简介编辑区。');
    const coverInput = await page.evaluate(`Boolean(document.querySelector('[name="image"] input[type="file"]'))`);
    if (!coverInput) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙封面输入控件。');
    await page.setFile('[name="image"] input[type="file"]', ctx.files.squareCover);
    const coverConfirmed = await confirmCoverCrop(page);
    if (!coverConfirmed) throw new AdapterError('COVER_CROP_NOT_CONFIRMED', '小宇宙封面裁切弹窗未能完成确认，请手动核对封面。');
    await setAiDeclaration(page, ctx.episode.meta.ai_generated);
    await setSchedule(page, plan);
    const optionSummary = plan.scheduled ? `定时 ${plan.parts.date} ${plan.parts.time}` : '立即发布';
    ctx.log('info', `小宇宙：音频、标题、简介、封面与${optionSummary}已填入，尚未点击创建`);
    return { status: 'prepared', pageId: page.id, message: `已填入表单并设为${optionSummary}，请在浏览器窗口核对后点击“创建”。` };
  },

  async publish(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    await this.prepare(ctx);
    const page = await ctx.findPage(/podcaster\.xiaoyuzhoufm\.com/);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', '小宇宙发布页已关闭，请重新准备。');
    const agreed = await page.evaluate(`(() => {
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
      const describe = (input) => normalize(input.closest('label')?.innerText || input.parentElement?.parentElement?.innerText || input.parentElement?.innerText || '');
      const target = boxes.find((input) => /服务协议|创作中心/.test(describe(input))) || boxes.at(-1);
      if (!target) return false;
      if (!target.checked) target.click();
      return target.checked;
    })()`);
    if (!agreed) throw new AdapterError('TERMS_CONFIRM_REQUIRED', '无法确认小宇宙服务协议勾选框，请手动检查。');
    await clickButtonByText(page, '创建');
    ctx.log('info', '小宇宙：已点击“创建”，等待平台响应');
    await sleep(3000);
    const url = await page.evaluate('location.href').catch(() => '');
    if (/\/episode\/create/i.test(url)) {
      const text = await pageText(page);
      if (/错误|失败|必填|请选择/.test(text)) throw new AdapterError('PLATFORM_REJECTED', '小宇宙没有接受本次提交，请在浏览器中查看提示。');
    }
    await page.navigate(managementUrl(podcastId(ctx.show)));
    const title = String(ctx.episode.meta.title || '');
    const found = await page.waitFor(`document.body?.innerText.includes(${JSON.stringify(title)})`, { timeoutMs: 30000, intervalMs: 1500, label: '小宇宙管理列表标题' }).then(() => true).catch(() => false);
    return {
      status: plan.scheduled ? (found ? 'scheduled' : 'scheduled_unverified') : (found ? 'submitted' : 'submitted_unverified'),
      pageId: page.id,
      message: resultMessage(plan, found, '小宇宙'),
    };
  },
};
