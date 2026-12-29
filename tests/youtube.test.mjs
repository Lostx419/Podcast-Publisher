import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDataDirs } from '../src/paths.mjs';
import {
  YOUTUBE_SCOPE, buildYoutubeVideoMetadata, createPkcePair, createYoutubeAuthorizationUrl, getYoutubeAuthStatus,
  publishYoutubeVideo, readYoutubeToken, refreshYoutubeToken, writeYoutubeToken,
} from '../src/youtube-api.mjs';

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function youtubeShow(overrides = {}) {
  return {
    platforms: {
      youtube: {
        enabled: true,
        client_id: 'client-id-test',
        client_secret: 'client-secret-test',
        playlist_id: '',
        playlist_name: '',
        privacy_status: 'private',
        made_for_kids: false,
        category_id: '22',
        ...overrides,
      },
    },
  };
}

function readyToken(overrides = {}) {
  return {
    version: 1,
    access_token: 'access-token-test',
    refresh_token: 'refresh-token-test',
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    scope: YOUTUBE_SCOPE,
    token_type: 'Bearer',
    ...overrides,
  };
}

function createMediaFixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-youtube-'));
  ensureDataDirs(dataDir);
  const episodeDir = path.join(dataDir, 'episodes', '201');
  fs.mkdirSync(episodeDir, { recursive: true });
  const video = path.join(episodeDir, 'video.mp4');
  const cover = path.join(episodeDir, 'cover.jpg');
  fs.writeFileSync(video, Buffer.alloc(64, 1));
  fs.writeFileSync(cover, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return { dataDir, video, cover };
}

test('youtube authorization URL includes PKCE, offline access, and required scopes', () => {
  const pkce = createPkcePair();
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.match(pkce.challenge, /^[A-Za-z0-9_-]+$/);
  const url = new URL(createYoutubeAuthorizationUrl({
    show: youtubeShow(), redirectUri: 'http://127.0.0.1:4173/api/youtube/oauth/callback', state: 'state-123', codeChallenge: pkce.challenge,
  }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'client-id-test');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('state'), 'state-123');
  assert.equal(url.searchParams.get('code_challenge'), pkce.challenge);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), YOUTUBE_SCOPE);
  assert.throws(
    () => createYoutubeAuthorizationUrl({ show: youtubeShow({ client_id: '' }), redirectUri: 'http://127.0.0.1', state: 's', codeChallenge: pkce.challenge }),
    (err) => err.code === 'YOUTUBE_CLIENT_ID_REQUIRED',
  );
});

