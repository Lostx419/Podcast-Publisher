import { sleep } from '../browser.mjs';
import { AdapterError, hasLoginPrompts, pageText } from './common.mjs';

const LOGIN_URL = 'https://music.163.com/st/ncreator';

function managementUrl(show) {
  const id = String(show.platforms?.netease?.voicelist_id || '').trim();
  return `https://music.163.com/st/ncreator/manage/voice/manage${id ? `?voicelistId=${encodeURIComponent(id)}` : ''}`;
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
    const target = buttons.find((item) => /^保\s*存$/.test((item.innerText || item.textContent || '').replace(/\\s+/g, '')));
    if (!target) return false;
    target.click();
    return true;
  })()`);
}

async function selectImmediatePublish(page) {
  return page.evaluate(`(() => {
    const labels = [...document.querySelectorAll('label')];
    const label = labels.find((item) => /立即发布/.test((item.innerText || '').replace(/\\s+/g, '')));
    if (!label) return false;
    const input = label.querySelector('input[type="radio"],input[type="checkbox"]') || document.getElementById(label.htmlFor);
    if (input && !input.checked) input.click();
    else label.click();
    return true;
  })()`);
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
    const statePage = await ctx.browser.openPage(managementUrl(ctx.show), /music\.163\.com\/st\/ncreator\/manage/i);
    await sleep(1500);
    if (hasLoginPrompts(await pageText(statePage))) throw new AdapterError('LOGIN_REQUIRED', '网易云音乐登录已失效，请扫码登录。');
    const listText = await pageText(statePage);
    if (listText.includes(String(ctx.episode.meta.title || '')) && ctx.episode.meta.title) {
      throw new AdapterError('DUPLICATE_TITLE', '网易云作品管理中已出现相同标题，已停止以避免重复创建。');
    }
    const page = await ctx.browser.openPage('https://music.163.com/st/ncreator/upload?userType=3', /music\.163\.com\/st\/ncreator\/upload/i);
    ctx.attachPage(page);
    await sleep(1800);
    if (hasLoginPrompts(await pageText(page))) throw new AdapterError('LOGIN_REQUIRED', '网易云音乐登录已失效，请扫码登录。');
    if (!(await markAudioInput(page))) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云音频上传控件。');
    await page.setFile('[data-pp-audio="1"]', ctx.files.audio);
    ctx.log('info', '网易云音乐：已选择音频，等待平台处理');
    await page.waitFor('Boolean(document.querySelector(\'input[name="name"]\'))', { timeoutMs: 30 * 60 * 1000, intervalMs: 2000, label: '网易云单集表单' });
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
    await selectImmediatePublish(page);
    ctx.log('info', '网易云音乐：音频、标题、简介、封面已填入，尚未点击提交');
    return { status: 'prepared', pageId: page.id, message: '已填入表单，请在浏览器窗口核对后点击提交。' };
  },

  async publish(ctx) {
    if (ctx.episode.meta.publish_mode === 'scheduled' || ctx.episode.meta.privacy !== 'public' || ctx.episode.meta.ai_generated) {
      throw new AdapterError('UNSUPPORTED_OPTION', '当前网易云自动提交仅支持公开、立即发布、非 AI 生成。定时发布、私密或 AI 选项请使用“准备 / 预检”后手动提交。');
    }
    await this.prepare(ctx);
    const page = await ctx.findPage(/music\.163\.com\/st\/ncreator\/upload/i);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', '网易云发布页已关闭，请重新准备。');
    await selectImmediatePublish(page);
    const clicked = await page.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button,a,[role="button"]')];
      const target = buttons.find((item) => /^提\\s*交$/.test((item.innerText || item.textContent || '').replace(/\\s+/g, '')));
      if (!target || target.disabled) return false;
      target.click();
      return true;
    })()`);
    if (!clicked) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到网易云“提交”按钮。');
    ctx.log('info', '网易云音乐：已点击提交');
    await sleep(2500);
    const redirected = await page.waitFor(`location.pathname.includes('/manage/')`, { timeoutMs: 120000, intervalMs: 2000, label: '网易云提交结果' }).then(() => true).catch(() => false);
    if (!redirected) throw new AdapterError('SUBMIT_UNVERIFIED', '已点击提交，但页面没有进入作品管理页。请在浏览器中核对是否出现必填或平台提示。');
    const text = await pageText(page);
    const found = text.includes(String(ctx.episode.meta.title || ''));
    return { status: found ? 'submitted' : 'submitted_unverified', pageId: page.id, message: found ? '作品列表中已看到提交内容。' : '已跳转到作品管理页，但暂未看到标题，请稍后刷新确认。' };
  },
};
