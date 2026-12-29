import { sleep } from '../browser.mjs';
import { AdapterError, clickButtonByText, pageText, plainTextToParagraphs, waitForLoginReady } from './common.mjs';

const UPLOAD_URL = 'https://studio.ximalaya.com/upload';
const LOGIN_URL = 'https://studio.ximalaya.com/lab';

async function audioFrame(page) {
  return page.contextFor(/www\.ximalaya\.com/i);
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
    const page = await ctx.browser.openPage(UPLOAD_URL, /studio\.ximalaya\.com\/upload/i);
    ctx.attachPage(page);
    await sleep(1800);
    const initialUrl = await page.evaluate('location.href').catch(() => '');
    if (/passport\.ximalaya\.com|login/i.test(initialUrl)) throw new AdapterError('LOGIN_REQUIRED', '喜马拉雅登录已失效，请点击“打开登录”。');
    ctx.log('info', '喜马拉雅：已打开上传页，等待跨域上传表单');
    const frame = await audioFrame(page);
    const contextId = frame.id;
    await page.waitFor('Boolean(document.querySelector(\'input[type="file"][name="file"]\'))', { contextId, timeoutMs: 30000, label: '喜马拉雅音频上传控件' });
    await page.setFile('input[type="file"][name="file"]', ctx.files.audio, contextId);
    ctx.log('info', '喜马拉雅：已选择音频，等待平台完成处理');
    await page.waitFor('Boolean(document.querySelector(\'input[placeholder="请输入声音标题"]\'))', { contextId, timeoutMs: 30 * 60 * 1000, intervalMs: 2000, label: '喜马拉雅声音表单' });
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
    const text = await pageText(page, contextId);
    const album = String(ctx.show.platforms?.ximalaya?.album_name || '').trim();
    const warnings = [];
    if (album && !text.includes(album)) warnings.push(`未在页面中确认专辑“${album}”，请在浏览器中核对。`);
    ctx.log('info', '喜马拉雅：音频、标题、简介、封面已尝试填入，尚未点击确认发布');
    return { status: 'prepared', pageId: page.id, warnings, message: warnings.length ? warnings.join(' ') : '已填入表单，请在浏览器中核对后发布。' };
  },

  async publish(ctx) {
    if (ctx.episode.meta.publish_mode === 'scheduled' || ctx.episode.meta.privacy !== 'public' || ctx.episode.meta.ai_generated) {
      throw new AdapterError('UNSUPPORTED_OPTION', '当前喜马拉雅自动提交仅支持公开、立即发布、非 AI 生成。其他选项请使用“准备 / 预检”后手动提交。');
    }
    await this.prepare(ctx);
    const page = await ctx.findPage(/studio\.ximalaya\.com\/upload/i);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', '喜马拉雅发布页已关闭，请重新准备。');
    const frame = await audioFrame(page);
    const contextId = frame.id;
const pageTextValue = `${await pageText(page)}\n${await pageText(page, contextId)}`;
    const album = String(ctx.show.platforms?.ximalaya?.album_name || '').trim();
    if (album && !pageTextValue.includes(album)) {
      throw new AdapterError('ALBUM_UNVERIFIED', `页面中没有确认目标专辑“${album}”。为避免发错专辑，请手动选择并核对。`);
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
    ctx.log('info', '喜马拉雅：已点击确认发布');
    const confirmed = await page.waitFor(`/审核中|已发布|发布成功|提交成功/.test(document.body?.innerText || '')`, { contextId, timeoutMs: 120000, intervalMs: 2000, label: '喜马拉雅发布结果' }).then(() => true).catch(() => false);
    return {
      status: confirmed ? 'submitted' : 'submitted_unverified',
      pageId: page.id,
      message: confirmed ? '已提交，平台通常会进入审核中。' : '已点击确认发布，但未读到平台状态，请到浏览器或作品列表核对。',
    };
  },
};
