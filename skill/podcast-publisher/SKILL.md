---
name: podcast-publisher
description: Prepare, validate, generate a 720p video version, and safely publish one podcast episode to Xiaoyuzhou, Ximalaya, NetEase Cloud Music, Bilibili, or YouTube using the Podcast Publisher local workbench. Use when the user asks to create or validate an episode, launch the local web app, prepare platform forms, publish after explicit confirmation, or export a sanitized support bundle. Do not use for unrelated audio editing.
---

# Podcast Publisher

This skill wraps the repository's lightweight local web workbench and command line. Human-facing operation is a local website; agent-facing operation is the deterministic CLI. Never handle platform passwords or copy cookies.

## Locate the repository and data

1. Use `$PODCAST_PUBLISHER_ROOT` if it points to a directory containing `package.json` and `bin/podcast-publisher.mjs`.
2. Otherwise, if the current working directory is the cloned repository, use it.
3. Otherwise ask the user for the cloned `podcast-publisher` repository path.

The CLI uses the same local data directory as the web app:
- Windows: `%APPDATA%\PodcastPublisher`
- macOS: `~/Library/Application Support/PodcastPublisher`
- Linux: `~/.local/share/podcast-publisher`

If the user specifies another data directory, pass `--data-dir <dir>` to every command.

## Workflow

1. **Check the environment**
   - Run `node <root>/bin/podcast-publisher.mjs doctor --data-dir <dir>`.
   - Missing Chrome/Edge blocks browser steps. Missing `ffprobe` is acceptable because the built-in media parser handles MP3, M4A, and WAV.
   - Missing `ffmpeg` blocks the 720p video-generation step; audio-only work can continue, but Bilibili and YouTube require `video.mp4`.

2. **Create or inspect an episode**
   - Create a new numeric or text episode id with:
     `node <root>/bin/podcast-publisher.mjs new --id <id> --data-dir <dir>`
   - Episode data is stored in `episodes/<id>/episode.md`, with the description below the second `---`.
   - Do not overwrite an existing episode.

3. **Validate before any browser mutation**
   - Run `node <root>/bin/podcast-publisher.mjs validate --id <id> --data-dir <dir> --json`.
   - Exit code `0` means READY. Exit code `1` means validation errors and block browser actions.
   - Audio platforms (Xiaoyuzhou, Ximalaya, NetEase) require audio plus a confirmed 1080×1080 square crop derived from the 16:9 cover.
   - Video platforms (Bilibili, YouTube) require a fresh `video.mp4` plus a 1920×1080 master cover. They do not require a square crop.
   - For a mixed target list, both sets of requirements apply. Never choose a crop silently on the user's behalf.

4. **Generate the video version for video platforms**
   - Video generation uses the confirmed 1920×1080 `cover-master.jpg` plus the uploaded audio, and writes `video.mp4` and `video.json` in the episode directory.
   - The output profile is fixed: 1280×720, 30fps, H.264, AAC 128 kbps, MP4 faststart. Do not invent different parameters unless the user explicitly changes the project requirements.
   - Ask the user to use the local web app's “视频版” card when progress or visual verification matters. Re-generate after audio or master-cover changes; stale video blocks Bilibili/YouTube tasks.

5. **Default to prepare-only**
   - Unless the current user message explicitly authorizes publishing (for example “立即发布” or “确认发布到喜马拉雅”), run:
     `node <root>/bin/podcast-publisher.mjs prepare --id <id> --platforms <comma-separated> --data-dir <dir>`
   - Valid platform ids: `xiaoyuzhou`, `ximalaya`, `netease`, `bilibili`, `youtube`.
   - `prepare` opens the dedicated browser, fills forms, and stops before the final submit button.
   - For Bilibili and YouTube, the current experimental adapter uploads `video.mp4`, fills title/description, attempts to attach the 1920×1080 cover, and leaves final submission to the user.
   - The login is completed by the user in the dedicated browser window. If a platform reports `LOGIN_REQUIRED`, ask the user to log in and retry; never ask for or store their password.

6. **Publish only with explicit confirmation**
   - Only after the user explicitly authorizes final publishing, run:
     `node <root>/bin/podcast-publisher.mjs publish --id <id> --confirm <id> --platforms <comma-separated> --data-dir <dir>`
   - The confirmation value must equal the episode id.
   - Before creating anything, preserve the app's duplicate-title and platform-destination checks. Never guess a target show, album, or voicelist.
   - Current auto-submit supports the public, immediate-style audio-platform paths that have been verified. Bilibili and YouTube prepare the browser form and return `AUTO_SUBMIT_UNSUPPORTED` instead of blindly clicking final publish. Report that state accurately and leave the tab open for manual completion.

7. **Report and recover**
   - Report each platform's state and the exact error code if a step failed.
   - If the browser tab is still open, leave it open for human review.
   - Export a sanitized bundle with:
     `node <root>/bin/podcast-publisher.mjs bundle --id <id> --data-dir <dir>`
   - Never include `browser-profile`, cookies, tokens, passwords, audio, full cover files, or full description in a bug report.

## Launch the web UI for humans

Run:

```text
node <root>/server.mjs --data-dir <dir>
```

The app binds to `127.0.0.1` and opens a local page. Users can do the whole workflow without talking to an agent.

## Safety rules

- Never bypass CAPTCHA, QR login, or platform risk controls.
- Never call undocumented internal upload APIs.
- Never store credentials, cookies, or authorization headers in logs or state.
- Do not publish merely because `episode.md` says `immediate`; require an explicit user instruction or the CLI `publish --confirm <id>` form.
- Stop on unknown selectors rather than guessing final-submit buttons.
- Keep platform adapters isolated; changing one platform must not rewrite the core data format.