test('youtube auth status reports local token and refreshes expired access tokens', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-youtube-auth-'));
  try {
    ensureDataDirs(dataDir);
    writeYoutubeToken(dataDir, readyToken());
    let auth = await getYoutubeAuthStatus({ dataDir, show: youtubeShow(), refresh: false });
    assert.equal(auth.configured, true);
    assert.equal(auth.authorized, true);
    assert.equal(auth.has_playlist_scope, true);

    writeYoutubeToken(dataDir, readyToken({ expires_at: new Date(Date.now() - 1000).toISOString(), access_token: 'expired-access-token' }));
    let refreshBody = null;
    const mockFetch = async (url, options) => {
      assert.equal(String(url), 'https://oauth2.googleapis.com/token');
      refreshBody = options.body;
      return jsonResponse({ access_token: 'refreshed-access-token', expires_in: 3600, scope: YOUTUBE_SCOPE, token_type: 'Bearer' });
    };
    auth = await getYoutubeAuthStatus({ dataDir, show: youtubeShow(), refresh: true, fetchImpl: mockFetch });
    assert.equal(auth.authorized, true);
    assert.equal(auth.refreshed, true);
    assert.equal(refreshBody.get('grant_type'), 'refresh_token');
    assert.equal(refreshBody.get('refresh_token'), 'refresh-token-test');
    assert.equal(refreshBody.get('client_secret'), 'client-secret-test');
    assert.equal(readYoutubeToken(dataDir).access_token, 'refreshed-access-token');
    assert.equal(readYoutubeToken(dataDir).refresh_token, 'refresh-token-test');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('youtube API uploads metadata, video, thumbnail, and playlist item', async () => {
  const fixture = createMediaFixture();
  try {
    writeYoutubeToken(fixture.dataDir, readyToken());
    const show = youtubeShow({ playlist_id: 'PL123', playlist_name: '走神大师', privacy_status: 'unlisted' });
    const episode = {
      meta: {
        title: '测试视频标题', tags: ['游戏', 'GTA6', '游戏'], publish_mode: 'scheduled',
        publish_at: '2030-01-02T03:04:05.000Z',
      },
      description: '测试视频简介',
    };
    const calls = [];
    const mockFetch = async (url, options = {}) => {
      calls.push({ url: String(url), options });
      if (calls.length === 1) {
        assert.match(String(url), /\/upload\/youtube\/v3\/videos\?uploadType=resumable&part=snippet,status$/);
        assert.equal(options.headers.Authorization, 'Bearer access-token-test');
        const metadata = JSON.parse(options.body);
        assert.equal(metadata.snippet.title, '测试视频标题');
        assert.equal(metadata.snippet.description, '测试视频简介');
        assert.equal(metadata.snippet.categoryId, '22');
        assert.deepEqual(metadata.snippet.tags, ['游戏', 'GTA6']);
        assert.equal(metadata.status.privacyStatus, 'private');
        assert.equal(metadata.status.publishAt, '2030-01-02T03:04:05.000Z');
        assert.equal(metadata.status.selfDeclaredMadeForKids, false);
        return new Response(null, { status: 200, headers: { location: 'https://upload.example/session-1' } });
      }
      if (calls.length === 2) {
        assert.equal(String(url), 'https://upload.example/session-1');
        assert.equal(options.method, 'PUT');
        assert.equal(options.headers['Content-Length'], '64');
        for await (const _chunk of options.body) {}
        return jsonResponse({ id: 'video-123' });
      }
      if (calls.length === 3) {
        assert.match(String(url), /\/upload\/youtube\/v3\/thumbnails\/set\?videoId=video-123&uploadType=media$/);
        assert.equal(options.headers['Content-Type'], 'image/jpeg');
        for await (const _chunk of options.body) {}
        return jsonResponse({});
      }
      if (calls.length === 4) {
        assert.equal(String(url), 'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet');
        const body = JSON.parse(options.body);
        assert.equal(body.snippet.playlistId, 'PL123');
        assert.deepEqual(body.snippet.resourceId, { kind: 'youtube#video', videoId: 'video-123' });
        return jsonResponse({});
      }
      throw new Error(`Unexpected fetch call ${calls.length}`);
    };
    const result = await publishYoutubeVideo({
      dataDir: fixture.dataDir, show, episode,
      files: { video: fixture.video, cover: fixture.cover }, fetchImpl: mockFetch,
    });
    assert.equal(result.status, 'published');
    assert.equal(result.videoId, 'video-123');
    assert.equal(result.url, 'https://youtu.be/video-123');
    assert.deepEqual(result.warnings, []);
    assert.match(result.message, /缩略图已设置/);
    assert.match(result.message, /走神大师/);
    assert.equal(calls.length, 4);
  } finally { fs.rmSync(fixture.dataDir, { recursive: true, force: true }); }
});

test('youtube upload returns success with warnings when thumbnail upload fails', async () => {
  const fixture = createMediaFixture();
  try {
    writeYoutubeToken(fixture.dataDir, readyToken());
    let step = 0;
    const mockFetch = async (_url, options = {}) => {
      if (options.body && typeof options.body[Symbol.asyncIterator] === 'function') {
        for await (const _chunk of options.body) {}
      }
      step++;
      if (step === 1) return new Response(null, { status: 200, headers: { location: 'https://upload.example/session-2' } });
      if (step === 2) return jsonResponse({ id: 'video-partial' });
      if (step === 3) return jsonResponse({ error: { message: 'thumbnail rejected' } }, 403);
      throw new Error('Unexpected call');
    };
    const result = await publishYoutubeVideo({
      dataDir: fixture.dataDir,
      show: youtubeShow(),
      episode: { meta: { title: '无缩略图测试', tags: [], publish_mode: 'immediate' }, description: '简介' },
      files: { video: fixture.video, cover: fixture.cover },
      fetchImpl: mockFetch,
    });
    assert.equal(result.status, 'published');
    assert.equal(result.videoId, 'video-partial');
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /缩略图设置失败/);
  } finally { fs.rmSync(fixture.dataDir, { recursive: true, force: true }); }
});

test('youtube upload requires an existing OAuth token', async () => {
  const fixture = createMediaFixture();
  try {
    const status = await getYoutubeAuthStatus({ dataDir: fixture.dataDir, show: youtubeShow(), refresh: false });
    assert.equal(status.configured, true);
    assert.equal(status.authorized, false);
    await assert.rejects(
      () => publishYoutubeVideo({
        dataDir: fixture.dataDir,
        show: youtubeShow(),
        episode: { meta: { title: '未授权', tags: [] }, description: '简介' },
        files: { video: fixture.video, cover: fixture.cover },
      }),
      (err) => err.code === 'YOUTUBE_AUTH_REQUIRED',
    );
  } finally { fs.rmSync(fixture.dataDir, { recursive: true, force: true }); }
});


test('youtube scheduled metadata forces private, normalizes timezone, and fails closed', () => {
  const show = youtubeShow({ privacy_status: 'public' });
  const scheduled = buildYoutubeVideoMetadata({
    show,
    episode: {
      meta: { title: '定时测试', tags: [], publish_mode: 'scheduled', publish_at: '2030-01-02T00:00:00+08:00' },
      description: '简介',
    },
  });
  assert.equal(scheduled.status.privacyStatus, 'private');
  assert.equal(scheduled.status.publishAt, '2030-01-01T16:00:00.000Z');

  const immediate = buildYoutubeVideoMetadata({
    show,
    episode: {
      meta: { title: '立即发布测试', tags: [], publish_mode: 'immediate', publish_at: '2030-01-02T00:00:00+08:00' },
      description: '简介',
    },
  });
  assert.equal(immediate.status.privacyStatus, 'public');
  assert.equal(Object.hasOwn(immediate.status, 'publishAt'), false);

  assert.throws(
    () => buildYoutubeVideoMetadata({
      show,
      episode: { meta: { title: '缺时间', tags: [], publish_mode: 'scheduled' }, description: '简介' },
    }),
    (err) => err.code === 'YOUTUBE_PUBLISH_AT_INVALID',
  );
  assert.throws(
    () => buildYoutubeVideoMetadata({
      show,
      episode: { meta: { title: '过去时间', tags: [], publish_mode: 'scheduled', publish_at: '2020-01-01T00:00:00.000Z' }, description: '简介' },
    }),
    (err) => err.code === 'YOUTUBE_PUBLISH_AT_PAST',
  );
});
