#!/usr/bin/env node
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createPublisherApp } from './src/app.mjs';
import { defaultDataDir } from './src/paths.mjs';

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
}

const args = process.argv.slice(2);
const dataDir = path.resolve(argValue(args, '--data-dir') || defaultDataDir());
const noOpen = args.includes('--no-open');
const headlessBrowser = args.includes('--headless-browser');
const requestedPort = argValue(args, '--port');
const app = createPublisherApp({ dataDir, port: requestedPort ? Number(requestedPort) : 4173, headlessBrowser, autoInstallFfmpeg: true });

let address;
const attempts = requestedPort ? [Number(requestedPort)] : [4173, 4174, 4175, 4176, 4177];
let lastError;
for (const port of attempts) {
  try {
    address = await app.listen(port, '127.0.0.1');
    break;
  } catch (err) {
    lastError = err;
    if (requestedPort) break;
  }
}
if (!address) {
  console.error(`无法启动本地网页服务：${lastError?.message || '未知错误'}`);
  process.exit(1);
}

console.log('');
console.log('走神大师播客上传工具 已启动');
console.log(`网页：${address.url}`);
console.log(`数据目录：${dataDir}`);
console.log('关闭此窗口会停止网页服务；专用浏览器中的登录状态会保留。');
console.log('');

if (!noOpen) {
  const url = address.url;
  let command;
  let commandArgs;
  if (process.platform === 'win32') {
    command = 'cmd.exe';
    commandArgs = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    commandArgs = [url];
  } else {
    command = 'xdg-open';
    commandArgs = [url];
  }
  try {
    const child = spawn(command, commandArgs, { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch {}
}

process.on('SIGINT', async () => {
  await app.close().catch(() => {});
  process.exit(0);
});
