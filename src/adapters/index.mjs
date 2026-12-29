import { xiaoyuzhou } from './xiaoyuzhou.mjs';
import { ximalaya } from './ximalaya.mjs';
import { netease } from './netease.mjs';
import { bilibili } from './bilibili.mjs';
import { youtube } from './youtube.mjs';

export const ADAPTERS = { xiaoyuzhou, ximalaya, netease, bilibili, youtube };

export function getAdapter(platform) {
  const adapter = ADAPTERS[platform];
  if (!adapter) throw new Error(`Unknown platform: ${platform}`);
  return adapter;
}

export const PLATFORM_META = Object.fromEntries(Object.values(ADAPTERS).map((adapter) => [
  adapter.id,
  {
    name: adapter.name,
    kind: adapter.kind || 'audio',
    loginUrl: adapter.loginUrl || null,
    authType: adapter.authType || 'browser',
    experimental: Boolean(adapter.experimental),
  },
]));
