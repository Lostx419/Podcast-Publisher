import { sleep } from '../browser.mjs';
import { AdapterError, clickButtonByText, hasLoginPrompts, pageText, waitForLoginReady } from './common.mjs';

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
    const pid = podcastId(ctx.show);
    if (!pid) throw new AdapterError('CONFIG_REQUIRED', '请先在设置中填写小宇宙节目管理链接或 podcast_id。');
    const page = await ctx.browser.openPage(managementUrl(pid), /podcaster\.xiaoyuzhoufm\.com\/podcast\//i);
    ctx.attachPage(page);
    await sleep(1500);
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
      const state = await page.evaluate(`(() => ({
        hasAudioInput: Boolean(document.querySelector('input[type="file"][accept*="audio"]')),
        text: document.body ? document.body.innerText : '',
        buttons: [...document.querySelectorAll('button')].map((item) => (item.innerText || '').trim()).filter(Boolean),
      }))()`);
      lastMessage = state.text.slice(-500);
      if (!state.hasAudioInput || /上传成功|上传完成/.test(state.text)) { uploaded = true; break; }
      if (/上传失败|上传出错/.test(state.text)) throw new AdapterError('UPLOAD_FAILED', '小宇宙提示音频上传失败。');
      await sleep(2000);
    }
    if (!uploaded) throw new AdapterError('UPLOAD_TIMEOUT', '小宇宙音频上传超时，请检查浏览器页面。', { lastMessage });
    await sleep(800);
    const uploadDialogGone = await page.evaluate(`!document.body.innerText.includes('上传播客') || !document.querySelector('input[type="file"][accept*="audio"]')`);
    if (!uploadDialogGone) {
      const doneButton = await page.clickText('完成').catch(() => false) || await page.clickText('确定').catch(() => false);
      if (!doneButton) {
        throw new AdapterError('UPLOAD_CONFIRM_NEEDED', '小宇宙音频可能已经上传，但上传窗口仍打开。请在浏览器中确认上传完成后再重试。');
      }
      await sleep(1000);
    }
    await page.waitFor('Boolean(document.querySelector(\'input[name="title"]\'))', { timeoutMs: 30000, label: '小宇宙标题输入框' });
    await page.fillInput('input[name="title"]', ctx.episode.meta.title);
    const descOk = await page.fillEditable('.tiptap', ctx.episode.description);
    if (!descOk) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙简介编辑区。');
    const coverInput = await page.evaluate(`Boolean(document.querySelector('[name="image"] input[type="file"]'))`);
    if (!coverInput) throw new AdapterError('SELECTOR_NOT_FOUND', '找不到小宇宙封面输入控件。');
    await page.setFile('[name="image"] input[type="file"]', ctx.files.squareCover);
    await sleep(1500);
    ctx.log('info', '小宇宙：音频、标题、简介、方形封面已填入，尚未点击创建');
    return { status: 'prepared', pageId: page.id, message: '已填入表单，请在浏览器窗口核对后点击“创建”。' };
  },

  async publish(ctx) {
    if (ctx.episode.meta.publish_mode === 'scheduled' || ctx.episode.meta.privacy !== 'public' || ctx.episode.meta.ai_generated) {
      throw new AdapterError('UNSUPPORTED_OPTION', '当前小宇宙自动提交仅支持公开、立即发布、非 AI 生成。其他选项请使用“准备 / 预检”后手动提交。');
    }
    await this.prepare(ctx);
    const page = await ctx.findPage(/podcaster\.xiaoyuzhoufm\.com/);
    if (!page) throw new AdapterError('BROWSER_TAB_MISSING', '小宇宙发布页已关闭，请重新准备。');
    const agreed = await page.evaluate(`(() => {
      const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
      const target = boxes.find((input) => {
        const label = input.closest('label') || input.parentElement;
        return /服务协议|创作中心/.test(label?.innerText || '');
      }) || boxes.at(-1);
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
    await sleep(1200);
    const text = await pageText(page);
    const found = text.includes(String(ctx.episode.meta.title || ''));
    return { status: found ? 'submitted' : 'submitted_unverified', pageId: page.id, message: found ? '管理列表中已看到该单集。' : '已提交，但列表中暂未确认，请稍后刷新。' };
  },
};
