import { sleep } from '../browser.mjs';
import { AdapterError, findContextWithExpression, pageText, plainTextToParagraphs } from './common.mjs';
import { assertSupportedPublishOptions, pad2, resolvePublishPlan } from '../publish-mode.mjs';

const UPLOAD_URL = 'https://studio.ximalaya.com/upload';
const LOGIN_URL = 'https://studio.ximalaya.com/lab';

async function uploadFrame(page) {
  return findContextWithExpression(page, `Boolean(document.querySelector('input[type="file"][name="file"]'))`, { timeoutMs: 30000, label: '喜马拉雅音频上传控件' });
}

async function formFrame(page, timeoutMs = 30000) {
  return findContextWithExpression(page, `Boolean(document.querySelector('input[placeholder="请输入声音标题"]'))`, { timeoutMs, label: '喜马拉雅声音表单' });
}

async function fillKindEditor(page, contextId, description) {
  const html = plainTextToParagraphs(description);
  return page.evaluate(`(() => {
    const html = ${JSON.stringify(html)};
    const instances = window.KindEditor?.instances ? Object.values(window.KindEditor.instances) : [];
    const editor = window.editor || instances.find((item) => typeof item?.html === 'function');
    if (editor && typeof editor.html === 'function') {
      editor.html(html);
      if (typeof editor.sync === 'function') editor.sync();
      return { ok: true, method: 'kindeditor-api' };
    }
    const textarea = document.querySelector('textarea[name="content"], textarea[name="intro"], textarea.ke-edit-textarea, textarea');
    const iframe = [...document.querySelectorAll('iframe')].find((item) => /ke-edit|kindeditor/i.test(item.className || item.id || ''));
    if (iframe?.contentDocument?.body) {
      iframe.contentDocument.body.innerHTML = html;
      iframe.contentDocument.body.dispatchEvent(new Event('input', { bubbles: true }));
      if (textarea) {
        textarea.value = html;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return { ok: true, method: 'iframe-dom' };
    }
    if (textarea) {
      textarea.value = html;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, method: 'textarea' };
    }
    return { ok: false, method: 'none' };
  })()`, contextId);
}

async function mouseClick(page, contextId, expression) {
  return page.evaluate(`(() => {
    const el = ${expression};
    if (!el) return false;
    el.scrollIntoView?.({ block: 'center', inline: 'center' });
    for (const type of ['mousedown', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
    return true;
  })()`, contextId);
}

