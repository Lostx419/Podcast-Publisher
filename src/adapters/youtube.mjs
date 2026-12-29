import { sleep } from '../browser.mjs';
import { AdapterError, looksLikeLoginUrl, pageText } from './common.mjs';
import { assertNotLogin, clickFirstMatching, currentUrl, fillField, requireFile, setFileInput, trySetCover } from './video-common.mjs';

const LOGIN_URL = 'https://studio.youtube.com';
const UPLOAD_URL = 'https://www.youtube.com/upload';


export const youtube = {
  id: 'youtube',
  kind: 'video',
  name: 'YouTube',
  loginUrl: LOGIN_URL,
  experimental: true,

  async checkLogin(browser) {
    const page = await browser.openPage(LOGIN_URL, /studio\.youtube\.com/i);
    await sleep(2000);
    const url = await currentUrl(page);
    const text = await pageText(page);
    const loggedIn = /studio\.youtube\.com/i.test(url)
      && !looksLikeLoginUrl(url, 'youtube')
      && !/登录以继续|Sign in to continue/i.test(text || '');
    return { loggedIn, url, message: loggedIn ? '已登录' : '需要登录', page };
  },

  async prepare(ctx) {
    requireFile(ctx.files.video, '视频');
    requireFile(ctx.files.cover, '主封面');
    const page = await ctx.browser.openPage(UPLOAD_URL, /youtube\.com\/upload|studio\.youtube\.com.*\/videos\/upload/i);
    ctx.attachPage(page);
    await sleep(2200);
    await assertNotLogin(page, 'youtube', 'YouTube 登录已失效，请先在专用浏览器中登录。');
    ctx.log('info', 'YouTube：已打开上传页');

    let selected = await setFileInput(page, {
      kind: 'video', filePath: ctx.files.video, label: 'YouTube 视频', required: false, timeoutMs: 5000,
    });
    if (!selected) {
      await clickFirstMatching(page, ['创建', 'Create'], { timeoutMs: 5000 });
      await clickFirstMatching(page, ['上传视频', 'Upload videos'], { timeoutMs: 5000 });
      await sleep(600);
      await setFileInput(page, {
        kind: 'video', filePath: ctx.files.video, label: 'YouTube 视频', timeoutMs: 15000,
      });
    }
    ctx.log('info', 'YouTube：已选择 video.mp4，等待视频详情表单');

    await fillField(page, {
      marker: 'YouTube 标题',
      selectors: [
        'ytcp-social-suggestions-textbox#title-textbox #textbox',
        '#title-textarea #textbox', '#title-textbox [contenteditable="true"]',
        'ytcp-social-suggestions-textbox[id*="title"] [contenteditable="true"]',
        '[contenteditable="true"][aria-label*="标题"]', '[contenteditable="true"][aria-label*="Title"]',
      ],
      hints: '标题|title',
      value: ctx.episode.meta.title,
      timeoutMs: 30 * 60 * 1000,
    });
    await fillField(page, {
      marker: 'YouTube 说明',
      selectors: [
        'ytcp-social-suggestions-textbox#description-textbox #textbox',
        '#description-textarea #textbox', '#description-textbox [contenteditable="true"]',
        '[contenteditable="true"][aria-label*="说明"]', '[contenteditable="true"][aria-label*="描述"]',
        '[contenteditable="true"][aria-label*="Description"]',
      ],
      hints: '说明|描述|简介|description',
      value: ctx.episode.description,
      required: false,
      timeoutMs: 8000,
    });

    let coverUploaded = await trySetCover(page, ctx.files.cover);
    if (!coverUploaded) {
      await clickFirstMatching(page, ['上传缩略图', 'Upload thumbnail', '上传封面']);
      await sleep(600);
      coverUploaded = await trySetCover(page, ctx.files.cover);
    }

    const warnings = [];
    if (!coverUploaded) warnings.push('未自动上传缩略图，请在 YouTube Studio 中手动选择 1920×1080 主封面。');
    ctx.log('info', 'YouTube：视频与可识别的表单项已准备，尚未提交发布');
    return {
      status: 'prepared',
      pageId: page.id,
      warnings,
      message: warnings.length ? warnings.join(' ') : '已准备 YouTube 上传表单，请在浏览器中核对后手动继续。',
    };
  },

  async publish(ctx) {
    const result = await this.prepare(ctx);
    throw new AdapterError(
      'AUTO_SUBMIT_UNSUPPORTED',
      'YouTube 视频与表单项已准备到浏览器；自动走完发布向导尚未在已登录页面验证，请核对后手动继续。',
      { pageId: result.pageId },
    );
  },
};
