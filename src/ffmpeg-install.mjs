import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { resolveInside } from './paths.mjs';

const IS_WINDOWS = process.platform === 'win32';
const NPMMIRROR_FFMPEG_URL = 'https://registry.npmmirror.com/@ffmpeg-installer/win32-x64/-/win32-x64-4.1.0.tgz';
const NPMMIRROR_FFPROBE_URL = 'https://registry.npmmirror.com/@ffprobe-installer/win32-x64/-/win32-x64-5.1.0.tgz';
const GITHUB_FFMPEG_URL = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';
const GYAN_FFMPEG_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';

export function isFfmpegAutoInstallSupported() {
  return IS_WINDOWS;
}

export function ffmpegToolsDir(dataDir) {
  return resolveInside(dataDir, 'tools', 'ffmpeg');
}

export function ffmpegBinDir(dataDir) {
  return path.join(ffmpegToolsDir(dataDir), 'bin');
}

function binaryFileName(name) {
  return IS_WINDOWS ? `${name}.exe` : name;
}

export function managedFfmpegPath(dataDir, name = 'ffmpeg') {
  return path.join(ffmpegBinDir(dataDir), binaryFileName(name));
}

export function ffmpegInstallPlans() {
  const plans = [];
  const custom = String(process.env.PODCAST_PUBLISHER_FFMPEG_URL || '').trim();
  if (custom) {
    plans.push({ id: 'custom', label: '自定义源', artifacts: [{ url: custom, kind: 'bundle' }] });
  }
  if (IS_WINDOWS) {
    plans.push({
      id: 'npmmirror',
      label: 'npmmirror 镜像',
      artifacts: [
        { url: NPMMIRROR_FFMPEG_URL, kind: 'ffmpeg' },
        { url: NPMMIRROR_FFPROBE_URL, kind: 'ffprobe', optional: true },
      ],
    });
    plans.push({ id: 'github', label: 'GitHub', artifacts: [{ url: GITHUB_FFMPEG_URL, kind: 'bundle' }] });
    plans.push({ id: 'gyan', label: 'gyan.dev', artifacts: [{ url: GYAN_FFMPEG_URL, kind: 'bundle' }] });
  }
  return plans;
}

export function readManagedFfmpegInfo(dataDir) {
  try {
    const file = path.join(ffmpegToolsDir(dataDir), 'install.json');
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => { if (!settled) { settled = true; resolve(result); } };
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
    } catch (error) {
      done({ ok: false, error: error.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => done({ ok: false, error: error.message }));
    child.on('close', (code) => done({ ok: code === 0, code, stdout, stderr }));
  });
}

async function downloadFile(url, destination, onProgress) {
  const controller = new AbortController();
  let lastActivity = Date.now();
  const watchdog = setInterval(() => {
    if (Date.now() - lastActivity > 90_000) controller.abort(new Error('下载超时'));
  }, 5000);
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'PodcastPublisher-FFmpeg-Installer' },
    });
    if (!response.ok || !response.body) {
      throw new Error(`下载失败（HTTP ${response.status}）`);
    }
    const totalBytes = Number(response.headers.get('content-length')) || null;
    const reader = response.body.getReader();
    const handle = await fs.promises.open(destination, 'w');
    const hash = crypto.createHash('sha256');
    let receivedBytes = 0;
    let lastReported = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        lastActivity = Date.now();
        let offset = 0;
        while (offset < value.length) {
          const { bytesWritten } = await handle.write(value, offset, value.length - offset);
          offset += bytesWritten;
        }
        receivedBytes += value.length;
        hash.update(value);
        const now = Date.now();
        if (onProgress && now - lastReported >= 250) {
          lastReported = now;
          onProgress({
            phase: 'downloading',
            receivedBytes,
            totalBytes,
            percent: totalBytes ? Math.min(100, (receivedBytes / totalBytes) * 100) : null,
          });
        }
      }
    } finally {
      await handle.close().catch(() => {});
    }
    if (receivedBytes < 1024 * 1024) throw new Error('下载的文件不完整。');
    if (onProgress) onProgress({ phase: 'downloading', receivedBytes, totalBytes, percent: 100 });
    return { receivedBytes, totalBytes, sha256: hash.digest('hex') };
  } catch (error) {
    try { controller.abort(); } catch {}
    throw error;
  } finally {
    clearInterval(watchdog);
  }
}

