import { AdapterError } from './common.mjs';
import { getYoutubeAuthStatus, publishYoutubeVideo, youtubeConfig } from '../youtube-api.mjs';

export const youtube = {
  id: 'youtube',
  kind: 'video',
  name: 'YouTube',
  loginUrl: null,
  authType: 'oauth',
  experimental: false,

  async checkLogin({ dataDir, show }) {
    const status = await getYoutubeAuthStatus({ dataDir, show, refresh: true });
    return {
      loggedIn: Boolean(status.authorized),
      url: null,
      message: status.message || (status.authorized ? '已授权' : '需要授权'),
    };
  },

  async prepare(ctx) {
    const status = await getYoutubeAuthStatus({ dataDir: ctx.dataDir, show: ctx.show, refresh: true });
    if (!status.authorized) {
      throw new AdapterError(status.code || 'YOUTUBE_AUTH_REQUIRED', status.message || 'YouTube 尚未授权。');
    }
    const cfg = youtubeConfig(ctx.show);
    const warnings = [];
    if (cfg.playlistId && !status.has_playlist_scope) {
      warnings.push('当前授权缺少播放列表权限；正式发布会先上传视频，但不会自动加入播放列表。请重新授权。');
    }
    ctx.log('info', 'YouTube：API 配置与授权检查通过');
    return {
      status: 'prepared',
      warnings,
      message: 'YouTube API 已就绪；正式发布会由 API 上传视频、设置缩略图，并按配置加入播放列表。',
    };
  },

  async publish(ctx) {
    const result = await publishYoutubeVideo({
      dataDir: ctx.dataDir,
      show: ctx.show,
      episode: ctx.episode,
      files: ctx.files,
      log: (level, message, data) => ctx.log(level, message, data),
    });
    return result;
  },
};
