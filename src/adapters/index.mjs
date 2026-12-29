import { xiaoyuzhou } from './xiaoyuzhou.mjs';
import { ximalaya } from './ximalaya.mjs';
import { netease } from './netease.mjs';

export const ADAPTERS = { xiaoyuzhou, ximalaya, netease };

export function getAdapter(platform) {
  const adapter = ADAPTERS[platform];
  if (!adapter) throw new Error(`Unknown platform: ${platform}`);
  return adapter;
}

export const PLATFORM_META = {
  xiaoyuzhou: { name: '小宇宙', loginUrl: xiaoyuzhou.loginUrl, experimental: true },
  ximalaya: { name: '喜马拉雅', loginUrl: ximalaya.loginUrl, experimental: true },
  netease: { name: '网易云音乐', loginUrl: netease.loginUrl, experimental: true },
};