function archiveExtension(url) {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith('.tar.gz') || pathname.endsWith('.tgz')) return '.tgz';
  } catch {}
  return '.zip';
}

async function extractArchive(archivePath, destination) {
  await fs.promises.mkdir(destination, { recursive: true });
  if (IS_WINDOWS) {
    const tar = await runProcess('tar', ['-xf', archivePath, '-C', destination]);
    if (tar.ok) return;
    if (archivePath.toLowerCase().endsWith('.zip')) {
      const script = 'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:PP_FFMPEG_ZIP, $env:PP_FFMPEG_DEST)';
      const ps = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, PP_FFMPEG_ZIP: archivePath, PP_FFMPEG_DEST: destination },
      });
      if (ps.ok) return;
      const detail = String(ps.stderr || ps.error || tar.stderr || tar.error || '').trim().slice(0, 300);
      throw new Error(`无法解压 FFmpeg 压缩包${detail ? `：${detail}` : '。'}`);
    }
    const detail = String(tar.stderr || tar.error || '').trim().slice(0, 300);
    throw new Error(`无法解压 FFmpeg 压缩包${detail ? `：${detail}` : '。'}`);
  }
  const unzip = await runProcess('unzip', ['-q', '-o', archivePath, '-d', destination]);
  if (unzip.ok) return;
  const tar = await runProcess('tar', ['-xf', archivePath, '-C', destination]);
  if (tar.ok) return;
  throw new Error('无法解压 FFmpeg 压缩包：未找到可用的解压工具。');
}

async function findFileByName(rootDir, expectedName) {
  const pending = [rootDir];
  const target = expectedName.toLowerCase();
  while (pending.length) {
    const dir = pending.shift();
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.name.toLowerCase() === target) return full;
    }
  }
  return null;
}

