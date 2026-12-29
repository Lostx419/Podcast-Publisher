import { sleep } from '../browser.mjs';
import { AdapterError, looksLikeLoginUrl, pageText } from './common.mjs';
import { assertNotLogin, clickFirstMatching, currentUrl, fillField, requireFile, setFileInput, trySetCover } from './video-common.mjs';

const LOGIN_URL = 'https://member.bilibili.com/platform/home';
const UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame';

export const bilibili = {
  id: 'bilibili',
  kind: 'video',
  name: 'Bilibili',
  loginUrl: LOGIN_URL,
  experimental: true,

  async checkLogin(browser) {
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
    ctx.log('info', 'Bilibili：视频与可识别的表单项已准备，尚未点击投稿');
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
      'Bilibili 视频与表单项已准备到浏览器；自动点击投稿尚未在已登录页面验证，请核对后手动提交。',
      { pageId: result.pageId },
    );
  },
};
