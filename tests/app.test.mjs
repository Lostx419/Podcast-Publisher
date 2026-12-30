import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublisherApp } from '../src/app.mjs';
import { YOUTUBE_SCOPE } from '../src/youtube-api.mjs';

function wavBuffer(seconds = 2, sampleRate = 8000) {
  const dataSize = sampleRate * 2 * seconds;
  const b = Buffer.alloc(44 + dataSize);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + dataSize, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(dataSize, 40);
  return b;
}

function pngBuffer(width, height) {
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); ihdr.write('IHDR', 4, 'ascii'); ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; ihdr[17] = 2;
  const iend = Buffer.from([0,0,0,0,73,69,78,68,174,66,96,130]);
  return Buffer.concat([signature, ihdr, iend]);
}

test('local web API creates, validates, and exports an episode', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-app-'));
  const app = createPublisherApp({ port: 0, dataDir });
  const address = await app.listen(0, '127.0.0.1');
  const base = address.url;
  try {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    const html = await page.text();
    const token = html.match(/name="publisher-token" content="([^"]+)"/)?.[1];
    assert.ok(token);
    const headers = { 'x-publisher-token': token };

    let response = await fetch(base + '/api/bootstrap', { headers });
    assert.equal(response.status, 200);
    const bootstrap = await response.json();
    assert.equal(bootstrap.show.name, '我的播客');
    assert.equal(typeof bootstrap.platform.hasFfmpeg, 'boolean');
    assert.equal(typeof bootstrap.mediaTools.ffmpeg.available, 'boolean');
    assert.equal(typeof bootstrap.ffmpegInstall.status, 'string');
    assert.equal(typeof bootstrap.ffmpegInstall.supported, 'boolean');
    assert.equal(bootstrap.platforms.bilibili.kind, 'video');
    assert.equal(bootstrap.platforms.youtube.kind, 'video');
    assert.equal(bootstrap.platforms.youtube.authType, 'oauth');
    assert.equal(bootstrap.show.platforms.youtube.privacy_status, 'private');
    assert.equal(bootstrap.show.platforms.bilibili.collection_id, '');
    assert.equal(bootstrap.youtubeAuth.configured, false);
    assert.ok(bootstrap.show.defaults.platforms.includes('bilibili'));
    assert.ok(bootstrap.show.defaults.platforms.includes('youtube'));

    response = await fetch(base + '/api/episodes', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 201);
    const created = (await response.json()).episode;
    assert.equal(created.id, '1');

    response = await fetch(base + '/api/episodes/1', {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ title: '测试节目', description: '测试简介\n00:00 开场\n00:01 结束', tags: ['测试', '播客'], platforms: ['xiaoyuzhou', 'ximalaya', 'netease'], publish_mode: 'draft_then_confirm', privacy: 'public', ai_generated: false }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).episode.meta.tags, ['测试', '播客']);

    response = await fetch(base + '/api/episodes/1/audio?name=audio.wav&duration=2', { method: 'POST', headers, body: wavBuffer(2) });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).media.durationSec, 2);

    response = await fetch(base + '/api/episodes/1/cover?name=cover.png', { method: 'POST', headers, body: pngBuffer(1920, 1080) });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).cover.needsCrop, true);

    const mediaUrl = `${base}/api/episodes/1/media?kind=cover&token=${encodeURIComponent(token)}`;
    response = await fetch(mediaUrl);
    assert.equal(response.status, 200);
    const mediaBytes = Buffer.from(await response.arrayBuffer());
    assert.ok(mediaBytes.length > 10);

    response = await fetch(mediaUrl, { headers: { range: 'bytes=0-9' } });
    assert.equal(response.status, 206);
    assert.match(response.headers.get('content-range') || '', /^bytes 0-9\/\d+$/);
    assert.equal((await response.arrayBuffer()).byteLength, 10);

    response = await fetch(`${base}/api/episodes/1?token=${encodeURIComponent(token)}`);
    assert.equal(response.status, 403);

    response = await fetch(base + '/api/episodes/1/video', { headers });
    assert.equal(response.status, 200);
    const videoState = await response.json();
    assert.equal(videoState.video.exists, false);
    assert.equal(typeof videoState.ffmpegInstall.status, 'string');
    assert.equal(videoState.profile.width, 1280);
    assert.equal(videoState.profile.height, 720);
    assert.equal(videoState.defaultResolution, '720p');
    assert.equal(videoState.profiles['1080p'].width, 1920);
    assert.equal(videoState.profiles['1080p'].height, 1080);

    response = await fetch(base + '/api/episodes/1/video-generate', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ resolution: '4k' }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'VIDEO_RESOLUTION_INVALID');

    const coverDesign = {
      templateId: 'four-grid',
      canvas: { width: 1920, height: 1080 },
      slots: Array.from({ length: 4 }, (_, index) => ({
        name: `${index + 1}.jpg`, sourceHash: String(index + 1).repeat(64), zoom: 1 + index * 0.1, offsetX: 0.05, offsetY: -0.02,
      })),
    };
    response = await fetch(base + '/api/episodes/1/cover-design', {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(coverDesign),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const designResult = await response.json();
    assert.equal(designResult.coverDesign.templateId, 'four-grid');
    assert.equal(designResult.coverDesign.slots.length, 4);
    assert.equal(designResult.episode.media.cover_design.templateId, 'four-grid');

    response = await fetch(base + '/api/episodes/1/cover-square?cx=0.5&cy=0.5&side=1&imageWidth=1920&imageHeight=1080', { method: 'POST', headers, body: pngBuffer(1080, 1080) });
    assert.equal(response.status, 200, await response.clone().text());

    response = await fetch(base + '/api/episodes/1/validate', { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 200);
    const validation = (await response.json()).validation;
    assert.equal(validation.ok, true, JSON.stringify(validation.issues, null, 2));

    const secretMarker = 'youtube-client-secret-must-not-leak';
    const tokenMarker = 'youtube-access-token-must-not-leak';
    response = await fetch(base + '/api/show', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ platforms: { youtube: { client_secret: secretMarker } } }),
    });
    assert.equal(response.status, 200);
    fs.writeFileSync(path.join(dataDir, 'credentials', 'youtube-token.json'), JSON.stringify({ access_token: tokenMarker, refresh_token: 'refresh-marker' }));

    response = await fetch(base + '/api/support-bundle', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ episodeId: '1' }) });
    assert.equal(response.status, 200);
    const bundle = await response.json();
    assert.ok(bundle.filename.endsWith('.zip'));
    assert.ok(bundle.entries.includes('manifest.json'));
    assert.ok(bundle.entries.includes('events.json'));
    assert.ok(!bundle.entries.includes('show.json'));
    assert.ok(!bundle.entries.some((name) => name.includes('youtube-token')));

    const zip = await fetch(base + bundle.downloadPath, { headers });
    assert.equal(zip.status, 200);
    const bytes = Buffer.from(await zip.arrayBuffer());
    assert.equal(bytes.subarray(0, 2).toString('ascii'), 'PK');
    assert.ok(!bytes.includes(Buffer.from(token)));
    assert.ok(!bytes.includes(Buffer.from(secretMarker)));
    assert.ok(!bytes.includes(Buffer.from(tokenMarker)));

    response = await fetch(base + '/api/bootstrap?refresh=1', { headers });
    assert.equal(response.status, 200);
    assert.equal(typeof (await response.json()).ffmpegInstall.status, 'string');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('youtube OAuth start, callback, status, check, and disconnect work', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-app-youtube-'));
  const tokenRequests = [];
  const youtubeFetch = async (url, options = {}) => {
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    tokenRequests.push(options.body);
    return new Response(JSON.stringify({
      access_token: 'oauth-access-token', refresh_token: 'oauth-refresh-token',
      expires_in: 3600, scope: YOUTUBE_SCOPE, token_type: 'Bearer',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const app = createPublisherApp({ port: 0, dataDir, youtubeFetch });
  const address = await app.listen(0, '127.0.0.1');
  const base = address.url;
  try {
    const page = await fetch(base + '/');
    const html = await page.text();
    const localToken = html.match(/name="publisher-token" content="([^"]+)"/)?.[1];
    assert.ok(localToken);
    const headers = { 'x-publisher-token': localToken, 'content-type': 'application/json' };

    let response = await fetch(base + '/api/youtube/oauth/start', { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'YOUTUBE_CLIENT_ID_REQUIRED');

    response = await fetch(base + '/api/show', {
      method: 'POST', headers,
      body: JSON.stringify({ platforms: { youtube: { client_id: 'oauth-client-id', client_secret: 'oauth-client-secret', playlist_id: 'PL-test' } } }),
    });
    assert.equal(response.status, 200);
    const savedShow = await response.json();
    assert.equal(savedShow.show.platforms.youtube.playlist_id, 'PL-test');

    response = await fetch(base + '/api/youtube/oauth/start', { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 200, await response.clone().text());
    const oauth = await response.json();
    assert.equal(oauth.redirectUri, base + '/api/youtube/oauth/callback');
    const authUrl = new URL(oauth.url);
    assert.equal(authUrl.searchParams.get('redirect_uri'), oauth.redirectUri);
    assert.equal(authUrl.searchParams.get('scope'), YOUTUBE_SCOPE);
    assert.ok(authUrl.searchParams.get('code_challenge'));
    const state = authUrl.searchParams.get('state');
    assert.ok(state);

    response = await fetch(base + '/api/youtube/oauth/callback?state=' + encodeURIComponent(state) + '&code=authorization-code');
    assert.equal(response.status, 200);
    assert.match(await response.text(), /授权完成/);
    assert.equal(tokenRequests.length, 1);
    assert.equal(tokenRequests[0].get('client_id'), 'oauth-client-id');
    assert.equal(tokenRequests[0].get('client_secret'), 'oauth-client-secret');
    assert.equal(tokenRequests[0].get('code'), 'authorization-code');
    assert.equal(tokenRequests[0].get('redirect_uri'), oauth.redirectUri);
    assert.ok(tokenRequests[0].get('code_verifier'));

    response = await fetch(base + '/api/youtube/oauth/callback?state=' + encodeURIComponent(state) + '&code=replay');
    assert.equal(response.status, 400);

    response = await fetch(base + '/api/youtube/oauth/status', { headers: { 'x-publisher-token': localToken } });
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.auth.authorized, true);
    assert.equal(status.auth.has_playlist_scope, true);
    assert.ok(!JSON.stringify(status).includes('oauth-access-token'));

    response = await fetch(base + '/api/browser/check', { method: 'POST', headers, body: JSON.stringify({ platform: 'youtube' }) });
    assert.equal(response.status, 200);
    const check = await response.json();
    assert.equal(check.results.youtube.loggedIn, true);

    response = await fetch(base + '/api/youtube/oauth/disconnect', { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 200);
    const disconnected = await response.json();
    assert.equal(disconnected.auth.authorized, false);
    assert.ok(!fs.existsSync(path.join(dataDir, 'credentials', 'youtube-token.json')));
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('settings payload accepts the form element used by save and OAuth buttons', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function collectSettingsPayload(form) {');
  const end = source.indexOf('\nasync function saveSettingsForm', start);
  assert.ok(start >= 0 && end > start, 'collectSettingsPayload not found');
  const snippet = source.slice(start, end);
  class FakeFormData {
    constructor(form) { this.values = form instanceof FakeFormData ? form.values : form.values; }
    get(name) { return this.values.get(name); }
    has(name) { return this.values.has(name); }
  }
  const values = new Map([
    ['show_name', '测试播客'], ['default_publish_mode', 'draft_then_confirm'], ['default_privacy', 'public'],
    ['yt_enabled', 'on'], ['yt_client_id', 'client-id'], ['yt_client_secret', 'client-secret'],
    ['yt_privacy_status', 'private'],
  ]);
  const formElement = {
    values,
    querySelector(selector) { return selector.includes('show_id') ? { disabled: false } : null; },
  };
  const state = { bootstrap: { show: { platforms: { youtube: { category_id: '22' } } } } };
  const collect = new Function('state', 'FormData', `${snippet}; return collectSettingsPayload;`)(state, FakeFormData);
  const payload = collect(formElement);
  assert.equal(payload.name, '测试播客');
  assert.equal(payload.platforms.youtube.client_id, 'client-id');
  assert.equal(payload.platforms.youtube.client_secret, 'client-secret');
  assert.equal(payload.platforms.youtube.enabled, true);
});

test('unsaved episode form drafts survive media refreshes and cover recrop cancellation', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function mergeEpisodeFormDraft(');
  const end = source.indexOf('\nasync function saveEpisodeForm', start);
  assert.ok(start >= 0 && end > start, 'episode draft helpers not found');
  const snippet = source.slice(start, end);
  const draft = {
    title: '尚未保存的新标题',
    description: '尚未保存的新简介\n00:00 开场',
    platforms: ['bilibili', 'youtube'],
    publish_mode: 'scheduled',
    publish_at: '2026-12-23T04:00:00.000Z',
    privacy: 'private',
    ai_generated: true,
    tags: ['测试', '播客'],
  };
  let hasEpisodeForm = true;
  const $ = (selector) => (selector === '#title-input' && hasEpisodeForm ? {} : null);
  const preserveEpisodeFormDraft = new Function('$', 'collectEpisodeForm', `${snippet}; return preserveEpisodeFormDraft;`)($, () => draft);
  const refreshed = {
    id: '7',
    description: '服务器中的旧简介',
    meta: {
      title: '服务器中的旧标题',
      platforms: ['xiaoyuzhou'],
      publish_mode: 'draft_then_confirm',
      publish_at: null,
      privacy: 'public',
      ai_generated: false,
      tags: ['旧标签'],
      cover_square: { cx: 0.5, cy: 0.5, side: 1 },
    },
    media: { cover: { width: 1920, height: 1080 }, cover_design: { templateId: 'four-grid' } },
    files: { cover: { exists: true } },
  };

  const merged = preserveEpisodeFormDraft(refreshed);
  assert.equal(merged.meta.title, draft.title);
  assert.equal(merged.description, draft.description);
  assert.deepEqual(merged.meta.platforms, draft.platforms);
  assert.equal(merged.meta.publish_mode, draft.publish_mode);
  assert.equal(merged.meta.publish_at, draft.publish_at);
  assert.equal(merged.meta.privacy, draft.privacy);
  assert.equal(merged.meta.ai_generated, draft.ai_generated);
  assert.deepEqual(merged.meta.tags, draft.tags);
  assert.deepEqual(merged.media, refreshed.media);
  assert.deepEqual(merged.files, refreshed.files);
  assert.deepEqual(merged.meta.cover_square, refreshed.meta.cover_square);
  assert.deepEqual(refreshed.meta.tags, ['旧标签']);
  hasEpisodeForm = false;
  assert.equal(preserveEpisodeFormDraft(refreshed), refreshed);
  assert.match(source, /if \(state\.renderedEpisodeId === state\.episode\.id\) state\.episode = preserveEpisodeFormDraft\(state\.episode\);/);
});

test('media replacements use unique files instead of overwriting existing uploads', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-app-versioned-'));
  const app = createPublisherApp({ port: 0, dataDir });
  const address = await app.listen(0, '127.0.0.1');
  const base = address.url;
  try {
    const page = await fetch(base + '/');
    const html = await page.text();
    const token = html.match(/name="publisher-token" content="([^"]+)"/)?.[1];
    assert.ok(token);
    const headers = { 'x-publisher-token': token };
    let response = await fetch(base + '/api/episodes', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 201);

    response = await fetch(base + '/api/episodes/1/audio?name=episode.wav&duration=2', { method: 'POST', headers, body: wavBuffer(2) });
    assert.equal(response.status, 200, await response.clone().text());
    const firstAudio = (await response.json()).episode;
    response = await fetch(base + '/api/episodes/1/audio?name=episode.wav&duration=2', { method: 'POST', headers, body: wavBuffer(2) });
    assert.equal(response.status, 200, await response.clone().text());
    const secondAudio = (await response.json()).episode;
    assert.notEqual(secondAudio.meta.audio, firstAudio.meta.audio);
    assert.match(secondAudio.meta.audio, /^audio-\d+-[a-f0-9]+\.wav$/);
    assert.equal(fs.existsSync(firstAudio.files.audio.path), false);

    response = await fetch(base + '/api/episodes/1/cover?name=cover.png', { method: 'POST', headers, body: pngBuffer(1920, 1080) });
    assert.equal(response.status, 200, await response.clone().text());
    const firstCover = (await response.json()).episode;
    response = await fetch(base + '/api/episodes/1/cover?name=cover.png', { method: 'POST', headers, body: pngBuffer(1920, 1080) });
    assert.equal(response.status, 200, await response.clone().text());
    const secondCover = (await response.json()).episode;
    assert.notEqual(secondCover.meta.cover, firstCover.meta.cover);
    assert.match(secondCover.meta.cover, /^cover-master-\d+-[a-f0-9]+\.png$/);
    assert.equal(fs.existsSync(firstCover.files.cover.path), false);

    const cropUrl = base + '/api/episodes/1/cover-square?cx=0.5&cy=0.5&side=1&imageWidth=1920&imageHeight=1080';
    response = await fetch(cropUrl, { method: 'POST', headers, body: pngBuffer(1080, 1080) });
    assert.equal(response.status, 200, await response.clone().text());
    const firstSquare = (await response.json()).episode;
    response = await fetch(cropUrl, { method: 'POST', headers, body: pngBuffer(1080, 1080) });
    assert.equal(response.status, 200, await response.clone().text());
    const secondSquare = (await response.json()).episode;
    assert.notEqual(secondSquare.meta.cover_square, firstSquare.meta.cover_square);
    assert.match(secondSquare.meta.cover_square, /^cover-square-\d+-[a-f0-9]+\.jpg$/);
    assert.equal(fs.existsSync(firstSquare.files.square.path), false);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