async function setAiDeclaration(page, contextId, aiGenerated) {
  const value = aiGenerated ? 'true' : 'false';
  const clicked = await page.evaluate(`(() => {
    const input = document.querySelector('input[type="radio"][value="${value}"]');
    if (!input) return false;
    if (!input.checked) input.click();
    return true;
  })()`, contextId);
  if (!clicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到喜马拉雅 AI 内容声明选项。');
  await sleep(250);
  const checked = await page.evaluate(`Boolean(document.querySelector('input[type="radio"][value="${value}"]')?.checked)`, contextId);
  if (!checked) throw new AdapterError('OPTION_NOT_APPLIED', `喜马拉雅 AI 声明未能设置为“${aiGenerated ? '是' : '否'}”。`);
}

async function setSchedule(page, contextId, plan) {
  const switchState = await page.evaluate(`document.querySelector('button.time-select-rule-switch')?.getAttribute('aria-checked') === 'true'`, contextId);
  if (!plan.scheduled) {
    if (switchState) {
      await mouseClick(page, contextId, `document.querySelector('button.time-select-rule-switch')`);
      await sleep(250);
    }
    return;
  }
  if (!switchState) {
    const toggled = await mouseClick(page, contextId, `document.querySelector('button.time-select-rule-switch')`);
    if (!toggled) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到喜马拉雅定时发布开关。');
  }
  await page.waitFor(`Boolean(document.querySelector('input[aria-label="选择发布时间"]'))`, { contextId, timeoutMs: 5000, label: '喜马拉雅定时时间输入框' });
  const opened = await mouseClick(page, contextId, `document.querySelector('input[aria-label="选择发布时间"]')`);
  if (!opened) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到喜马拉雅定时时间输入框。');
  await page.waitFor(`Boolean([...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0))`, { contextId, timeoutMs: 5000, label: '喜马拉雅日期面板' });
  await sleep(250);

  const { year, month, day, hour, minute, second } = plan.parts;
  const title = `${year}年${month}月${day}日`;
  let monthReady = false;
  for (let attempt = 0; attempt < 36; attempt++) {
    monthReady = await page.evaluate(`Boolean([...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0)?.querySelector('td[title=${JSON.stringify(title)}]'))`, contextId);
    if (monthReady) break;
    const moved = await mouseClick(page, contextId, `[...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0)?.querySelector('.ant-calendar-next-month-btn')`);
    if (!moved) break;
    await sleep(180);
  }
  if (!monthReady) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `喜马拉雅日期面板中找不到目标日期 ${plan.parts.date}。`);
  const picked = await mouseClick(page, contextId, `[...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0)?.querySelector('td[title=${JSON.stringify(title)}] .ant-calendar-date')`);
  if (!picked) throw new AdapterError('SCHEDULE_DATE_NOT_FOUND', `无法选择喜马拉雅日期 ${plan.parts.date}。`);
  await sleep(350);

  const hasTime = await page.evaluate(`([...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0)?.querySelectorAll('.ant-calendar-time-picker-select').length || 0) >= 3`, contextId);
  if (!hasTime) {
    await mouseClick(page, contextId, `[...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0)?.querySelector('.ant-calendar-time-picker-btn')`);
    await sleep(350);
  }
  const timeValues = [pad2(hour), pad2(minute), pad2(second)];
  const selectedTime = await page.evaluate(`(() => {
    const visible = (el) => Boolean(el && (el.getClientRects().length > 0 || el.offsetParent !== null));
    const root = [...document.querySelectorAll('.ant-calendar-picker-container')].filter(visible).at(-1);
    const panels = root ? [...root.querySelectorAll('.ant-calendar-time-picker-select')] : [];
    if (panels.length < 3) return false;
    const values = ${JSON.stringify(timeValues)};
    for (let index = 0; index < 3; index++) {
      const option = [...panels[index].querySelectorAll('li')].find((el) => (el.innerText || el.textContent || '').trim() === values[index]);
      if (!option) return false;
      for (const type of ['mousedown', 'mouseup', 'click']) option.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
    return true;
  })()`, contextId);
  if (!selectedTime) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到喜马拉雅定时时间选项。');
  await sleep(300);
  await mouseClick(page, contextId, `[...document.querySelectorAll('.ant-calendar-picker-container')].find((el) => el.getClientRects().length > 0)?.querySelector('.ant-calendar-ok-btn')`);
  await sleep(550);
  const expected = `${plan.parts.date} ${plan.parts.timeWithSeconds}`;
  const value = await page.evaluate(`document.querySelector('input[aria-label="选择发布时间"]')?.value || ''`, contextId);
  if (value !== expected) throw new AdapterError('SCHEDULE_NOT_APPLIED', `喜马拉雅定时时间未保存为 ${expected}。`, { actual: value, expected });
}

function combinedText(mainText, frameText) {
  return `${mainText || ''}\n${frameText || ''}`;
}

