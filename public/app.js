import {
  COVER_MASTER,
  COVER_TEMPLATES,
  FOUR_GRID_TEMPLATE_ID,
  SINGLE_TEMPLATE_ID,
  buildDesignMetadata,
  drawSingleCover,
} from './cover-templates.js';
import { openFourGridEditor } from './cover-editor.js';
const token = document.querySelector('meta[name="publisher-token"]').content;
const state = {
  bootstrap: null,
  view: 'home',
  episode: null,
  renderedEpisodeId: null,
  validation: null,
  activeJob: null,
  jobTimer: null,
  videoTask: null,
  videoTimer: null,
  videoResolution: null,
  ffmpegInstall: null,
  ffmpegTimer: null,
  crop: null,
  modalCleanup: null,
  previewUrls: [],
};

const PLATFORM_NAMES = { xiaoyuzhou: '小宇宙', ximalaya: '喜马拉雅', netease: '网易云音乐', bilibili: 'Bilibili', youtube: 'YouTube' };
const MODE_NAMES = { draft_then_confirm: '先准备草稿', immediate: '立即发布', scheduled: '定时发布' };
const STATUS_NAMES = {
  not_started: '未开始', preparing: '准备中', prepared: '待人工确认', publishing: '提交中',
  submitted: '已提交', submitted_unverified: '已提交待确认', scheduled: '已定时', scheduled_unverified: '已定时待确认', published: '已发布', under_review: '审核中',
  failed: '失败', blocked_duplicate: '已阻止重复', skipped: '已跳过',
};
const VIDEO_PHASE_NAMES = {
  'checking-sources': '读取源文件', rendering: '正在编码', probing: '核验输出', done: '已完成', failed: '失败',
};
const VIDEO_STALE_REASON_NAMES = {
  audio: '音频已更换', cover: '16:9 主封面已更换', metadata: '视频来源记录缺失或损坏',
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value)) return '未知';
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GiB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(2)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${value} B`;
}

function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return '未知';
  const whole = Math.floor(value);
  const h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), s = whole % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatDate(value) {
  if (!value) return '未知';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function toLocalDateTimeInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}), 'x-publisher-token': token };
  if (options.body && !(options.body instanceof Blob) && !(options.body instanceof ArrayBuffer) && typeof options.body !== 'string') {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, { ...options, headers });
  const type = response.headers.get('content-type') || '';
  const data = type.includes('json') ? await response.json() : await response.text();
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    error.code = data?.code;
    error.validation = data?.validation;
    error.details = data?.details;
    error.task = data?.task;
    error.mediaTools = data?.mediaTools;
    error.data = data;
    throw error;
  }
  return data;
}

function uploadRaw(path, file, headers = {}, onProgress = null) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.setRequestHeader('x-publisher-token', token);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total); };
    xhr.onerror = () => reject(new Error('上传失败，本机服务可能已停止。'));
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); } catch { data = { error: xhr.responseText || '服务器返回无效。' }; }
      if (xhr.status < 200 || xhr.status >= 300) {
        const error = new Error(data.error || `上传失败（${xhr.status}）`);
        error.validation = data.validation;
        reject(error);
      } else resolve(data);
    };
    xhr.send(file);
  });
}

function toast(message, type = '') {
  const root = $('#toast-root');
  const item = document.createElement('div');
  item.className = `toast ${type}`;
  item.textContent = message;
  root.append(item);
  setTimeout(() => item.remove(), 4200);
}

function runModalCleanup() {
  if (typeof state.modalCleanup === 'function') {
    try { state.modalCleanup(); } catch {}
  }
  state.modalCleanup = null;
  if (state.crop?.objectUrl) URL.revokeObjectURL(state.crop.objectUrl);
  state.crop = null;
}

function showModal(content, { wide = false } = {}) {
  const root = $('#modal-root');
  if (root.innerHTML.trim()) runModalCleanup();
  root.innerHTML = `<div class="modal-backdrop"><div class="modal ${wide ? 'wide' : ''}">${content}</div></div>`;
  const backdrop = $('.modal-backdrop', root);
  backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) closeModal(); });
  $('.modal-close', root)?.addEventListener('click', closeModal);
}

function closeModal() {
  $('#modal-root').innerHTML = '';
  runModalCleanup();
}

function renderIssue(issue) {
  const level = issue.level === 'error' ? '错误' : issue.level === 'warning' ? '警告' : '信息';
  return `<div class="issue ${escapeHtml(issue.level)}"><span class="issue-level">${level}</span><div><strong>${escapeHtml(issue.code)}</strong><div>${escapeHtml(issue.message)}</div></div></div>`;
}

function renderSidebar() {
  const list = $('#episode-list');
  const episodes = state.bootstrap?.episodes || [];
  if (!episodes.length) {
    list.innerHTML = '<div class="small-text muted" style="padding:10px">还没有节目</div>';
  } else {
    list.innerHTML = episodes.map((episode) => {
      const active = state.view === 'episode' && state.episode?.id === episode.id ? 'active' : '';
      const statuses = Object.entries(episode.state?.platforms || {}).map(([key, value]) => value?.status).filter(Boolean);
      const statusText = statuses.length ? statuses.map((value) => STATUS_NAMES[value] || value).join(' · ') : '未上传';
      return `<button class="episode-item ${active}" data-episode-id="${escapeHtml(episode.id)}">
        <span class="episode-item-title">${escapeHtml(episode.title || `第 ${episode.id} 期`)}</span>
        <span class="episode-item-meta"><span>#${escapeHtml(episode.id)}</span><span>${escapeHtml(statusText)}</span></span>
      </button>`;
    }).join('');
    $$('.episode-item', list).forEach((button) => button.addEventListener('click', () => openEpisode(button.dataset.episodeId)));
  }
  $$('.nav-button').forEach((button) => button.classList.toggle('active', state.view === button.dataset.view));
}

function updateShell() {
  const show = state.bootstrap.show;
  $('#show-name').textContent = show.name || '我的播客';
  $('#data-dir-label').textContent = state.bootstrap.dataDir;
  const browser = state.bootstrap.browser;
  const pill = $('#browser-pill');
  pill.textContent = browser?.running ? `专用浏览器运行中 :${browser.port}` : '浏览器未启动';
  pill.className = `pill ${browser?.running ? 'ok' : 'muted'}`;
  renderSidebar();
}

async function loadEpisodeList(refresh = false) {
  const boot = await api('/api/bootstrap' + (refresh ? '?refresh=1' : ''));
  state.bootstrap = boot;
  state.ffmpegInstall = boot.ffmpegInstall || state.ffmpegInstall;
  updateShell();
  return boot;
}

async function openEpisode(id) {
  clearJobPolling();
  clearVideoPolling();
  clearFfmpegPolling();
  state.view = 'episode';
  state.validation = null;
  state.activeJob = null;
  state.videoTask = null;
  state.videoResolution = null;
  try {
    const data = await api(`/api/episodes/${encodeURIComponent(id)}`);
    state.episode = data.episode;
    state.videoTask = data.episode.videoTask || null;
    state.videoResolution = state.videoTask?.resolution || videoResolutionOf(data.episode.video) || '720p';
    state.ffmpegInstall = data.episode.ffmpegInstall || state.ffmpegInstall;
    if (data.episode.mediaTools) state.bootstrap.mediaTools = data.episode.mediaTools;
    renderSidebar();
    renderEpisode();
    const recentActive = data.episode.lastJobs?.find((job) => ['queued', 'running'].includes(job.status)) || data.episode.lastJobs?.[0];
    if (recentActive) {
      state.activeJob = recentActive;
      if (['queued', 'running'].includes(recentActive.status)) startJobPolling(recentActive.id);
      else updateJobPanel(recentActive);
    }
    if (state.videoTask && ['queued', 'running'].includes(state.videoTask.status)) startVideoPolling();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function showHome() {
  clearJobPolling();
  clearVideoPolling();
  clearFfmpegPolling();
  state.view = 'home';
  state.episode = null;
  state.validation = null;
  state.videoTask = null;
  state.videoResolution = null;
  state.ffmpegInstall = null;
  renderSidebar();
  renderHome();
}

function renderHome() {
  $('#breadcrumb').textContent = '全部节目';
  const show = state.bootstrap.show;
  const episodes = state.bootstrap.episodes || [];
  const needsSetup = !show.name || show.name === '我的播客' || (!show.platforms?.xiaoyuzhou?.podcast_id && !show.platforms?.xiaoyuzhou?.show_url && !show.platforms?.ximalaya?.album_name && !show.platforms?.netease?.podcast_name && !show.platforms?.netease?.voicelist_id);
  const cards = episodes.map((episode) => {
    const badges = (episode.platforms || []).map((platform) => {
      const status = episode.state?.platforms?.[platform]?.status || 'not_started';
      const cls = ['published', 'submitted', 'scheduled'].includes(status) ? 'ok' : ['failed'].includes(status) ? 'error' : ['prepared', 'preparing', 'publishing', 'under_review', 'scheduled_unverified', 'submitted_unverified'].includes(status) ? 'warn' : '';
      return `<span class="pill ${cls}">${escapeHtml(PLATFORM_NAMES[platform] || platform)} · ${escapeHtml(STATUS_NAMES[status] || status)}</span>`;
    }).join('');
    return `<article class="episode-card" data-open-episode="${escapeHtml(episode.id)}">
      <h3>${escapeHtml(episode.title || `第 ${episode.id} 期（未填写标题）`)}</h3>
      <div class="muted small-text">第 ${escapeHtml(episode.id)} 期 · 更新于 ${escapeHtml(formatDate(episode.updated_at))}</div>
      <div class="platform-badges">${badges || '<span class="pill">尚未配置平台</span>'}</div>
      <div class="episode-card-meta"><span>${escapeHtml(MODE_NAMES[episode.publish_mode] || episode.publish_mode || '草稿')}</span><span>${episode.has_square_cover ? '方图已确认' : '方图未完成'}</span></div>
    </article>`;
  }).join('');
  $('#main-content').innerHTML = `
    <section class="card hero">
      <div class="card-header">
        <div>
          <h1>今天要发布哪一期？</h1>
          <p>在一个本地网页里完成文件检查、封面裁切、浏览器准备和正式发布。音频不会离开你的电脑。</p>
        </div>
        <button class="button primary large" id="hero-new-button">新建一期</button>
      </div>
      ${needsSetup ? `<div class="issue warning"><span class="issue-level">首次使用</span><div><strong>先填写节目和平台信息</strong><div>小宇宙填写节目管理链接，喜马拉雅和网易云填写目标名称，YouTube 配置 OAuth；其余平台登录在专用浏览器完成一次即可。</div><div class="button-row" style="margin-top:10px"><button class="button" id="hero-settings-button">打开设置</button><button class="button ghost" id="hero-diagnostics-button">检查浏览器与授权</button></div></div></div>` : ''}
    </section>
    <section style="margin-top:20px">
      <div class="section-title"><h2>节目列表</h2><span class="muted small-text">共 ${episodes.length} 期</span></div>
      ${episodes.length ? `<div class="grid-2">${cards}</div>` : `<div class="card empty-state"><h2>还没有节目</h2><p>点击“新建一期”，上传音频和横版封面即可开始。</p><button class="button primary" id="empty-new-button">新建第一期</button></div>`}
    </section>`;
  $('#hero-new-button')?.addEventListener('click', createEpisode);
  $('#empty-new-button')?.addEventListener('click', createEpisode);
  $('#hero-settings-button')?.addEventListener('click', () => openView('settings'));
  $('#hero-diagnostics-button')?.addEventListener('click', () => openView('diagnostics'));
  $$('[data-open-episode]').forEach((card) => card.addEventListener('click', () => openEpisode(card.dataset.openEpisode)));
}

async function createEpisode() {
  try {
    const data = await api('/api/episodes', { method: 'POST', body: {} });
    await loadEpisodeList();
    await openEpisode(data.episode.id);
    toast(`已创建第 ${data.episode.id} 期`, 'success');
  } catch (err) { toast(err.message, 'error'); }
}

function openView(view) {
  clearJobPolling();
  clearVideoPolling();
  clearFfmpegPolling();
  state.view = view;
  state.episode = null;
  state.videoTask = null;
  state.videoResolution = null;
  state.ffmpegInstall = view === 'diagnostics' ? (state.bootstrap?.ffmpegInstall || null) : null;
  renderSidebar();
  if (view === 'settings') renderSettings();
  else if (view === 'diagnostics') {
    renderDiagnostics();
    if (ffmpegInstallActive()) startFfmpegPolling();
  } else renderHome();
}

function youtubeCallbackUri() {
  return `${window.location.origin}/api/youtube/oauth/callback`;
}

function youtubeAuthPill(auth, id = 'youtube-auth-status') {
  let text = '未配置 OAuth';
  let cls = 'muted';
  if (auth?.configured && auth.authorized) {
    text = '已授权';
    cls = 'ok';
  } else if (auth?.configured && auth.can_refresh) {
    text = '待续期';
    cls = 'warn';
  } else if (auth?.configured) {
    text = '需要授权';
    cls = 'warn';
  }
  return `<span id="${escapeHtml(id)}" class="pill ${cls}" title="${escapeHtml(auth?.message || '')}">${escapeHtml(text)}</span>`;
}

function collectSettingsPayload(form) {
  const data = form instanceof FormData ? form : new FormData(form);
  const value = (name) => String(data.get(name) || '').trim();
  const target = value('xz_target');
  const idMatch = target.match(/\/podcast\/([^/?#]+)/i);
  const currentYoutube = state.bootstrap.show?.platforms?.youtube || {};
  const payload = {
    name: value('show_name') || '我的播客',
    defaults: {
      publish_mode: data.get('default_publish_mode'),
      privacy: data.get('default_privacy'),
    },
    platforms: {
      xiaoyuzhou: {
        enabled: data.has('xz_enabled'), show_url: target,
        podcast_id: idMatch ? idMatch[1] : (/^[A-Za-z0-9_-]{8,}$/.test(target) ? target : ''),
        podcast_name: value('xz_name'),
      },
      ximalaya: {
        enabled: data.has('xm_enabled'), album_name: value('xm_album'),
        limits: { title_max_chars: Number(value('xm_title_max') || 40) },
      },
      netease: {
        enabled: data.has('ne_enabled'), podcast_name: value('ne_name'), voicelist_id: value('ne_voicelist'),
      },
      bilibili: {
        enabled: data.has('bi_enabled'), collection_id: value('bi_collection_id'), collection_name: value('bi_collection_name'),
      },
      youtube: {
        enabled: data.has('yt_enabled'), client_id: value('yt_client_id'), client_secret: value('yt_client_secret'),
        playlist_id: value('yt_playlist_id'), playlist_name: value('yt_playlist_name'),
        privacy_status: value('yt_privacy_status') || 'private', made_for_kids: data.has('yt_made_for_kids'),
        category_id: String(currentYoutube.category_id || '22'),
      },
    },
  };
  const showIdInput = form.querySelector?.('[name="show_id"]');
  if (showIdInput && !showIdInput.disabled) payload.id = value('show_id');
  return payload;
}

async function saveSettingsForm(form) {
  await api('/api/show', { method: 'POST', body: collectSettingsPayload(form) });
  await loadEpisodeList();
  return state.bootstrap.show;
}

async function startYoutubeOAuth(form = null) {
  try {
    if (form) await saveSettingsForm(form);
    const data = await api('/api/youtube/oauth/start', { method: 'POST', body: {} });
    window.location.assign(data.url);
    return true;
  } catch (err) {
    if (err.code === 'YOUTUBE_CLIENT_ID_REQUIRED' && state.view !== 'settings') openView('settings');
    toast(err.message, 'error');
    return false;
  }
}

async function disconnectYoutubeOAuth() {
  try {
    const data = await api('/api/youtube/oauth/disconnect', { method: 'POST', body: {} });
    state.bootstrap.youtubeAuth = data.auth;
    const pill = $('#youtube-auth-status');
    if (pill) pill.outerHTML = youtubeAuthPill(data.auth);
    toast('已断开 YouTube 授权', 'success');
  } catch (err) { toast(err.message, 'error'); }
}

function renderSettings() {
  $('#breadcrumb').textContent = '节目与平台设置';
  const show = state.bootstrap.show;
  const xz = show.platforms?.xiaoyuzhou || {};
  const xm = show.platforms?.ximalaya || {};
  const ne = show.platforms?.netease || {};
  const bi = show.platforms?.bilibili || {};
  const yt = show.platforms?.youtube || {};
  const ytPrivacy = ['private', 'public', 'unlisted'].includes(yt.privacy_status) ? yt.privacy_status : 'private';
  $('#main-content').innerHTML = `
    <div class="section-title"><div><h1>节目与平台设置</h1><div class="muted small-text" style="margin-top:5px">这些信息只保存在本机数据目录。节目 ID 修改后会影响已有 episode.md 的归属。</div></div></div>
    <form id="settings-form">
      <section class="card">
        <div class="card-header"><h2>播客节目</h2><span class="pill">show.json</span></div>
        <div class="form-grid">
          <div class="form-row"><label>节目标识</label><input type="text" name="show_id" value="${escapeHtml(show.id)}" ${state.bootstrap.episodes.length ? 'disabled' : ''}><span class="hint">英文字母、数字、下划线和连字符。</span></div>
          <div class="form-row"><label>显示名称</label><input type="text" name="show_name" value="${escapeHtml(show.name)}"></div>
          <div class="form-row"><label>默认发布方式</label><select name="default_publish_mode">${Object.entries(MODE_NAMES).map(([value, label]) => `<option value="${value}" ${show.defaults.publish_mode === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
          <div class="form-row"><label>默认可见范围</label><select name="default_privacy"><option value="public" ${show.defaults.privacy === 'public' ? 'selected' : ''}>公开</option><option value="private" ${show.defaults.privacy === 'private' ? 'selected' : ''}>私密</option></select></div>
        </div>
      </section>
      <section class="card">
        <div class="card-header"><h2>平台目标</h2><span class="pill warn">首次需要登录或授权</span></div>
        <div class="form-grid">
          <div class="card">
            <label class="check-row"><input type="checkbox" name="xz_enabled" ${xz.enabled !== false ? 'checked' : ''}>启用小宇宙</label>
            <div class="form-row" style="margin-top:12px"><label>节目管理链接或 podcast_id</label><input type="text" name="xz_target" value="${escapeHtml(xz.show_url || xz.podcast_id || '')}" placeholder="https://podcaster.xiaoyuzhoufm.com/podcast/..."><span class="hint">可从节目管理页地址栏复制。小宇宙当前网页需要精确的节目 ID。</span></div>
            <div class="form-row" style="margin-top:10px"><label>平台显示名称</label><input type="text" name="xz_name" value="${escapeHtml(xz.podcast_name || '')}" placeholder="可选"></div>
          </div>
          <div class="card">
            <label class="check-row"><input type="checkbox" name="xm_enabled" ${xm.enabled !== false ? 'checked' : ''}>启用喜马拉雅</label>
            <div class="form-row" style="margin-top:12px"><label>专辑名称</label><input type="text" name="xm_album" value="${escapeHtml(xm.album_name || '')}" placeholder="发布前用于核对目标专辑"><span class="hint">正式自动提交时会核对页面是否出现该专辑名，避免发错专辑。</span></div>
            <div class="form-row" style="margin-top:10px"><label>标题字数上限</label><input type="number" name="xm_title_max" value="${escapeHtml(xm.limits?.title_max_chars ?? 40)}" min="1" max="200"></div>
          </div>
          <div class="card">
            <label class="check-row"><input type="checkbox" name="ne_enabled" ${ne.enabled !== false ? 'checked' : ''}>启用网易云音乐</label>
            <div class="form-row" style="margin-top:12px"><label>播客/节目名称</label><input type="text" name="ne_name" value="${escapeHtml(ne.podcast_name || '')}" placeholder="可选"></div>
            <div class="form-row" style="margin-top:10px"><label>voicelistId</label><input type="text" name="ne_voicelist" value="${escapeHtml(ne.voicelist_id || '')}" placeholder="可留空，使用账号默认播客"><span class="hint">在网易云作品管理页链接里可看到。</span></div>
          </div>
          <div class="card">
            <label class="check-row"><input type="checkbox" name="bi_enabled" ${bi.enabled !== false ? 'checked' : ''}>启用 Bilibili</label>
            <div class="form-row" style="margin-top:12px"><label>默认合集名称</label><input type="text" name="bi_collection_name" value="${escapeHtml(bi.collection_name || '')}" placeholder="可选，精确匹配"><span class="hint">只有唯一精确匹配时才会自动选择；找不到或同名多项时不会盲选。</span></div>
            <div class="form-row" style="margin-top:10px"><label>默认合集 ID</label><input type="text" name="bi_collection_id" value="${escapeHtml(bi.collection_id || '')}" placeholder="可选，页面属性中的 ID"></div>
            <div class="hint" style="margin-top:10px">话题复用每期的“标签 / Bilibili 话题”字段。Bilibili 仍只会准备到投稿前，不会自动点击投稿。</div>
          </div>
          <div class="card">
            <label class="check-row"><input type="checkbox" name="yt_enabled" ${yt.enabled !== false ? 'checked' : ''}>启用 YouTube（官方 API）</label>
            <div class="form-row" style="margin-top:12px"><label>OAuth client_id</label><input type="text" name="yt_client_id" value="${escapeHtml(yt.client_id || '')}" placeholder="Google Cloud OAuth 客户端 ID"></div>
            <div class="form-row" style="margin-top:10px"><label>OAuth client_secret</label><input type="password" name="yt_client_secret" value="${escapeHtml(yt.client_secret || '')}" autocomplete="off" placeholder="Desktop / Web OAuth 客户端通常需要"><span class="hint">只保存在本机 show.json；不会写入日志或故障包。</span></div>
            <div class="hint" style="margin-top:8px">在 Google Cloud Console 启用 YouTube Data API v3，并在 OAuth 客户端里加入重定向 URI：<span class="mono small-text">${escapeHtml(youtubeCallbackUri())}</span></div>
            <div class="form-row" style="margin-top:10px"><label>默认播放列表 ID</label><input type="text" name="yt_playlist_id" value="${escapeHtml(yt.playlist_id || '')}" placeholder="PL...，可选"></div>
            <div class="form-row" style="margin-top:10px"><label>播放列表名称（仅核对）</label><input type="text" name="yt_playlist_name" value="${escapeHtml(yt.playlist_name || '')}" placeholder="可选"></div>
            <div class="form-row" style="margin-top:10px"><label>上传后的可见性</label><select name="yt_privacy_status">${[['private', '私密'], ['public', '公开'], ['unlisted', '不公开']].map(([value, label]) => `<option value="${value}" ${ytPrivacy === value ? 'selected' : ''}>${label}</option>`).join('')}</select><span class="hint">定时发布会按 YouTube 规则先保持私密，到 publishAt 再公开。</span></div>
            <label class="check-row" style="margin-top:10px"><input type="checkbox" name="yt_made_for_kids" ${yt.made_for_kids ? 'checked' : ''}>标记为面向儿童的内容</label>
            <div class="status-row" style="margin-top:12px"><span class="muted small-text">API 授权状态</span>${youtubeAuthPill(state.bootstrap.youtubeAuth)}</div>
            <div class="button-row" style="margin-top:9px"><button type="button" class="button small primary" id="youtube-auth-button">授权 YouTube</button><button type="button" class="button small ghost" id="youtube-disconnect-button">断开授权</button></div>
            <div class="hint" style="margin-top:10px">视频平台使用 720p 或 1080p video.mp4 与 1920×1080 主封面，不需要方形裁切。</div>
          </div>
        </div>
      </section>
      <div class="action-bar"><div class="muted small-text">配置保存后立即用于下一次检查。</div><div class="button-row"><button type="button" class="button ghost" id="settings-back">返回</button><button class="button primary" type="submit">保存设置</button></div></div>
    </form>`;
  $('#settings-back').addEventListener('click', showHome);
  $('#youtube-auth-button').addEventListener('click', () => startYoutubeOAuth($('#settings-form')));
  $('#youtube-disconnect-button').addEventListener('click', disconnectYoutubeOAuth);
  $('#settings-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await saveSettingsForm(event.currentTarget);
      renderSettings();
      toast('设置已保存', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });
}

function renderDiagnostics() {
  $('#breadcrumb').textContent = '登录与错误日志';
  const boot = state.bootstrap;
  const events = (boot.recentEvents || []).slice(-25).reverse();
  const ffmpegTools = boot.mediaTools?.ffmpeg || {};
  const ffmpegOk = Boolean(ffmpegTools.available ?? boot.platform?.hasFfmpeg);
  const ffmpegInstall = state.ffmpegInstall || boot.ffmpegInstall || null;
  const ffmpegInstalling = ffmpegInstallActive(ffmpegInstall);
  const ffmpegWindows = boot.platform?.os === 'win32';
  let ffmpegStatus = '';
  let ffmpegActions = '';
  if (ffmpegOk) {
    const source = ffmpegTools.source === 'managed' ? '数据目录内置' : '系统 PATH';
    ffmpegStatus = `已安装（${source}）${ffmpegTools.version ? ` · ${escapeHtml(ffmpegTools.version)}` : ''}`;
  } else if (ffmpegInstalling) {
    const phaseNames = { downloading: '下载中', extracting: '解压中', verifying: '校验中' };
    const percent = ffmpegInstall.percent != null && Number.isFinite(Number(ffmpegInstall.percent))
      ? Math.max(0, Math.min(100, Number(ffmpegInstall.percent)))
      : null;
    ffmpegStatus = `正在自动安装 · ${phaseNames[ffmpegInstall.status] || '安装中'}${percent != null ? ` ${Math.round(percent)}%` : ''}`;
  } else if (ffmpegInstall?.status === 'failed') {
    ffmpegStatus = `自动安装失败：${escapeHtml(ffmpegInstall.error || '未知错误')}`;
    ffmpegActions = `${ffmpegWindows ? '<button class="button small primary" id="diagnostics-ffmpeg-install-button">重试自动安装</button>' : ''}<button class="button small" id="diagnostics-refresh-ffmpeg-button">重新检测 FFmpeg</button>`;
  } else {
    ffmpegStatus = ffmpegWindows ? '未安装，可自动下载便携版（约 50MB 起）' : '未安装，请手动安装 ffmpeg';
    ffmpegActions = `${ffmpegWindows ? '<button class="button small primary" id="diagnostics-ffmpeg-install-button">自动安装 FFmpeg</button>' : ''}<button class="button small" id="diagnostics-refresh-ffmpeg-button">重新检测 FFmpeg</button>`;
  }
  const platformRows = Object.entries(PLATFORM_NAMES).map(([id, name]) => {
    const meta = boot.platforms?.[id] || {};
    const isOauth = meta.authType === 'oauth';
    const status = isOauth
      ? youtubeAuthPill(boot.youtubeAuth, `login-status-${id}`)
      : `<span id="login-status-${id}" class="pill muted">尚未检查</span>`;
    const actions = isOauth
      ? `<button class="button small" data-youtube-auth>授权 YouTube</button><button class="button small ghost" data-check-login="${id}">检查授权</button>`
      : `<button class="button small" data-open-login="${id}">打开平台页面</button><button class="button small ghost" data-check-login="${id}">检查登录</button>`;
    return `
    <div class="status-card">
      <div class="status-row"><strong>${name}</strong>${status}</div>
      <div class="button-row" style="margin-top:9px">${actions}</div>
    </div>`;
  }).join('');
  $('#main-content').innerHTML = `
    <div class="section-title"><div><h1>登录与诊断</h1><div class="muted small-text" style="margin-top:5px">网页登录在专用浏览器中完成；YouTube 使用 Google OAuth。本工具不会读取或记录密码、Cookie。</div></div></div>
    <section class="card">
      <div class="card-header"><h2>运行环境</h2><span class="pill">v${escapeHtml(boot.version)}</span></div>
      <div class="settings-grid">
        <strong>数据目录</strong><span class="mono small-text">${escapeHtml(boot.dataDir)}</span>
        <strong>Node</strong><span>${escapeHtml(boot.platform.node)} · ${escapeHtml(boot.platform.os)} / ${escapeHtml(boot.platform.arch)}</span>
        <strong>FFmpeg</strong><span>${ffmpegStatus}</span>
        <strong>ffprobe</strong><span>${boot.platform.hasFfprobe ? '已安装，将使用精确媒体信息' : '未安装，使用内置解析器'}</span>
        <strong>专用浏览器</strong><span id="browser-detail">${boot.browser?.running ? `${escapeHtml(boot.browser.browser || 'Chrome')}，端口 ${boot.browser.port}` : '未运行'}</span></div>
      ${ffmpegActions ? `<div class="button-row" style="margin-top:12px">${ffmpegActions}</div>` : ''}
      <div class="button-row" style="margin-top:14px"><button class="button primary" id="start-browser-button">启动专用浏览器</button><button class="button" id="check-all-login-button">检查全部平台状态</button></div>
    </section>
    <section class="card">
      <div class="card-header"><h2>平台登录 / API 授权</h2><span class="muted small-text">验证码、扫码和 Google 授权需要你亲自完成</span></div>
      <div class="grid-3">${platformRows}</div>
    </section>
    <section class="card">
      <div class="card-header"><h2>导出错误日志</h2></div>
      <p class="muted">生成一个本地 ZIP，包含程序版本、任务步骤、错误信息、状态文件和脱敏日志。不会包含 Cookie、OAuth Token、浏览器配置、音频和完整简介。</p>
      <label class="check-row" style="margin-bottom:12px"><input type="checkbox" id="bundle-screenshots">包含最近失败截图（截图可能显示页面画面）</label>
      <div class="button-row"><button class="button primary" id="export-bundle-button">导出脱敏故障包</button><span id="bundle-result" class="muted small-text"></span></div>
    </section>
    <section class="card">
      <div class="card-header"><h2>最近日志</h2><button class="button small ghost" id="refresh-diagnostics-button">刷新</button></div>
      <pre class="code">${escapeHtml(events.length ? events.map((event) => `${event.ts} [${event.level}] ${event.scope || ''}${event.platform ? '/' + event.platform : ''} ${event.message || ''}`).join('\n') : '暂无日志')}</pre>
    </section>`;
  $('#start-browser-button').addEventListener('click', startBrowser);
  $('#check-all-login-button').addEventListener('click', () => checkLogins());
  $$('[data-open-login]').forEach((button) => button.addEventListener('click', async () => {
    try { await api('/api/browser/open', { method: 'POST', body: { platform: button.dataset.openLogin } }); toast('已在专用浏览器中打开，请在该窗口完成登录'); }
    catch (err) { toast(err.message, 'error'); }
  }));
  $$('[data-youtube-auth]').forEach((button) => button.addEventListener('click', () => startYoutubeOAuth()));
  $$('[data-check-login]').forEach((button) => button.addEventListener('click', () => checkLogins([button.dataset.checkLogin])));
  $('#export-bundle-button').addEventListener('click', exportSupportBundle);
  $('#diagnostics-ffmpeg-install-button')?.addEventListener('click', startFfmpegInstall);
  $('#diagnostics-refresh-ffmpeg-button')?.addEventListener('click', refreshDiagnosticsFfmpeg);
  $('#refresh-diagnostics-button').addEventListener('click', async () => { await loadEpisodeList(); renderDiagnostics(); });
}

async function refreshDiagnosticsFfmpeg() {
  try {
    await loadEpisodeList(true);
    if (state.view === 'diagnostics') renderDiagnostics();
    if (state.bootstrap?.mediaTools?.ffmpeg?.available) {
      toast('已检测到 FFmpeg', 'success');
    } else if (ffmpegInstallActive()) {
      startFfmpegPolling();
      toast('FFmpeg 仍在自动安装中');
    } else {
      toast(state.ffmpegInstall?.status === 'failed' ? 'FFmpeg 自动安装失败，请重试或手动安装' : '仍未检测到 FFmpeg', 'error');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function startBrowser() {
  try {
    const data = await api('/api/browser/start', { method: 'POST', body: {} });
    state.bootstrap.browser = data.browser;
    updateShell();
    if (state.view === 'diagnostics') renderDiagnostics();
    toast('专用浏览器已启动', 'success');
  } catch (err) { toast(err.message, 'error'); }
}

async function checkLogins(platforms = null) {
  try {
    const body = platforms ? { platform: platforms[0] } : {};
    const data = await api('/api/browser/check', { method: 'POST', body });
    state.bootstrap.browser = data.browser;
    updateShell();
    for (const [platform, result] of Object.entries(data.results || {})) {
      const isYoutube = platform === 'youtube';
      const pill = $(`#login-status-${platform}`);
      if (pill) {
        pill.textContent = result.loggedIn ? (isYoutube ? '已授权' : '已登录') : (isYoutube ? '需要授权' : '需要登录');
        pill.className = `pill ${result.loggedIn ? 'ok' : 'warn'}`;
        pill.title = result.message || '';
      }
      if (isYoutube) {
        state.bootstrap.youtubeAuth = {
          ...(state.bootstrap.youtubeAuth || {}),
          configured: Boolean(state.bootstrap.show?.platforms?.youtube?.client_id),
          authorized: Boolean(result.loggedIn),
          can_refresh: !result.loggedIn,
          message: result.message || '',
        };
      }
      if (!result.loggedIn && !platforms) toast(`${PLATFORM_NAMES[platform]}${isYoutube ? '需要授权' : '需要登录'}`, 'error');
    }
    if (!platforms) toast('平台状态检查完成');
  } catch (err) { toast(err.message, 'error'); }
}

async function downloadSupportBundle({ episodeId = null, includeScreenshots = false } = {}) {
  const data = await api('/api/support-bundle', { method: 'POST', body: { episodeId, includeScreenshots } });
  const response = await fetch(data.downloadPath, { headers: { 'x-publisher-token': token } });
  if (!response.ok) throw new Error('下载故障包失败。');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = data.filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return data;
}

async function exportSupportBundle() {
  const button = $('#export-bundle-button');
  if (button) button.disabled = true;
  try {
    const data = await downloadSupportBundle({
      episodeId: state.episode?.id || null,
      includeScreenshots: Boolean($('#bundle-screenshots')?.checked),
    });
    const result = $('#bundle-result');
    if (result) result.textContent = `已生成：${data.filename}（${formatBytes(data.sizeBytes)}）`;
    toast('故障包已生成并下载', 'success');
  } catch (err) { toast(err.message, 'error'); }
  finally { if (button) button.disabled = false; }
}

function showHelp() {
  showModal(`<div class="modal-header"><h2>使用说明</h2><button class="modal-close">×</button></div>
    <ol style="line-height:1.9;padding-left:20px">
      <li><strong>首次设置：</strong>填写节目名称、各平台目标，以及 Bilibili 默认合集和 YouTube OAuth 信息。</li>
      <li><strong>登录或授权：</strong>小宇宙、喜马拉雅、网易云音乐、Bilibili 在专用浏览器里手动登录一次；YouTube 在设置页点击“授权 YouTube”完成 Google OAuth。</li>
      <li><strong>每一期：</strong>新建节目 → 填标题、简介和标签 → 上传音频和 1920×1080 主封面；投音频平台时确认方图裁切，投 Bilibili / YouTube 时先生成 720p（默认）或 1080p 视频。</li>
      <li><strong>先检查：</strong>点击“检查”查看资产、错误、警告、时长和时间轴。</li>
      <li><strong>准备或发布：</strong>“准备 / 预检”不会正式提交；正式发布时，YouTube 走官方 API，其他平台由浏览器完成定时/立即提交并核对结果。</li>
      <li><strong>出问题时：</strong>在诊断页导出脱敏故障包，把 ZIP 发给维护者即可。</li>
    </ol>
    <div class="issue warning"><span class="issue-level">注意</span><div>平台网页经常改版，自动填入属于实验性功能。程序找不到按钮或输入框时会停止并保存截图，不会盲点提交。</div></div>
    <div class="modal-actions"><button class="button primary" id="help-close">知道了</button></div>`);
  $('#help-close').addEventListener('click', closeModal);
}

function revokePreviewUrls() {
  for (const url of state.previewUrls) URL.revokeObjectURL(url);
  state.previewUrls = [];
}

function platformCheckboxes(meta) {
  const selected = Array.isArray(meta.platforms) ? meta.platforms : [];
  const show = state.bootstrap.show;
  return Object.keys(PLATFORM_NAMES).map((id) => {
    const cfg = show.platforms?.[id];
    const disabled = cfg?.enabled === false ? 'disabled' : '';
    const checked = selected.includes(id) ? 'checked' : '';
    return `<label class="check-row"><input type="checkbox" name="platform" value="${id}" ${checked} ${disabled}>${PLATFORM_NAMES[id]}${cfg?.enabled === false ? '（未启用）' : ''}</label>`;
  }).join('');
}

function mediaInfoText(episode) {
  const audio = episode.media?.audio;
  if (!audio) return '尚未上传音频，或该文件来自旧版 episode.md。';
  return `${formatDuration(audio.durationSec)} · ${Number.isFinite(audio.bitrateBps) ? Math.round(audio.bitrateBps / 1000) + ' kbps' : '未知码率'} · ${formatBytes(audio.sizeBytes)} · ${audio.codec || '未知编码'}`;
}

function renderEpisode() {
  if (state.renderedEpisodeId === state.episode.id) state.episode = preserveEpisodeFormDraft(state.episode);
  state.renderedEpisodeId = state.episode.id;
  revokePreviewUrls();
  const episode = state.episode;
  const meta = episode.meta;
  const show = state.bootstrap.show;
  const hasSquare = Boolean(episode.files?.square?.exists && meta.cover_square);
  const hasCover = Boolean(episode.files?.cover?.exists);
  const squareReady = hasSquare || (episode.media?.cover?.width && episode.media.cover.width === episode.media.cover.height && episode.files?.cover?.exists && !meta.cover_square);
  const coverDesign = episode.media?.cover_design || null;
  const selectedTemplate = coverDesign?.templateId === FOUR_GRID_TEMPLATE_ID ? FOUR_GRID_TEMPLATE_ID : SINGLE_TEMPLATE_ID;
  const selectedTemplateName = COVER_TEMPLATES[selectedTemplate]?.name || '单图模板';
  $('#breadcrumb').textContent = `第 ${episode.id} 期`;
  $('#main-content').innerHTML = `
    <div class="section-title"><div><h1>第 ${escapeHtml(episode.id)} 期</h1><div class="muted small-text" style="margin-top:5px">${escapeHtml(meta.title || '尚未填写标题')}</div></div><div class="button-row"><button class="button ghost small" id="episode-home-button">返回列表</button></div></div>
    <section class="card">
      <div class="card-header"><h2>基本信息</h2><span class="muted small-text">保存后会同步写入 episode.md</span></div>
      <div class="form-grid">
        <div class="form-row full"><label for="title-input">标题</label><input id="title-input" type="text" value="${escapeHtml(meta.title || '')}" placeholder="输入本期节目标题"></div>
        <div class="form-row full"><label for="description-input">简介与时间轴</label><textarea id="description-input" placeholder="每行一个自然段；时间轴行以 00:15:00 或 15:00 开头">${escapeHtml(episode.description || '')}</textarea><span class="hint">程序只检查时间轴顺序和是否超过音频时长，不会改写简介。</span></div>
        <div class="form-row full"><label for="tags-input">标签 / Bilibili 话题 / YouTube tags</label><input id="tags-input" type="text" value="${escapeHtml((meta.tags || []).join('，'))}" placeholder="用中文逗号或英文逗号分隔"><span class="hint">Bilibili 会优先选择完全匹配的已有话题；没有现成话题时改为普通视频标签，不自动创建新话题。YouTube 会写入视频 tags。</span></div>
        <div class="form-row"><label>目标平台</label><div style="display:flex;gap:14px;flex-wrap:wrap;padding-top:4px">${platformCheckboxes(meta)}</div></div>
        <div class="form-row"><label for="publish-mode">发布方式</label><select id="publish-mode">${Object.entries(MODE_NAMES).map(([value, label]) => `<option value="${value}" ${meta.publish_mode === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
        <div class="form-row" id="publish-at-row" style="${meta.publish_mode === 'scheduled' ? '' : 'display:none'}"><label for="publish-at">定时发布时间</label><input id="publish-at" type="datetime-local" value="${escapeHtml(toLocalDateTimeInput(meta.publish_at))}"></div>
        <div class="form-row"><label for="privacy-select">可见范围</label><select id="privacy-select"><option value="public" ${meta.privacy === 'public' ? 'selected' : ''}>公开</option><option value="private" ${meta.privacy === 'private' ? 'selected' : ''}>私密</option></select></div>
        <div class="form-row"><label>AI 内容标记</label><label class="check-row" style="padding-top:7px"><input id="ai-generated" type="checkbox" ${meta.ai_generated ? 'checked' : ''}>包含 AI 生成内容</label></div>
      </div>
    </section>
    <section class="card">
      <div class="card-header"><h2>音频</h2><span class="muted small-text">支持 MP3、M4A、WAV</span></div>
      <div class="media-drop" id="audio-drop">
        <div class="button-row"><label class="button" for="audio-file-input">选择音频</label><input id="audio-file-input" type="file" accept=".mp3,.m4a,.wav,audio/*" style="display:none"><span class="muted small-text">也可以把文件拖到这里</span></div>
        <div id="audio-upload-progress" class="upload-progress" style="display:none"><span></span></div>
        <div class="media-preview"><div class="file-meta"><strong>${escapeHtml(episode.files?.audio?.name || '尚未上传')}</strong><span class="muted small-text">${escapeHtml(mediaInfoText(episode))}</span></div></div>
      </div>
    </section>
    <section class="card">
      <div class="card-header"><h2>封面</h2><span class="muted small-text">先确认 1920×1080 主封面，再从主封面裁出 1080×1080 方图</span></div>
      <div class="grid-2">
        <div class="media-drop" id="cover-drop">
          <div class="form-row cover-template-row">
            <label for="cover-template-select">封面模板</label>
            <select id="cover-template-select">
              <option value="${SINGLE_TEMPLATE_ID}" ${selectedTemplate === SINGLE_TEMPLATE_ID ? 'selected' : ''}>单图模板</option>
              <option value="${FOUR_GRID_TEMPLATE_ID}" ${selectedTemplate === FOUR_GRID_TEMPLATE_ID ? 'selected' : ''}>四图模板（斜切）</option>
            </select>
          </div>
          <div id="single-cover-panel" class="cover-template-panel" style="${selectedTemplate === SINGLE_TEMPLATE_ID ? '' : 'display:none'}">
            <div class="button-row"><label class="button" for="cover-file-input">选择 1 张图片</label><input id="cover-file-input" type="file" accept=".jpg,.jpeg,.png,.webp,.bmp,image/*" style="display:none"><span class="muted small-text">JPG / PNG / WebP / BMP · 自动裁切铺满 16:9</span></div>
          </div>
          <div id="four-cover-panel" class="cover-template-panel" style="${selectedTemplate === FOUR_GRID_TEMPLATE_ID ? '' : 'display:none'}">
            <div class="button-row"><label class="button" for="four-cover-file-input">选择 4 张图片</label><input id="four-cover-file-input" type="file" accept=".jpg,.jpeg,.png,.webp,.bmp,image/*" multiple style="display:none"><span class="muted small-text">进入四图工作台拖动、缩放、交换位置</span></div>
          </div>
          <div id="cover-upload-progress" class="upload-progress" style="display:none"><span></span></div>
          <div class="media-preview">
            <img id="cover-original-preview" class="cover-master-preview" alt="16:9 主封面" style="${hasCover ? '' : 'display:none'}">
            <div class="file-meta">
              <strong>${escapeHtml(episode.media?.cover?.width ? `${episode.media.cover.width} × ${episode.media.cover.height}` : (hasCover ? '16:9 主封面' : '尚未生成主封面'))}</strong>
              <span class="muted small-text">${hasCover ? `当前模板：${escapeHtml(selectedTemplateName)} · 主封面用于视频和裁方图` : '单图会自动裁切铺满 16:9；四图使用 1920×1080 斜切模板'}</span>
            </div>
          </div>
        </div>
        <div class="media-drop">
          <div class="media-preview">
            <img id="square-cover-preview" alt="方形封面" style="${hasSquare ? '' : 'display:none'}">
            <div class="file-meta">
              <strong>${squareReady ? '方形封面已确认' : '尚未确认方形裁切'}</strong>
              <span class="muted small-text">${squareReady ? '将用于小宇宙、喜马拉雅、网易云音乐' : '生成 16:9 主封面后，拖动方框裁切 1080×1080 方图'}</span>
              <div class="button-row" style="margin-top:9px">${hasCover ? '<button class="button small" id="recrop-button">重新裁切方图</button>' : ''}</div>
            </div>
          </div>
        </div>
      </div>
    </section>
    <section class="card" id="video-card">
      <div class="card-header"><h2>视频版</h2><span class="muted small-text">1920×1080 主封面 + 音频 → 720p / 1080p MP4</span></div>
      <div id="video-panel"></div>
    </section>
    <section class="card">
      <div class="card-header"><h2>检查结果</h2><button class="button small" id="validate-card-button">检查第 ${escapeHtml(episode.id)} 期</button></div>
      <div id="validation-panel"></div>
    </section>
    <section class="card">
      <div class="card-header"><h2>浏览器任务</h2><span class="muted small-text">准备模式只填表，正式发布才会提交</span></div>
      <div id="job-panel"></div>
    </section>
    <div class="action-bar">
      <div class="button-row"><button class="button" id="save-episode-button">保存信息</button><button class="button" id="validate-button">检查</button></div>
      <div class="button-row"><button class="button" id="prepare-button">准备 / 预检</button><button class="button danger" id="publish-button">确认发布</button></div>
    </div>`;
  $('#episode-home-button').addEventListener('click', showHome);
  $('#save-episode-button').addEventListener('click', () => saveEpisodeForm(false));
  $('#validate-button').addEventListener('click', validateCurrentEpisode);
  $('#validate-card-button').addEventListener('click', validateCurrentEpisode);
  $('#prepare-button').addEventListener('click', () => beginBrowserAction('prepare'));
  $('#publish-button').addEventListener('click', () => beginBrowserAction('publish'));
  $('#publish-mode').addEventListener('change', (event) => { $('#publish-at-row').style.display = event.target.value === 'scheduled' ? '' : 'none'; });
  $('#audio-file-input').addEventListener('change', (event) => { if (event.target.files[0]) uploadAudio(event.target.files[0]); });
  $('#cover-template-select').addEventListener('change', (event) => {
    const four = event.target.value === FOUR_GRID_TEMPLATE_ID;
    $('#single-cover-panel').style.display = four ? 'none' : '';
    $('#four-cover-panel').style.display = four ? '' : 'none';
  });
  $('#cover-file-input').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) uploadSingleCover(file);
  });
  $('#four-cover-file-input').addEventListener('change', (event) => {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!files.length) return;
    if (files.length !== 4) { toast('四图模板需要恰好选择 4 张图片。', 'error'); return; }
    openFourGridCover(files);
  });
  $('#recrop-button')?.addEventListener('click', recropCurrentCover);
  bindDropzone($('#audio-drop'), (file) => uploadAudio(file), /\.(mp3|m4a|wav)$/i);
  bindDropzone($('#single-cover-panel'), (file) => uploadSingleCover(file), /\.(jpg|jpeg|png|webp|bmp)$/i);
  renderValidationPanel();
  renderVideoPanel();
  if (ffmpegInstallActive()) startFfmpegPolling();
  const job = state.activeJob || episode.lastJobs?.[0] || null;
  updateJobPanel(job);
  loadEpisodePreviews();
}

function bindDropzone(element, callback, filePattern) {
  if (!element) return;
  element.addEventListener('dragover', (event) => { event.preventDefault(); element.style.borderColor = '#2563eb'; });
  element.addEventListener('dragleave', () => { element.style.borderColor = ''; });
  element.addEventListener('drop', (event) => {
    event.preventDefault(); element.style.borderColor = '';
    const file = [...(event.dataTransfer?.files || [])].find((item) => filePattern.test(item.name));
    if (file) callback(file); else toast('拖入的文件类型不正确', 'error');
  });
}

async function loadEpisodePreviews() {
  const episode = state.episode;
  const pairs = [['cover', '#cover-original-preview'], ['square', '#square-cover-preview']];
  for (const [kind, selector] of pairs) {
    const image = $(selector);
    if (!image || image.style.display === 'none') continue;
    try {
      const response = await fetch(`/api/episodes/${encodeURIComponent(episode.id)}/media?kind=${kind}&t=${Date.now()}`, { headers: { 'x-publisher-token': token } });
      if (!response.ok) continue;
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      state.previewUrls.push(url);
      image.src = url;
    } catch {}
  }
}

function formatEta(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return '';
  const rounded = Math.ceil(value);
  if (rounded < 60) return `${rounded} 秒`;
  return `${Math.floor(rounded / 60)} 分 ${rounded % 60} 秒`;
}

function videoSourceReadiness() {
  const episode = state.episode;
  const audio = Boolean(episode?.files?.audio?.exists && episode?.meta?.audio);
  const cover = Boolean(
    episode?.files?.cover?.exists
    && episode?.meta?.cover
    && Number(episode.media?.cover?.width) === 1920
    && Number(episode.media?.cover?.height) === 1080,
  );
  return { audio, cover, ok: audio && cover };
}

function currentVideoTools() {
  const tools = state.bootstrap?.mediaTools || {};
  return {
    ffmpeg: { available: Boolean(tools.ffmpeg?.available ?? state.bootstrap?.platform?.hasFfmpeg) },
    ffprobe: { available: Boolean(tools.ffprobe?.available ?? state.bootstrap?.platform?.hasFfprobe) },
  };
}

const VIDEO_RESOLUTIONS = {
  '720p': { label: '720p', width: 1280, height: 720, summary: '1280×720' },
  '1080p': { label: '1080p', width: 1920, height: 1080, summary: '1920×1080' },
};

function videoResolutionOf(video) {
  const profile = video?.metadata?.profile;
  if (profile?.resolution === '720p' || profile?.resolution === '1080p') return profile.resolution;
  const height = Number(profile?.height ?? video?.metadata?.actual?.height);
  if (height === 1080) return '1080p';
  if (height === 720) return '720p';
  return null;
}

function currentVideoResolution() {
  return state.videoResolution === '1080p' ? '1080p' : '720p';
}

const FFMPEG_INSTALL_PHASES = ['downloading', 'extracting', 'verifying'];

function ffmpegInstallActive(install = state.ffmpegInstall) {
  return Boolean(install && FFMPEG_INSTALL_PHASES.includes(install.status));
}

function urlHost(value) {
  try { return new URL(value).hostname; } catch { return ''; }
}

function videoOutputText(video) {
  const actual = video.metadata?.actual || {};
  const width = Number(actual.width) || 1280;
  const height = Number(actual.height) || 720;
  const videoCodec = String(actual.videoCodec || 'h264').toUpperCase();
  const audioCodec = String(actual.audioCodec || 'aac').toUpperCase();
  const audioKbps = Math.round((Number(actual.audioBitrateBps) || 128000) / 1000);
  const durationSec = actual.durationSec ?? state.episode?.media?.audio?.durationSec;
  const totalKbps = Number(actual.totalBitrateBps) > 0 ? Math.round(Number(actual.totalBitrateBps) / 1000) : null;
  return [
    `${width} × ${height}`,
    `${videoCodec} / ${audioCodec} ${audioKbps} kbps`,
    totalKbps ? `总码率约 ${totalKbps} kbps` : null,
    formatDuration(durationSec),
    formatBytes(video.sizeBytes),
  ].filter(Boolean).join(' · ');
}

function videoPreviewHtml(video) {
  if (!video?.exists) return '';
  const episodeId = encodeURIComponent(state.episode.id);
  const version = encodeURIComponent(video.metadata?.generatedAt || video.sizeBytes || 'current');
  const url = `/api/episodes/${episodeId}/media?kind=video&token=${encodeURIComponent(token)}&t=${version}`;
  return `<div class="video-preview-wrap"><video class="video-preview" controls preload="metadata" src="${escapeHtml(url)}"></video></div>
    <div class="button-row" style="margin-top:10px"><a class="button small" href="${escapeHtml(url)}" download="video.mp4">下载 video.mp4</a><span class="muted small-text">首帧使用当前 16:9 主封面</span></div>`;
}

function videoProgressText(task) {
  const parts = [];
  if (task.percent != null && Number.isFinite(Number(task.percent))) parts.push(`${Math.round(Number(task.percent))}%`);
  else parts.push('正在编码');
  if (task.speed) parts.push(`速度 ${task.speed}`);
  if (task.etaSec != null && Number.isFinite(Number(task.etaSec))) parts.push(`预计剩余 ${formatEta(task.etaSec)}`);
  return parts.join(' · ');
}

function updateVideoProgressDom(task) {
  const panel = $('#video-panel');
  const status = $('.video-status', panel || document);
  if (!panel || !status || status.dataset.taskId !== task.id) {
    renderVideoPanel();
    return;
  }
  const percent = task.percent != null && Number.isFinite(Number(task.percent))
    ? Math.max(0, Math.min(100, Number(task.percent)))
    : null;
  const bar = $('#video-progress-bar', panel);
  const meta = $('#video-progress-meta', panel);
  const phase = $('#video-progress-phase', panel);
  if (bar) {
    bar.parentElement?.classList.toggle('indeterminate', percent == null);
    bar.style.width = percent == null ? '' : `${percent}%`;
  }
  if (meta) meta.textContent = videoProgressText(task);
  if (phase) phase.textContent = VIDEO_PHASE_NAMES[task.phase] || '正在生成';
}

function renderVideoPanel() {
  const panel = $('#video-panel');
  if (!panel || !state.episode) return;
  const tools = currentVideoTools();
  const ffmpegOk = tools.ffmpeg.available;
  const ready = videoSourceReadiness();
  const video = state.episode.video || { exists: false, fresh: false, staleReasons: [] };
  const task = state.videoTask;
  const running = Boolean(task && ['queued', 'running'].includes(task.status));
  const resolution = currentVideoResolution();
  const resolutionInfo = VIDEO_RESOLUTIONS[resolution];
  const existingResolution = videoResolutionOf(video);
  const resolutionSelect = `<label class="video-resolution-field muted small-text">分辨率 <select id="video-resolution-select"><option value="720p"${resolution === '720p' ? ' selected' : ''}>720p（1280×720，默认）</option><option value="1080p"${resolution === '1080p' ? ' selected' : ''}>1080p（1920×1080）</option></select></label>`;
  let statusHtml = '';

  if (running) {
    const percent = task.percent != null && Number.isFinite(Number(task.percent))
      ? Math.max(0, Math.min(100, Number(task.percent)))
      : null;
    const taskResolution = task.resolution === '1080p' ? '1080p' : task.resolution === '720p' ? '720p' : resolution;
    statusHtml = `<div class="video-status" data-task-id="${escapeHtml(task.id)}" data-status="${escapeHtml(task.status)}">
      <div class="status-row"><div><strong>正在生成 ${taskResolution} 视频版</strong><div class="muted small-text">固定 H.264 + AAC，后台生成中</div></div><span class="pill info" id="video-progress-phase">${escapeHtml(VIDEO_PHASE_NAMES[task.phase] || '正在生成')}</span></div>
      <div class="upload-progress video-progress ${percent == null ? 'indeterminate' : ''}"><span id="video-progress-bar" style="${percent == null ? '' : `width:${percent}%`}"></span></div>
      <div class="video-progress-meta" id="video-progress-meta">${escapeHtml(videoProgressText(task))}</div>
    </div>`;
  } else if (task?.status === 'failed') {
    statusHtml = `<div class="video-status">
      <div class="status-row"><div><strong>视频生成失败</strong><div class="muted small-text">已有视频不会被删除，可以修正问题后重试</div></div><span class="pill error">失败</span></div>
      <div class="error-text" style="margin-top:10px">${escapeHtml(task.code ? `[${task.code}] ` : '')}${escapeHtml(task.error || '未知错误')}</div>
      ${task.details?.stderrTail ? `<details class="video-error-details"><summary>查看 FFmpeg 输出</summary><pre class="code">${escapeHtml(task.details.stderrTail)}</pre></details>` : ''}
      <div class="button-row" style="margin-top:12px">${resolutionSelect}<button class="button" id="video-generate-button" ${ffmpegOk && ready.ok ? '' : 'disabled'}>重新生成 ${resolutionInfo.label} 视频</button>${!ffmpegOk ? '<span class="muted small-text">需要先安装 FFmpeg</span>' : (!ready.ok ? '<span class="muted small-text">需要先准备音频和 1920×1080 主封面</span>' : '')}</div>
    </div>`;
  } else if (video.exists && video.fresh) {
    const switchHint = existingResolution && existingResolution !== resolution
      ? `<div class="muted small-text" style="margin-top:8px">当前文件是 ${existingResolution}，点击后会按 ${resolution} 重新生成。</div>`
      : '';
    statusHtml = `<div class="video-status">
      <div class="status-row"><div><strong>视频版已生成</strong><div class="muted small-text">${escapeHtml(videoOutputText(video))}</div></div><span class="pill ok">可播放</span></div>
      <div class="muted small-text" style="margin-top:8px">生成于 ${escapeHtml(formatDate(video.metadata?.generatedAt))} · 已记录音频和主封面的来源信息</div>
      ${switchHint}
      <div class="button-row" style="margin-top:12px">${resolutionSelect}<button class="button small" id="video-generate-button" ${ffmpegOk && ready.ok ? '' : 'disabled'}>按 ${resolutionInfo.label} 重新生成</button>${!ffmpegOk ? '<span class="muted small-text">当前未检测到 FFmpeg，无法重新生成</span>' : ''}</div>
    </div>`;
  } else if (!ffmpegOk) {
    const install = state.ffmpegInstall;
    const installing = ffmpegInstallActive(install);
    const failed = install?.status === 'failed';
    const isWindows = state.bootstrap?.platform?.os === 'win32';
    if (installing) {
      const percent = install.percent != null && Number.isFinite(Number(install.percent))
        ? Math.max(0, Math.min(100, Number(install.percent)))
        : null;
      const phaseNames = { downloading: '下载中', extracting: '解压中', verifying: '校验中' };
      const received = Number(install.receivedBytes) || 0;
      const total = Number(install.totalBytes) || 0;
      const sizeText = total > 0 ? `${formatBytes(received)} / ${formatBytes(total)}` : (received > 0 ? `已下载 ${formatBytes(received)}` : '');
      const host = install.sourceUrl ? urlHost(install.sourceUrl) : '';
      statusHtml = `<div class="video-status">
        <div class="status-row"><div><strong>正在自动安装 FFmpeg 视频组件</strong><div class="muted small-text">无需手动操作，完成后会自动启用视频生成（约 50MB 起）</div></div><span class="pill info">${escapeHtml(phaseNames[install.status] || '安装中')}${percent != null ? ` ${Math.round(percent)}%` : ''}</span></div>
        <div class="upload-progress video-progress ${percent == null ? 'indeterminate' : ''}"><span style="${percent == null ? '' : `width:${percent}%`}"></span></div>
        <div class="video-progress-meta">${escapeHtml(sizeText || '正在连接下载源…')}${host ? ` · ${escapeHtml(host)}` : ''}</div>
      </div>`;
    } else if (failed) {
      statusHtml = `<div class="video-status">
        <div class="status-row"><div><strong>FFmpeg 自动安装失败</strong><div class="muted small-text">视频版需要 FFmpeg；可以重试，或手动安装</div></div><span class="pill error">失败</span></div>
        <div class="error-text" style="margin-top:10px">${escapeHtml(install.error || '未知错误')}</div>
        <div class="button-row" style="margin-top:12px">${isWindows ? '<button class="button primary" id="ffmpeg-install-button">重试自动安装</button>' : ''}<button class="button" id="video-refresh-tools-button">重新检测 FFmpeg</button></div>
        <div class="issue warning" style="margin-top:12px"><span class="issue-level">手动</span><div>Windows 可在终端执行 <code>winget install Gyan.FFmpeg</code>；macOS 可用 <code>brew install ffmpeg</code>，安装后点击“重新检测 FFmpeg”。</div></div>
      </div>`;
    } else {
      statusHtml = `<div class="video-status">
        <div class="status-row"><div><strong>视频生成不可用</strong><div class="muted small-text">需要本机安装 FFmpeg</div></div><span class="pill error">FFmpeg 未安装</span></div>
        <div class="issue warning" style="margin-top:12px"><span class="issue-level">安装</span><div>Windows 可自动下载便携版 FFmpeg（约 50MB 起，保存在数据目录，不改系统环境）；macOS 可用 <code>brew install ffmpeg</code>。</div></div>
        <div class="button-row" style="margin-top:12px">${isWindows ? '<button class="button primary" id="ffmpeg-install-button">自动安装 FFmpeg</button>' : ''}<button class="button" id="video-refresh-tools-button">重新检测 FFmpeg</button></div>
      </div>`;
    }
  } else if (video.exists) {
    const reasons = (video.staleReasons || []).map((reason) => VIDEO_STALE_REASON_NAMES[reason] || reason).join('、') || '来源文件已变化';
    statusHtml = `<div class="video-status">
      <div class="status-row"><div><strong>视频版需要重新生成</strong><div class="muted small-text">${escapeHtml(videoOutputText(video))}</div></div><span class="pill warn">已过期</span></div>
      <div class="issue warning" style="margin-top:12px"><span class="issue-level">变化</span><div>${escapeHtml(reasons)}。旧文件仍可预览，但建议重新生成后再用于视频平台上传。</div></div>
      <div class="button-row" style="margin-top:12px">${resolutionSelect}<button class="button" id="video-generate-button" ${ready.ok ? '' : 'disabled'}>重新生成 ${resolutionInfo.label} 视频</button>${!ready.ok ? '<span class="muted small-text">需要先准备音频和 1920×1080 主封面</span>' : ''}</div>
    </div>`;
  } else {
    const missing = [];
    if (!ready.audio) missing.push('音频');
    if (!ready.cover) missing.push('1920×1080 主封面');
    statusHtml = `<div class="video-status">
      <div class="status-row"><div><strong>尚未生成视频版</strong><div class="muted small-text">输出 ${resolutionInfo.summary} · 30fps · H.264 低码率 · AAC 128 kbps</div></div><span class="pill muted">未生成</span></div>
      <div class="muted small-text" style="margin-top:8px">${missing.length ? `还需要：${escapeHtml(missing.join('、'))}` : '将使用当前 16:9 主封面作为首帧和静态画面，生成与音频等长的 MP4。'}</div>
      <div class="button-row" style="margin-top:12px">${resolutionSelect}<button class="button primary" id="video-generate-button" ${ready.ok ? '' : 'disabled'}>生成 ${resolutionInfo.label} 视频</button>${missing.length ? '<span class="muted small-text">补全后再生成</span>' : ''}</div>
    </div>`;
  }

  panel.innerHTML = `${statusHtml}${videoPreviewHtml(video)}`;
  $('#video-generate-button')?.addEventListener('click', startVideoGeneration);
  $('#video-refresh-tools-button')?.addEventListener('click', refreshVideoTools);
  $('#ffmpeg-install-button')?.addEventListener('click', startFfmpegInstall);
  $('#video-resolution-select')?.addEventListener('change', (event) => {
    state.videoResolution = event.target.value === '1080p' ? '1080p' : '720p';
    renderVideoPanel();
  });
}

function clearVideoPolling() {
  if (state.videoTimer) clearTimeout(state.videoTimer);
  state.videoTimer = null;
}

function clearFfmpegPolling() {
  if (state.ffmpegTimer) clearTimeout(state.ffmpegTimer);
  state.ffmpegTimer = null;
}

function startFfmpegPolling() {
  if (state.ffmpegTimer) return;
  if (state.view === 'diagnostics') {
    const pollDiagnostics = async () => {
      state.ffmpegTimer = null;
      if (state.view !== 'diagnostics') return;
      try {
        const boot = await api('/api/bootstrap');
        if (state.view !== 'diagnostics') return;
        const previous = state.ffmpegInstall;
        state.bootstrap = boot;
        state.ffmpegInstall = boot.ffmpegInstall || state.ffmpegInstall;
        const stillInstalling = ffmpegInstallActive(state.ffmpegInstall);
        if (stillInstalling) state.ffmpegTimer = setTimeout(pollDiagnostics, 800);
        renderDiagnostics();
        if (!stillInstalling) {
          if (ffmpegInstallActive(previous) && state.ffmpegInstall?.status === 'completed') {
            toast('FFmpeg 视频组件已安装完成', 'success');
          } else if (ffmpegInstallActive(previous) && state.ffmpegInstall?.status === 'failed') {
            toast(`FFmpeg 自动安装失败：${state.ffmpegInstall.error || '未知错误'}`, 'error');
          }
        }
      } catch (err) {
        if (state.view === 'diagnostics' && ffmpegInstallActive()) {
          state.ffmpegTimer = setTimeout(pollDiagnostics, 2000);
        }
      }
    };
    state.ffmpegTimer = setTimeout(pollDiagnostics, 400);
    return;
  }
  if (state.view !== 'episode' || !state.episode) return;
  const episodeId = state.episode.id;
  const poll = async () => {
    state.ffmpegTimer = null;
    if (state.view !== 'episode' || state.episode?.id !== episodeId) return;
    try {
      const data = await api(`/api/episodes/${encodeURIComponent(episodeId)}/video`);
      if (state.view !== 'episode' || state.episode?.id !== episodeId) return;
      const previous = state.ffmpegInstall;
      state.ffmpegInstall = data.ffmpegInstall || state.ffmpegInstall;
      if (data.mediaTools) {
        state.bootstrap.mediaTools = data.mediaTools;
        if (state.bootstrap.platform) {
          state.bootstrap.platform.hasFfmpeg = Boolean(data.mediaTools.ffmpeg?.available);
          state.bootstrap.platform.hasFfprobe = Boolean(data.mediaTools.ffprobe?.available);
        }
      }
      if (data.video) state.episode.video = data.video;
      if (data.task) state.videoTask = data.task;
      renderVideoPanel();
      if (ffmpegInstallActive(state.ffmpegInstall)) {
        state.ffmpegTimer = setTimeout(poll, 800);
        return;
      }
      if (ffmpegInstallActive(previous) && state.ffmpegInstall?.status === 'completed') {
        toast('FFmpeg 视频组件已安装完成', 'success');
      } else if (ffmpegInstallActive(previous) && state.ffmpegInstall?.status === 'failed') {
        toast(`FFmpeg 自动安装失败：${state.ffmpegInstall.error || '未知错误'}`, 'error');
      }
    } catch (err) {
      if (state.view === 'episode' && state.episode?.id === episodeId && ffmpegInstallActive()) {
        state.ffmpegTimer = setTimeout(poll, 2000);
      }
    }
  };
  state.ffmpegTimer = setTimeout(poll, 400);
}

async function startFfmpegInstall() {
  try {
    const data = await api('/api/tools/ffmpeg/install', { method: 'POST' });
    state.ffmpegInstall = data.install || state.ffmpegInstall;
    if (data.mediaTools) state.bootstrap.mediaTools = data.mediaTools;
    if (state.view === 'episode') renderVideoPanel();
    else if (state.view === 'diagnostics') renderDiagnostics();
    startFfmpegPolling();
    if (ffmpegInstallActive()) toast('已开始自动安装 FFmpeg');
    else if (data.install?.status === 'completed') toast('当前已安装 FFmpeg', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function refreshVideoTools() {
  if (!state.episode) return;
  try {
    const data = await api(`/api/episodes/${encodeURIComponent(state.episode.id)}/video?refresh=1`);
    state.videoTask = data.task || null;
    state.episode.video = data.video;
    if (data.ffmpegInstall) state.ffmpegInstall = data.ffmpegInstall;
    if (data.mediaTools) {
      state.bootstrap.mediaTools = data.mediaTools;
      if (state.bootstrap.platform) {
        state.bootstrap.platform.hasFfmpeg = Boolean(data.mediaTools.ffmpeg?.available);
        state.bootstrap.platform.hasFfprobe = Boolean(data.mediaTools.ffprobe?.available);
      }
    }
    renderVideoPanel();
    if (data.mediaTools?.ffmpeg?.available) toast('已检测到 FFmpeg', 'success');
    else toast('仍未检测到 FFmpeg，请确认安装后重新打开终端或启动程序', 'error');
    if (state.videoTask && ['queued', 'running'].includes(state.videoTask.status)) startVideoPolling();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function startVideoGeneration() {
  if (!state.episode) return;
  const resolution = currentVideoResolution();
  const button = $('#video-generate-button');
  if (button) button.disabled = true;
  try {
    const data = await api(`/api/episodes/${encodeURIComponent(state.episode.id)}/video-generate`, { method: 'POST', body: { resolution } });
    state.videoTask = data.task;
    state.episode.video = data.video;
    if (data.mediaTools) state.bootstrap.mediaTools = data.mediaTools;
    const startedResolution = data.profile?.resolution || resolution;
    state.videoResolution = startedResolution;
    renderVideoPanel();
    startVideoPolling();
    toast(`已开始生成 ${startedResolution} 视频版`);
  } catch (err) {
    if (err.mediaTools) state.bootstrap.mediaTools = err.mediaTools;
    if (err.task) {
      state.videoTask = err.task;
      startVideoPolling();
    }
    renderVideoPanel();
    toast(err.message, 'error');
  }
}

function startVideoPolling() {
  clearVideoPolling();
  if (!state.episode) return;
  const episodeId = state.episode.id;
  const poll = async () => {
    if (state.view !== 'episode' || state.episode?.id !== episodeId) return;
    try {
      const data = await api(`/api/episodes/${encodeURIComponent(episodeId)}/video`);
      if (state.view !== 'episode' || state.episode?.id !== episodeId) return;
      const previous = state.videoTask;
      state.videoTask = data.task || null;
      state.episode.video = data.video;
      if (data.mediaTools) state.bootstrap.mediaTools = data.mediaTools;
      if (data.ffmpegInstall) state.ffmpegInstall = data.ffmpegInstall;
      const active = state.videoTask && ['queued', 'running'].includes(state.videoTask.status);
      if (active) {
        if (previous?.id === state.videoTask.id) updateVideoProgressDom(state.videoTask);
        else renderVideoPanel();
        state.videoTimer = setTimeout(poll, 800);
        return;
      }
      clearVideoPolling();
      renderVideoPanel();
      if (previous && ['queued', 'running'].includes(previous.status)) {
        if (state.videoTask?.status === 'completed') toast(`${state.videoTask.resolution || currentVideoResolution()} 视频版已生成`, 'success');
        else if (state.videoTask?.status === 'failed') toast(`视频生成失败：${state.videoTask.error || '未知错误'}`, 'error');
      }
    } catch (err) {
      clearVideoPolling();
      toast(`读取视频生成进度失败：${err.message}`, 'error');
    }
  };
  state.videoTimer = setTimeout(poll, 350);
}

function collectEpisodeForm() {
  const mode = $('#publish-mode').value;
  let publishAt = null;
  if (mode === 'scheduled' && $('#publish-at').value) {
    const parsed = new Date($('#publish-at').value);
    if (Number.isFinite(parsed.getTime())) publishAt = parsed.toISOString();
  }
  return {
    title: $('#title-input').value.trim(),
    description: $('#description-input').value,
    platforms: $$('input[name="platform"]:checked').map((input) => input.value),
    publish_mode: mode,
    publish_at: publishAt,
    privacy: $('#privacy-select').value,
    ai_generated: $('#ai-generated').checked,
    tags: [...new Set($('#tags-input').value.split(/[,，]/).map((item) => item.trim()).filter(Boolean))],
  };
}

function mergeEpisodeFormDraft(episode, draft) {
  if (!draft) return episode;
  return {
    ...episode,
    description: draft.description,
    meta: {
      ...episode.meta,
      title: draft.title,
      platforms: draft.platforms,
      publish_mode: draft.publish_mode,
      publish_at: draft.publish_at,
      privacy: draft.privacy,
      ai_generated: draft.ai_generated,
      tags: draft.tags,
    },
  };
}

function preserveEpisodeFormDraft(episode) {
  return mergeEpisodeFormDraft(episode, $('#title-input') ? collectEpisodeForm() : null);
}

function applyEpisodeDraftUpdate(episode) {
  state.episode = preserveEpisodeFormDraft(episode);
  state.validation = null;
  return state.episode;
}

async function saveEpisodeForm(silent = false) {
  try {
    const data = await api(`/api/episodes/${encodeURIComponent(state.episode.id)}`, { method: 'PUT', body: collectEpisodeForm() });
    state.episode = data.episode;
    state.validation = null;
    renderValidationPanel();
    const bootItem = state.bootstrap.episodes.find((item) => item.id === state.episode.id);
    if (bootItem) {
      bootItem.title = state.episode.meta.title || '未命名节目';
      bootItem.platforms = state.episode.meta.platforms || [];
      bootItem.publish_mode = state.episode.meta.publish_mode;
      renderSidebar();
    }
    $('#breadcrumb').textContent = `第 ${state.episode.id} 期`;
    if (!silent) toast('基本信息已保存', 'success');
    return state.episode;
  } catch (err) { toast(err.message, 'error'); throw err; }
}

function renderValidationPanel(validation = state.validation) {
  const panel = $('#validation-panel');
  if (!panel) return;
  if (!validation) {
    panel.innerHTML = '<div class="muted">还没有检查结果。点击“检查”后再准备或发布。</div>';
    return;
  }
  const errors = validation.issues.filter((item) => item.level === 'error');
  const warnings = validation.issues.filter((item) => item.level === 'warning');
  const infos = validation.issues.filter((item) => item.level === 'info');
  panel.innerHTML = `<div class="status-row" style="margin-bottom:12px"><div><strong>${validation.ok ? '检查通过' : '还不能发布'}</strong><div class="muted small-text">${validation.counts.errors} 个错误 · ${validation.counts.warnings} 个警告</div></div><span class="pill ${validation.ok ? 'ok' : 'error'}">${validation.ok ? 'READY' : 'NOT READY'}</span></div>
    <div class="issue-list">${[...errors, ...warnings, ...infos].map(renderIssue).join('')}</div>`;
}

async function validateCurrentEpisode(options = {}) {
  try {
    await saveEpisodeForm(true);
    const data = await api(`/api/episodes/${encodeURIComponent(state.episode.id)}/validate`, { method: 'POST', body: {} });
    state.validation = data.validation;
    state.episode = { ...state.episode, ...data.episode };
    renderValidationPanel();
    if (!options.silent) toast(data.validation.ok ? (data.validation.counts.warnings ? '检查通过，有警告需要留意' : '检查通过') : '检查发现错误，请按提示修正', data.validation.ok ? 'success' : 'error');
    return data.validation;
  } catch (err) {
    toast(err.message, 'error');
    return { ok: false, issues: [{ level: 'error', code: 'REQUEST_FAILED', message: err.message }], counts: { errors: 1, warnings: 0 } };
  }
}

function getAudioDuration(file) {
  return new Promise((resolve) => {
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    let settled = false;
    const finish = (value) => { if (settled) return; settled = true; URL.revokeObjectURL(url); resolve(value); };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => finish(null);
    setTimeout(() => finish(null), 8000);
    audio.src = url;
  });
}

async function uploadAudio(file) {
  const progress = $('#audio-upload-progress');
  if (progress) { progress.style.display = ''; $('span', progress).style.width = '2%'; }
  toast('正在读取音频并上传…');
  try {
    const duration = await getAudioDuration(file);
    const query = new URLSearchParams({ name: file.name });
    if (Number.isFinite(duration) && duration > 0) query.set('duration', String(duration));
    const data = await uploadRaw(`/api/episodes/${encodeURIComponent(state.episode.id)}/audio?${query}`, file, {}, (ratio) => {
      if (progress) $('span', progress).style.width = `${Math.max(2, Math.round(ratio * 100))}%`;
    });
    applyEpisodeDraftUpdate(data.episode);
    renderEpisode();
    toast('音频已上传', 'success');
  } catch (err) {
    toast(err.message, 'error');
    if (progress) progress.style.display = 'none';
  }
}

function loadImageBlob(blob) {
  const objectUrl = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ image, objectUrl });
    image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('无法读取这张封面图片。')); };
    image.src = objectUrl;
  });
}

async function sha256Blob(blob) {
  if (!globalThis.crypto?.subtle) throw new Error('当前浏览器无法计算图片哈希，请使用最新版 Chrome 或 Edge。');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function generateSingleMaster(file) {
  let loaded;
  try {
    loaded = await loadImageBlob(file);
    const canvas = document.createElement('canvas');
    canvas.width = COVER_MASTER.width;
    canvas.height = COVER_MASTER.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    drawSingleCover(ctx, loaded.image, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('浏览器无法生成 16:9 主封面。');
    const sourceHash = await sha256Blob(file);
    return { blob, sourceHash };
  } finally {
    if (loaded?.objectUrl) URL.revokeObjectURL(loaded.objectUrl);
  }
}

async function uploadMasterAndDesign(blob, design, onProgress = null) {
  const query = new URLSearchParams({ name: 'cover-master.jpg' });
  const uploaded = await uploadRaw(`/api/episodes/${encodeURIComponent(state.episode.id)}/cover?${query}`, blob, {}, onProgress);
  applyEpisodeDraftUpdate(uploaded.episode);
  const saved = await api(`/api/episodes/${encodeURIComponent(state.episode.id)}/cover-design`, { method: 'PUT', body: design });
  applyEpisodeDraftUpdate(saved.episode);
  return state.episode;
}

async function uploadSingleCover(file) {
  const progress = $('#cover-upload-progress');
  if (progress) { progress.style.display = ''; $('span', progress).style.width = '2%'; }
  toast('正在生成 16:9 主封面…');
  try {
    const { blob, sourceHash } = await generateSingleMaster(file);
    const design = buildDesignMetadata(SINGLE_TEMPLATE_ID, [{
      slotId: 'slot-1', name: file.name, sourceHash, zoom: 1, offsetX: 0, offsetY: 0,
    }]);
    await uploadMasterAndDesign(blob, design, (ratio) => {
      if (progress) $('span', progress).style.width = `${Math.max(2, Math.round(ratio * 100))}%`;
    });
    if (progress) progress.style.display = 'none';
    toast('16:9 主封面已生成，请裁切方形封面', 'success');
    openCropModal(blob);
  } catch (err) {
    toast(err.message, 'error');
    if (progress) progress.style.display = 'none';
  }
}

async function openFourGridCover(files) {
  const progress = $('#cover-upload-progress');
  try {
    await openFourGridEditor({
      files,
      showModal,
      closeModal,
      setCleanup: (cleanup) => { state.modalCleanup = cleanup; },
      onConfirm: async ({ blob, design }) => {
        if (progress) { progress.style.display = ''; $('span', progress).style.width = '2%'; }
        toast('正在上传 1920×1080 主封面…');
        await uploadMasterAndDesign(blob, design, (ratio) => {
          if (progress) $('span', progress).style.width = `${Math.max(2, Math.round(ratio * 100))}%`;
        });
        if (progress) progress.style.display = 'none';
        toast('16:9 主封面已生成，请裁切方形封面', 'success');
        openCropModal(blob);
      },
    });
  } catch (err) {
    if (progress) progress.style.display = 'none';
    toast(err.message, 'error');
  }
}
async function recropCurrentCover() {
  try {
    const response = await fetch(`/api/episodes/${encodeURIComponent(state.episode.id)}/media?kind=cover&t=${Date.now()}`, { headers: { 'x-publisher-token': token } });
    if (!response.ok) throw new Error('无法读取当前主封面。');
    const blob = await response.blob();
    const file = new File([blob], state.episode.files?.cover?.name || 'cover-master.jpg', { type: blob.type || 'image/jpeg' });
    openCropModal(file);
  } catch (err) { toast(err.message, 'error'); }
}

function openCropModal(file) {
  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    showModal(`<div class="modal-header"><h2>从 16:9 主封面裁切方形封面</h2><button class="modal-close">×</button></div>
      <div class="crop-layout">
        <div class="crop-canvas-wrap"><canvas id="crop-canvas" width="760" height="500"></canvas></div>
        <div class="crop-controls">
          <div><strong>最终方图预览</strong><div class="hint">三个音频平台会使用这张 1080×1080 图片</div></div>
          <canvas id="crop-preview" class="crop-preview" width="300" height="300"></canvas>
          <div class="form-row"><label for="crop-zoom">裁切大小</label><input id="crop-zoom" type="range" min="0.35" max="1" step="0.01" value="1"></div>
          <div class="button-row"><button class="button small ghost" data-crop-position="left">偏左</button><button class="button small ghost" data-crop-position="center">居中</button><button class="button small ghost" data-crop-position="right">偏右</button></div>
          <div class="hint">在 16:9 主封面上拖动方框。主封面不会改变。</div>
        </div>
      </div>
      <div class="modal-actions"><button class="button" id="crop-cancel">取消</button><button class="button primary" id="crop-confirm">确认裁切并保存方图</button></div>`, { wide: true });
    state.crop = { img: image, objectUrl, cx: 0.5, cy: 0.5, zoom: 1, dragging: false, layout: null };
    bindCropEvents();
    drawCrop();
  };
  image.onerror = () => { URL.revokeObjectURL(objectUrl); toast('无法打开这张封面图片', 'error'); };
  image.src = objectUrl;
}

function cropGeometry() {
  const crop = state.crop;
  const canvas = $('#crop-canvas');
  if (!crop || !canvas) return null;
  const W = canvas.width, H = canvas.height;
  const scale = Math.min(W / crop.img.naturalWidth, H / crop.img.naturalHeight);
  const w = crop.img.naturalWidth * scale, h = crop.img.naturalHeight * scale;
  const ox = (W - w) / 2, oy = (H - h) / 2;
  const side = Math.min(w, h) * crop.zoom;
  const halfX = side / 2 / w, halfY = side / 2 / h;
  crop.cx = Math.max(halfX, Math.min(1 - halfX, crop.cx));
  crop.cy = Math.max(halfY, Math.min(1 - halfY, crop.cy));
  const cxPx = ox + crop.cx * w, cyPx = oy + crop.cy * h;
  return { W, H, scale, w, h, ox, oy, side, cxPx, cyPx };
}

function drawCrop() {
  const crop = state.crop;
  const canvas = $('#crop-canvas');
  const preview = $('#crop-preview');
  if (!crop || !canvas || !preview) return;
  const g = cropGeometry();
  crop.layout = g;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#101828'; ctx.fillRect(0, 0, g.W, g.H);
  ctx.drawImage(crop.img, g.ox, g.oy, g.w, g.h);
  const x = g.cxPx - g.side / 2, y = g.cyPx - g.side / 2;
  ctx.fillStyle = 'rgba(16,24,40,.60)';
  ctx.fillRect(g.ox, g.oy, g.w, Math.max(0, y - g.oy));
  ctx.fillRect(g.ox, y + g.side, g.w, Math.max(0, g.oy + g.h - (y + g.side)));
  ctx.fillRect(g.ox, y, Math.max(0, x - g.ox), g.side);
  ctx.fillRect(x + g.side, y, Math.max(0, g.ox + g.w - (x + g.side)), g.side);
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.strokeRect(x + 1.5, y + 1.5, g.side - 3, g.side - 3);
  ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 1; ctx.strokeRect(x + 3, y + 3, g.side - 6, g.side - 6);
  const source = cropSourceRect(g);
  const p = preview.getContext('2d');
  p.clearRect(0, 0, preview.width, preview.height);
  p.drawImage(crop.img, source.sx, source.sy, source.side, source.side, 0, 0, preview.width, preview.height);
  const zoom = $('#crop-zoom');
  if (zoom) zoom.value = String(crop.zoom);
}

function cropSourceRect(geometry) {
  const crop = state.crop;
  const side = geometry.side / geometry.scale;
  const sx = crop.cx * crop.img.naturalWidth - side / 2;
  const sy = crop.cy * crop.img.naturalHeight - side / 2;
  return { sx, sy, side };
}

function bindCropEvents() {
  const canvas = $('#crop-canvas');
  const crop = state.crop;
  const point = (event) => {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
  };
  canvas.addEventListener('pointerdown', (event) => {
    crop.dragging = true; canvas.setPointerCapture(event.pointerId);
    crop.drag = point(event);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!crop.dragging || !crop.layout) return;
    const current = point(event);
    crop.cx += (current.x - crop.drag.x) / crop.layout.w;
    crop.cy += (current.y - crop.drag.y) / crop.layout.h;
    crop.drag = current;
    drawCrop();
  });
  canvas.addEventListener('pointerup', () => { crop.dragging = false; });
  $('#crop-zoom').addEventListener('input', (event) => { crop.zoom = Number(event.target.value); drawCrop(); });
  $$('[data-crop-position]').forEach((button) => button.addEventListener('click', () => {
    crop.cx = button.dataset.cropPosition === 'left' ? 0.25 : button.dataset.cropPosition === 'right' ? 0.75 : 0.5;
    drawCrop();
  }));
  $('#crop-cancel').addEventListener('click', () => { closeModal(); renderEpisode(); });
  $('#crop-confirm').addEventListener('click', confirmCropUpload);
}

async function confirmCropUpload() {
  const crop = state.crop;
  const geometry = crop?.layout;
  if (!crop || !geometry) return;
  const button = $('#crop-confirm');
  button.disabled = true; button.textContent = '正在生成…';
  try {
    const source = cropSourceRect(geometry);
    const output = document.createElement('canvas');
    output.width = 1080; output.height = 1080;
    const ctx = output.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(crop.img, source.sx, source.sy, source.side, source.side, 0, 0, output.width, output.height);
    const blob = await new Promise((resolve) => output.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('浏览器无法生成方图。');
    const query = new URLSearchParams({
      cx: String(crop.cx), cy: String(crop.cy), side: String(crop.zoom),
      imageWidth: String(crop.img.naturalWidth), imageHeight: String(crop.img.naturalHeight),
    });
    const data = await uploadRaw(`/api/episodes/${encodeURIComponent(state.episode.id)}/cover-square?${query}`, blob, {});
    applyEpisodeDraftUpdate(data.episode);
    closeModal();
    renderEpisode();
    toast('方形封面已确认', 'success');
  } catch (err) {
    button.disabled = false; button.textContent = '确认裁切并保存方图';
    toast(err.message, 'error');
  }
}

async function beginBrowserAction(action) {
  const validation = await validateCurrentEpisode({ silent: true });
  if (!validation.ok) {
    toast('请先修正检查结果中的错误', 'error');
    return;
  }
  const platforms = $$('input[name="platform"]:checked').map((input) => input.value);
  if (!platforms.length) { toast('至少选择一个平台', 'error'); return; }
  if (action === 'prepare') {
    await startJob({ action, platforms, confirmation: '' });
    return;
  }
  const videoPlatforms = platforms.filter((id) => state.bootstrap?.platforms?.[id]?.kind === 'video');
  const submitNote = videoPlatforms.length
    ? '程序会按设置的发布方式正式提交或定时发布：音频平台和 Bilibili 操作网页表单，YouTube 使用官方 API。提交前会核对定时时间和必填项。'
    : '这会操作真实平台账号。程序会先检查重复标题，遇到未知页面立即停止。';
  showModal(`<div class="modal-header"><h2>确认发布</h2><button class="modal-close">×</button></div>
    <div class="issue warning"><span class="issue-level">注意</span><div>${escapeHtml(submitNote)}</div></div>
    <p><strong>${escapeHtml(state.episode.meta.title)}</strong></p>
    <p class="muted">将发布到：${platforms.map((id) => PLATFORM_NAMES[id]).join('、')}</p>
    <div class="form-row"><label for="publish-confirm-id">输入第 ${escapeHtml(state.episode.id)} 期编号以确认</label><input id="publish-confirm-id" type="text" autocomplete="off" placeholder="${escapeHtml(state.episode.id)}"></div>
    <div class="modal-actions"><button class="button" id="publish-cancel">取消</button><button class="button danger" id="publish-confirm-button" disabled>正式发布</button></div>`);
  $('#publish-cancel').addEventListener('click', closeModal);
  $('#publish-confirm-id').addEventListener('input', (event) => { $('#publish-confirm-button').disabled = event.target.value.trim() !== String(state.episode.id); });
  $('#publish-confirm-button').addEventListener('click', async () => {
    const confirmation = $('#publish-confirm-id').value.trim();
    closeModal();
    await startJob({ action: 'publish', platforms, confirmation });
  });
}

async function startJob(payload) {
  try {
    const data = await api('/api/jobs', { method: 'POST', body: { episodeId: state.episode.id, ...payload } });
    state.activeJob = data.job;
    updateJobPanel(data.job);
    startJobPolling(data.job.id);
    toast(payload.action === 'publish' ? '发布任务已开始' : '浏览器准备任务已开始');
  } catch (err) {
    if (err.validation) { state.validation = err.validation; renderValidationPanel(); }
    toast(err.message, 'error');
  }
}

function clearJobPolling() {
  if (state.jobTimer) clearTimeout(state.jobTimer);
  state.jobTimer = null;
}

function startJobPolling(jobId) {
  clearJobPolling();
  const poll = async () => {
    try {
      const data = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      const job = data.job;
      state.activeJob = job;
      updateJobPanel(job);
      if (['queued', 'running'].includes(job.status)) {
        state.jobTimer = setTimeout(poll, 900);
      } else {
        clearJobPolling();
        const message = job.status === 'completed' ? '浏览器任务完成' : job.status === 'partial' ? '部分平台完成，请查看失败原因' : '任务失败，请查看错误';
        toast(message, job.status === 'completed' ? 'success' : 'error');
        const refreshed = await api(`/api/episodes/${encodeURIComponent(state.episode.id)}`);
        applyEpisodeDraftUpdate(refreshed.episode);
        await loadEpisodeListQuietly();
        if (state.view === 'episode' && state.episode.id === job.episodeId) {
          renderEpisode();
          state.activeJob = job;
          updateJobPanel(job);
        }
      }
    } catch (err) {
      clearJobPolling();
      toast(`读取任务状态失败：${err.message}`, 'error');
    }
  };
  state.jobTimer = setTimeout(poll, 300);
}

async function loadEpisodeListQuietly() {
  try {
    const boot = await api('/api/bootstrap');
    state.bootstrap = boot;
    state.ffmpegInstall = boot.ffmpegInstall || state.ffmpegInstall;
    updateShell();
  } catch {}
}

function statusPill(status) {
  const cls = ['published', 'submitted', 'scheduled', 'completed'].includes(status) ? 'ok' : status === 'failed' ? 'error' : ['prepared', 'submitted_unverified', 'scheduled_unverified', 'under_review', 'partial'].includes(status) ? 'warn' : 'muted';
  return `<span class="pill ${cls}">${escapeHtml(STATUS_NAMES[status] || status || '未开始')}</span>`;
}

function updateJobPanel(job) {
  const panel = $('#job-panel');
  if (!panel) return;
  const episode = state.episode;
  const selected = episode.meta.platforms || [];
  const stateCards = selected.map((platform) => {
    const value = episode.state?.platforms?.[platform] || {};
    return `<div class="status-card"><div class="status-row"><strong>${PLATFORM_NAMES[platform] || platform}</strong>${statusPill(value.status || 'not_started')}</div><div class="muted small-text" style="margin-top:6px">${escapeHtml(value.message || '尚无浏览器操作记录')}</div></div>`;
  }).join('');
  if (!job) {
    panel.innerHTML = `<div class="issue-list">${stateCards || '<div class="muted">还没有配置平台。</div>'}</div>`;
    return;
  }
  const stepRows = (job.steps || []).map((step) => {
    const stepper = step.status === 'running' ? 'warn' : step.status === 'completed' ? 'ok' : 'error';
    return `<div class="job-step">
      <div class="job-step-header"><strong>${escapeHtml(PLATFORM_NAMES[step.platform] || step.platform)} · ${step.action === 'publish' ? '正式发布' : '准备 / 预检'}</strong><span class="pill ${stepper}">${step.status === 'running' ? '执行中' : step.status === 'completed' ? '完成' : '失败'}</span></div>
      ${step.error ? `<div class="error-text" style="margin-top:6px">${escapeHtml(step.code ? `[${step.code}] ` : '')}${escapeHtml(step.error)}</div>` : (step.message ? `<div class="muted small-text" style="margin-top:6px">${escapeHtml(step.message)}</div>` : '')}
      ${(step.warnings || []).map((warning) => `<div class="hint" style="color:#b54708;margin-top:5px">${escapeHtml(warning)}</div>`).join('')}
    </div>`;
  }).join('');
  panel.innerHTML = `
    <div class="status-row" style="margin-bottom:12px"><div><strong>任务 ${escapeHtml(job.id.slice(0, 8))}</strong><div class="muted small-text">${escapeHtml(job.action === 'publish' ? '正式发布' : '准备 / 预检')} · ${escapeHtml(formatDate(job.createdAt))}</div></div>${statusPill(job.status)}</div>
    <div class="steps">${stepRows || '<div class="muted">任务正在排队…</div>'}</div>
    ${job.status !== 'running' && job.status !== 'queued' ? `<div style="margin-top:14px"><div class="section-title"><h3>各平台当前状态</h3></div><div class="issue-list">${stateCards}</div></div>` : ''}
    ${['failed', 'partial'].includes(job.status) ? '<div class="button-row" style="margin-top:14px"><button class="button small" id="job-export-bundle">导出本期脱敏故障包</button></div>' : ''}`;
  $('#job-export-bundle')?.addEventListener('click', async () => {
    try {
      const data = await downloadSupportBundle({ episodeId: job.episodeId, includeScreenshots: false });
      toast(`已生成 ${data.filename}`, 'success');
    } catch (err) { toast(err.message, 'error'); }
  });
}

async function boot() {
  try {
    state.bootstrap = await api('/api/bootstrap');
    state.ffmpegInstall = state.bootstrap.ffmpegInstall || null;
    updateShell();
    renderHome();
  } catch (err) {
    $('#main-content').innerHTML = `<div class="card"><h1>无法启动网页</h1><p class="error-text">${escapeHtml(err.message)}</p></div>`;
  }
}

$('#new-episode-button').addEventListener('click', createEpisode);
$('#home-button').addEventListener('click', showHome);
$('#quick-help-button').addEventListener('click', showHelp);
$$('.nav-button').forEach((button) => button.addEventListener('click', () => openView(button.dataset.view)));
window.addEventListener('beforeunload', () => { clearJobPolling(); clearVideoPolling(); clearFfmpegPolling(); revokePreviewUrls(); });
boot();
