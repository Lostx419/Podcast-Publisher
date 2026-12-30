#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { defaultDataDir, ensureDataDirs } from '../src/paths.mjs';
import { loadShow, createEpisode, listEpisodes } from '../src/store.mjs';
import { validateEpisode } from '../src/validation.mjs';
import { buildSupportBundle, cliVersion } from '../src/logs.mjs';
import { findBrowserExecutable, sleep } from '../src/browser.mjs';
import { JobManager } from '../src/jobs.mjs';
import { detectMediaTools } from '../src/video.mjs';

function parse(argv) {
  const out = { command: argv[0] || 'help', dataDir: defaultDataDir(), json: false, strict: false, includeScreenshots: false };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' || arg === '-d') out.dataDir = path.resolve(process.cwd(), argv[++i] || '');
    else if (arg === '--id' || arg === '-i') out.id = argv[++i];
    else if (arg === '--json') out.json = true;
    else if (arg === '--strict') out.strict = true;
    else if (arg === '--include-screenshots') out.includeScreenshots = true;
    else if (arg === '--platforms') out.platforms = String(argv[++i] || '').split(',').map((item) => item.trim()).filter(Boolean);
    else if (arg === '--confirm') out.confirm = argv[++i];
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

const args = parse(process.argv.slice(2));
const help = `Podcast Publisher ${cliVersion()}

Usage:
  node bin/podcast-publisher.mjs init [--data-dir <dir>]
  node bin/podcast-publisher.mjs doctor [--data-dir <dir>] [--json]
  node bin/podcast-publisher.mjs new --id <id> [--data-dir <dir>]
  node bin/podcast-publisher.mjs validate --id <id> [--data-dir <dir>] [--json] [--strict]
  node bin/podcast-publisher.mjs prepare --id <id> [--platforms xiaoyuzhou,ximalaya,netease,bilibili,youtube]
  node bin/podcast-publisher.mjs publish --id <id> --confirm <id> [--platforms ...]
  node bin/podcast-publisher.mjs bundle [--id <id>] [--include-screenshots] [--data-dir <dir>]

Start the local web UI:
  node server.mjs [--port 4173] [--data-dir <dir>] [--no-open]`;

if (args.help || args.command === 'help') {
  console.log(help);
  process.exit(0);
}

try {
  if (args.command === 'init') {
    ensureDataDirs(args.dataDir);
    const show = loadShow(args.dataDir);
    console.log(`已初始化：${args.dataDir}`);
    console.log(`节目配置：${show.name} (${show.id})`);
    process.exit(0);
  }

  if (args.command === 'doctor') {
    const show = loadShow(args.dataDir);
    const browser = findBrowserExecutable();
    const mediaTools = detectMediaTools({ dataDir: args.dataDir });
    const result = {
      version: cliVersion(),
      dataDir: args.dataDir,
      node: process.version,
      platform: process.platform,
      browser,
      ffmpeg: mediaTools.ffmpeg.available,
      ffprobe: mediaTools.ffprobe.available,
      mediaTools,
      show: { id: show.id, name: show.name },
      episodes: listEpisodes(args.dataDir).length,
    };
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Version: ${result.version}`);
      console.log(`Data:    ${result.dataDir}`);
      console.log(`Node:    ${result.node}`);
      console.log(`Browser: ${result.browser || 'NOT FOUND (install Chrome or Edge)'}`);
      console.log(`FFmpeg:  ${result.ffmpeg ? 'available (video generation ready)' : 'NOT FOUND (required for 720p/1080p video generation)'}`);
      console.log(`ffprobe: ${result.ffprobe ? 'available' : 'not installed (built-in probing will be used)'}`);
      console.log(`Show:    ${result.show.name} (${result.show.id})`);
      console.log(`Episodes:${result.episodes}`);
    }
    process.exit(browser ? 0 : 1);
  }

  if (args.command === 'new') {
    if (!args.id) throw new Error('new requires --id <id>');
    const episode = createEpisode(args.dataDir, args.id);
    console.log(`Created episode ${episode.id}: ${episode.file}`);
    process.exit(0);
  }

  if (args.command === 'validate') {
    if (!args.id) throw new Error('validate requires --id <id>');
    const result = validateEpisode(args.dataDir, args.id, { strict: args.strict });
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Episode ${result.episodeId}: ${result.ok ? 'READY' : 'NOT READY'}`);
      for (const issue of result.issues) console.log(`[${issue.level.toUpperCase()}] ${issue.code}: ${issue.message}`);
      console.log(`Errors: ${result.counts.errors}, Warnings: ${result.counts.warnings}`);
    }
    process.exit(result.ok ? 0 : 1);
  }

  if (args.command === 'prepare' || args.command === 'publish') {
    if (!args.id) throw new Error(`${args.command} requires --id <id>`);
    if (args.command === 'publish' && String(args.confirm || '') !== String(args.id)) throw new Error('publish requires --confirm <same episode id>');
    ensureDataDirs(args.dataDir);
    const manager = new JobManager({ dataDir: args.dataDir });
    const job = await manager.start({
      episodeId: String(args.id),
      action: args.command,
      platforms: args.platforms,
      confirmation: args.confirm || '',
    });
    let current = job;
    while (['queued', 'running'].includes(current.status)) {
      await sleep(800);
      current = manager.get(job.id) || current;
    }
    if (args.json) console.log(JSON.stringify(current, null, 2));
    else {
      console.log(`Job ${current.id}: ${current.status}`);
      for (const step of current.steps || []) {
        console.log(`[${step.status}] ${step.platform}: ${step.error || step.message || ''}`);
      }
    }
    process.exit(current.status === 'completed' ? 0 : 1);
  }
  if (args.command === 'bundle') {
    ensureDataDirs(args.dataDir);
    const result = buildSupportBundle(args.dataDir, {
      episodeId: args.id || null,
      includeScreenshots: args.includeScreenshots,
      mediaTools: detectMediaTools({ dataDir: args.dataDir }),
    });
    console.log(result.path);
    process.exit(0);
  }

  console.error(`Unknown command: ${args.command}\n\n${help}`);
  process.exit(2);
} catch (err) {
  console.error(err.message || String(err));
  if (args.json) console.error(JSON.stringify({ error: err.message || String(err), code: err.code || 'ERROR' }, null, 2));
  process.exit(2);
}