export const ximalaya = {
  id: 'ximalaya',
  name: '喜马拉雅',
  loginUrl: LOGIN_URL,
  experimental: true,

  async checkLogin({ browser }) {
    const page = await browser.openPage(LOGIN_URL, /studio\.ximalaya\.com/i);
    await sleep(1500);
    const url = await page.evaluate('location.href').catch(() => '');
    const text = await pageText(page);
    const loggedIn = !/passport\.ximalaya\.com/i.test(url) && /发布作品/.test(text);
    return { loggedIn, url, message: loggedIn ? '已登录' : '需要登录', page };
  },

  async prepare(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    const page = await ctx.browser.openFreshPage(UPLOAD_URL, /studio\.ximalaya\.com\/upload/i);
    ctx.attachPage(page);
    await sleep(1800);
    const initialUrl = await page.evaluate('location.href').catch(() => '');
    if (/passport\.ximalaya\.com|login/i.test(initialUrl)) throw new AdapterError('LOGIN_REQUIRED', '喜马拉雅登录已失效，请点击“打开登录”。');
    ctx.log('info', '喜马拉雅：已打开上传页，等待跨域上传表单');
    let frame = await uploadFrame(page);
    await page.setFile('input[type="file"][name="file"]', ctx.files.audio, frame.id);
    ctx.log('info', '喜马拉雅：已选择音频，等待平台完成处理');
    frame = await formFrame(page, 30 * 60 * 1000);
    const contextId = frame.id;
    const filledTitle = await page.fillInput('input[placeholder="请输入声音标题"]', ctx.episode.meta.title, contextId);
    if (!filledTitle) throw new AdapterError('SELECTOR_NOT_FOUND', '无法写入喜马拉雅标题输入框。');
    const descResult = await fillKindEditor(page, contextId, ctx.episode.description);
    if (!descResult?.ok) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到喜马拉雅简介编辑器。');
    const coverExists = await page.evaluate(`Boolean(document.querySelector('input[type="file"][accept*=".jpg"]'))`, contextId);
    if (coverExists) {
      await page.setFile('input[type="file"][accept*=".jpg"]', ctx.files.squareCover, contextId);
      await sleep(1500);
      await page.clickText('确定', { contextId }).catch(() => false);
    } else {
      ctx.log('warning', '喜马拉雅：无法定位封面控件，请手动上传方形封面');
    }
    await setAiDeclaration(page, contextId, ctx.episode.meta.ai_generated);
    await setSchedule(page, contextId, plan);
    const text = combinedText(await pageText(page), await pageText(page, contextId));
    const album = String(ctx.show.platforms?.ximalaya?.album_name || '').trim();
    const warnings = [];
    if (album && !text.includes(album)) warnings.push(`未在页面中确认专辑“${album}”，正式提交前必须核对。`);
    const optionSummary = plan.scheduled ? `定时 ${plan.parts.date} ${plan.parts.time}` : '立即发布';
    ctx.log('info', `喜马拉雅：音频、标题、简介、封面与${optionSummary}已填入，尚未点击确认发布`);
    return { status: 'prepared', pageId: page.id, warnings, message: `已填入表单并设为${optionSummary}，请在浏览器中核对后发布。` };
  },

  async publish(ctx) {
    const plan = resolvePublishPlan(this.id, ctx.episode.meta);
    assertSupportedPublishOptions(this.id, ctx.episode.meta);
    await this.prepare(ctx);
    const page = await ctx.findPage(/studio\.ximalaya\.com\/upload/i);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', '喜马拉雅发布页已关闭，请重新准备。');
    const frame = await formFrame(page);
    const contextId = frame.id;
    const pageTextValue = combinedText(await pageText(page), await pageText(page, contextId));
    const album = String(ctx.show.platforms?.ximalaya?.album_name || '').trim();
    if (album && !pageTextValue.includes(album)) {
      throw new AdapterError('ALBUM_UNVERIFIED', `页面中没有确认目标专辑“${album}”。为避免发错专辑，请手动选择并核对。`);
    }
    if (plan.scheduled) {
      const actual = await page.evaluate(`document.querySelector('input[aria-label="选择发布时间"]')?.value || ''`, contextId);
      if (actual !== `${plan.parts.date} ${plan.parts.timeWithSeconds}`) {
        throw new AdapterError('SCHEDULE_NOT_APPLIED', '提交前核对发现喜马拉雅定时时间未生效。', { actual });
      }
    }
    const agreed = await page.evaluate(`(() => {
      const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
      const target = boxes.find((input) => {
        const holder = input.closest('label') || input.parentElement?.parentElement || input.parentElement;
        return /知识产权承诺|我已阅读/.test(holder?.innerText || '');
      });
      if (target && !target.checked) target.click();
      return target ? target.checked : false;
    })()`, contextId);
    if (!agreed) throw new AdapterError('TERMS_CONFIRM_REQUIRED', '无法确认喜马拉雅发布协议，请手动勾选。');
    const clicked = await page.clickText('确认发布', { contextId, exact: true }) || await page.clickText('发布', { contextId, exact: true });
    if (!clicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到喜马拉雅“确认发布”按钮。');
    ctx.log('info', plan.scheduled ? '喜马拉雅：已点击确认发布，等待定时结果' : '喜马拉雅：已点击确认发布');
    let confirmed = false;
    let lastText = '';
    const expectedTitle = String(ctx.episode.meta.title || '');
    for (let attempt = 0; attempt < 180; attempt++) {
      await sleep(2000);
      lastText = combinedText(await pageText(page).catch(() => ''), await pageText(page, contextId).catch(() => ''));
      if (/发布失败|提交失败|不能为空/.test(lastText)) throw new AdapterError('PLATFORM_REJECTED', '喜马拉雅拒绝本次发布，请在浏览器中查看提示。');
      if (expectedTitle) {
        const contexts = await page.contexts().catch(() => []);
        for (const item of contexts) {
          try {
            const matched = await page.evaluate(`(() => {
              const text = String(document.body ? document.body.innerText : '').replace(/\\s+/g, ' ');
              if (!text.includes(${JSON.stringify(expectedTitle)})) return false;
              return ${plan.scheduled ? '/定时发布时间/.test(text)' : '/发布成功|提交成功|审核中/.test(text)'};
            })()`, item.id);
            if (matched) { confirmed = true; break; }
          } catch {}
        }
      }
      if (confirmed) break;
    }
    return {
      status: plan.scheduled ? (confirmed ? 'scheduled' : 'scheduled_unverified') : (confirmed ? 'submitted' : 'submitted_unverified'),
      pageId: page.id,
      message: plan.scheduled
        ? (confirmed ? `喜马拉雅已按 ${plan.parts.date} ${plan.parts.time} 提交定时发布。` : '已点击确认发布，但未读到平台定时状态，请到浏览器或作品列表核对。')
        : (confirmed ? '已提交，平台通常会进入审核中。' : '已点击确认发布，但未读到平台状态，请到浏览器或作品列表核对。'),
    };
  },
};