function verifyFfmpegBinary(filePath) {
  const run = spawnSync(filePath, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (run.error || run.status !== 0) {
    throw new Error('下载的 FFmpeg 无法运行。');
  }
  const text = `${run.stdout || ''}\n${run.stderr || ''}`;
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

async function downloadArtifact(artifact, targetPath, onProgress, overallPercent) {
  if (onProgress) {
    onProgress({ phase: 'downloading', sourceUrl: artifact.url, receivedBytes: 0, totalBytes: null, percent: overallPercent(0) });
  }
  return downloadFile(artifact.url, targetPath, (progress) => {
    if (!onProgress) return;
    onProgress({ ...progress, percent: overallPercent(progress.percent), sourceUrl: artifact.url });
  });
}

export async function installFfmpegPortable({ dataDir, onProgress = null, plans = ffmpegInstallPlans() }) {
  if (!Array.isArray(plans) || !plans.length) {
    const error = new Error('当前系统没有可用的 FFmpeg 自动安装源。');
    error.code = 'FFMPEG_INSTALL_NO_SOURCE';
    throw error;
  }
  const installDir = ffmpegToolsDir(dataDir);
  await fs.promises.mkdir(installDir, { recursive: true });
  const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const workDir = path.join(installDir, `.install-${stamp}`);
  await fs.promises.mkdir(workDir, { recursive: true });
  const attempts = [];
  try {
    for (const [planIndex, plan] of plans.entries()) {
      const artifacts = Array.isArray(plan.artifacts) ? plan.artifacts : [];
      if (!artifacts.length) continue;
      const planDir = path.join(workDir, `plan-${planIndex}`);
      await fs.promises.mkdir(planDir, { recursive: true });
      const archives = [];
      let totalBytes = 0;
      try {
        let ffmpegSource = null;
        let ffprobeSource = null;
        for (const [artifactIndex, artifact] of artifacts.entries()) {
          const extension = archiveExtension(artifact.url);
          const archivePath = path.join(planDir, `archive-${artifactIndex}${extension}`);
          const extractDir = path.join(planDir, `extract-${artifactIndex}`);
          const download = await downloadArtifact(
            artifact,
            archivePath,
            onProgress,
            (percent) => (percent == null ? null : ((artifactIndex + Math.min(100, Math.max(0, percent)) / 100) / artifacts.length) * 100),
          );
          archives.push({ url: artifact.url, bytes: download.receivedBytes, sha256: download.sha256 });
          totalBytes += download.receivedBytes;

          if (onProgress) {
            onProgress({ phase: 'extracting', sourceUrl: artifact.url, receivedBytes: totalBytes, totalBytes: null, percent: 100 });
          }
          await extractArchive(archivePath, extractDir);
          const foundFfmpeg = await findFileByName(extractDir, binaryFileName('ffmpeg'));
          const foundFfprobe = await findFileByName(extractDir, binaryFileName('ffprobe'));
          if (foundFfmpeg) ffmpegSource = ffmpegSource || foundFfmpeg;
          if (foundFfprobe) ffprobeSource = ffprobeSource || foundFfprobe;
          if (artifact.kind === 'ffprobe') {
            if (!foundFfprobe && !artifact.optional) throw new Error('压缩包里没有找到 ffprobe。');
          } else if (!foundFfmpeg) {
            throw new Error('压缩包里没有找到 ffmpeg。');
          }
        }
        if (!ffmpegSource) throw new Error('下载的文件里没有找到 ffmpeg。');

        if (onProgress) {
          onProgress({ phase: 'verifying', sourceUrl: plan.artifacts[0].url, receivedBytes: totalBytes, totalBytes: null, percent: 100 });
        }
        const version = verifyFfmpegBinary(ffmpegSource);

        const stagingBin = path.join(workDir, 'bin');
        await fs.promises.mkdir(stagingBin, { recursive: true });
        await fs.promises.copyFile(ffmpegSource, path.join(stagingBin, binaryFileName('ffmpeg')));
        if (ffprobeSource) await fs.promises.copyFile(ffprobeSource, path.join(stagingBin, binaryFileName('ffprobe')));

        const finalBin = path.join(installDir, 'bin');
        if (fs.existsSync(finalBin)) {
          const oldBin = path.join(installDir, `.old-${stamp}`);
          try {
            await fs.promises.rename(finalBin, oldBin);
            await fs.promises.rm(oldBin, { recursive: true, force: true }).catch(() => {});
          } catch {
            await fs.promises.rm(finalBin, { recursive: true, force: true });
          }
        }
        await fs.promises.rename(stagingBin, finalBin);

        const info = {
          version,
          source: plan.id || 'custom',
          sourceLabel: plan.label || plan.id || 'custom',
          sourceUrl: plan.artifacts[0].url,
          sourceUrls: plan.artifacts.map((artifact) => artifact.url),
          archiveSha256: archives[0]?.sha256 || null,
          archiveBytes: totalBytes,
          archives,
          ffprobe: Boolean(ffprobeSource),
          installedAt: new Date().toISOString(),
        };
        await fs.promises.writeFile(path.join(installDir, 'install.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
        return info;
      } catch (error) {
        attempts.push({ source: plan.id || 'custom', url: plan.artifacts[0]?.url || null, message: error?.message || String(error) });
        await fs.promises.rm(planDir, { recursive: true, force: true }).catch(() => {});
      }
    }
    const error = new Error(`自动安装 FFmpeg 失败：${attempts.map((item) => item.message).join('；') || '没有可用的下载源。'}`);
    error.code = 'FFMPEG_INSTALL_FAILED';
    error.details = { attempts };
    throw error;
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
