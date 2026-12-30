---
name: podcast-publisher
description: Prepare, validate, generate a 720p (default) or 1080p video version, and safely publish one podcast episode to Xiaoyuzhou, Ximalaya, NetEase Cloud Music, Bilibili, or YouTube using the Podcast Publisher local workbench. YouTube publishing uses OAuth and the official Data API; Bilibili uses conservative browser form preparation. Use when the user asks to create or validate an episode, launch the local web app, prepare platform forms, publish after explicit confirmation, or export a sanitized support bundle. Do not use for unrelated audio editing.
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
   - Missing `ffmpeg` blocks the video-generation step (720p default, 1080p optional); audio-only work can continue, but Bilibili and YouTube require `video.mp4`.
   - On Windows, starting the web workbench (`server.mjs`) auto-installs a portable FFmpeg into `<data-dir>/tools/ffmpeg` when none is found, about 50MB+ (up to roughly 200MB when falling back to official archives), with no admin rights and no system PATH changes. `doctor` checks this managed copy first. An agent can also trigger it with `POST /api/tools/ffmpeg/install` on the running local server and poll `GET /api/bootstrap` for `ffmpegInstall.status` (`downloading` / `extracting` / `verifying` / `completed` / `failed`).
   - If auto-install fails (offline or restricted network) or the OS is not Windows, ask the user to install FFmpeg manually (`winget install Gyan.FFmpeg` on Windows, `brew install ffmpeg` on macOS, system package manager on Linux), then re-run `doctor` or click “重新检测 FFmpeg”. Set `PODCAST_PUBLISHER_FFMPEG_URL` to use a custom archive mirror (zip or tgz), or `PODCAST_PUBLISHER_NO_AUTO_INSTALL=1` to disable startup auto-install.

2. **Create or inspect an episode**
   - Create a new numeric or text episode id with:
     `node <root>/bin/podcast-publisher.mjs new --id <id> --data-dir <dir>`
   - Episode data is stored in `episodes/<id>/episode.md`, with the description below the second `---`.
   - Episode `tags` are used as Bilibili topics and YouTube snippet tags. Keep them as an array of exact strings.
   - Do not overwrite an existing episode.

3. **Validate before any browser mutation**
   - Run `node <root>/bin/podcast-publisher.mjs validate --id <id> --data-dir <dir> --json`.
   - Exit code `0` means READY. Exit code `1` means validation errors and block browser actions.
   - Audio platforms (Xiaoyuzhou, Ximalaya, NetEase) require audio plus a confirmed 1080×1080 square crop derived from the 16:9 cover.
   - Video platforms (Bilibili, YouTube) require a fresh `video.mp4` plus a 1920×1080 master cover. They do not require a square crop.
   - For a mixed target list, both sets of requirements apply. Never choose a crop silently on the user's behalf.

4. **Generate the video version for video platforms**
   - Video generation uses the confirmed 1920×1080 `cover-master.jpg` plus the uploaded audio, and writes `video.mp4` and `video.json` in the episode directory.
   - Output profile: 720p (1280×720) is the default; 1080p (1920×1080) is optional in the web UI. Both use 30fps, H.264, AAC 128 kbps, MP4 faststart, and low-bitrate limits. Do not invent other resolutions or parameters unless the user explicitly changes the project requirements.
   - Ask the user to use the local web app's “视频版” card when progress or visual verification matters. Re-generate after audio or master-cover changes; stale video blocks Bilibili/YouTube tasks.

5. **Default to prepare-only**
   - Unless the current user message explicitly authorizes publishing (for example “立即发布” or “确认发布到喜马拉雅”), run:
     `node <root>/bin/podcast-publisher.mjs prepare --id <id> --platforms <comma-separated> --data-dir <dir>`
   - Valid platform ids: `xiaoyuzhou`, `ximalaya`, `netease`, `bilibili`, `youtube`.
   - `prepare` opens the dedicated browser and prepares forms for Xiaoyuzhou, Ximalaya, NetEase, and Bilibili without clicking the final submit button.
   - Bilibili preparation uploads `video.mp4`, fills title/description/cover, attempts a unique exact collection match when configured, and selects exact topic candidates from episode tags. Missing or ambiguous collection/topic matches produce warnings and are left for manual review.
   - YouTube `prepare` only checks OAuth configuration, authorisation, and playlist scope. It does **not** upload the video.
   - The login for the four browser platforms is completed by the user in the dedicated browser window. YouTube authorisation is completed through the local web UI's “授权 YouTube” OAuth flow. If a browser platform reports `LOGIN_REQUIRED`, ask the user to log in and retry; if YouTube reports `YOUTUBE_AUTH_REQUIRED` or `YOUTUBE_CLIENT_ID_REQUIRED`, ask the user to configure or renew OAuth in settings. Never ask for or store their password.

6. **Publish only with explicit confirmation**
   - Only after the user explicitly authorizes final publishing, run:
     `node <root>/bin/podcast-publisher.mjs publish --id <id> --confirm <id> --platforms <comma-separated> --data-dir <dir>`
   - The confirmation value must equal the episode id.
   - Before creating anything, preserve the app's duplicate-title and platform-destination checks. Never guess a target show, album, voicelist, playlist, or collection.
   - YouTube formal publish uses OAuth and YouTube Data API v3: it uploads `video.mp4`, sets the 1920×1080 thumbnail, adds the video to the configured default playlist when permitted, and returns `videoId` plus a watch URL. If thumbnail or playlist work fails after video upload, do not retry the whole upload automatically; report the warnings and video URL for manual follow-up.
   - Bilibili still returns `AUTO_SUBMIT_UNSUPPORTED` after preparing the form instead of blindly clicking final publish. Report that state accurately and leave the tab open for manual completion.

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

- In Settings, YouTube OAuth uses a loopback callback such as `http://127.0.0.1:4173/api/youtube/oauth/callback`. The user must register that exact URI in the Google Cloud OAuth client.

## Safety rules

- Never bypass CAPTCHA, QR login, or platform risk controls.
- Never call undocumented internal upload APIs. YouTube must use the official Data API; Bilibili remains conservative browser form preparation.
- Never store credentials, cookies, OAuth tokens, or authorization headers in logs or state. YouTube tokens live only in `<data-dir>/credentials/youtube-token.json` and must be excluded from reports and commits.
- Do not publish merely because `episode.md` says `immediate`; require an explicit user instruction or the CLI `publish --confirm <id>` form.
- Stop on unknown selectors rather than guessing final-submit buttons.
- Keep platform adapters isolated; changing one platform must not rewrite the core data format.
