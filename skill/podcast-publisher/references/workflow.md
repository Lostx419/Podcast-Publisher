# Workflow reference

## Typical commands

```sh
node bin/podcast-publisher.mjs doctor
node bin/podcast-publisher.mjs new --id 101
node bin/podcast-publisher.mjs validate --id 101 --json
node bin/podcast-publisher.mjs prepare --id 101 --platforms xiaoyuzhou,ximalaya,netease,bilibili,youtube
node bin/podcast-publisher.mjs bundle --id 101
```

To be certain the folder is the repository root, check that `package.json`, `server.mjs`, and `bin/podcast-publisher.mjs` are present.

## Episode files

```text
episodes/101/episode.md
episodes/101/audio.m4a
episodes/101/cover-master.jpg
episodes/101/cover-square.jpg
episodes/101/video.mp4
episodes/101/video.json
episodes/101/media.json
state/101.json
credentials/youtube-token.json
```

Frontmatter values use JSON syntax. The description is plain text below the second `---`. Timeline lines starting with `HH:MM:SS` or `MM:SS` are checked for format, ordering, and media duration. The validator never rewrites them.

Audio platforms use `audio` and `cover-square`; video platforms use fresh `video.mp4` and the 1920×1080 `cover-master`. A mixed target list requires both. Episode `tags` feed Bilibili topics and YouTube tags.

## Browser login and YouTube OAuth

The dedicated browser profile is stored under `<data-dir>/browser-profile`. The user must log in manually in that window for Xiaoyuzhou, Ximalaya, NetEase Cloud Music, and Bilibili. Do not copy a normal Chrome profile into it.

YouTube does not use the dedicated browser login. Configure `platforms.youtube.client_id`, optional `client_secret`, and `playlist_id` in `show.json` or the settings page, then click “授权 YouTube”. The OAuth callback is `http://127.0.0.1:<port>/api/youtube/oauth/callback`; register the exact URI in Google Cloud. The access/refresh token is stored only in `<data-dir>/credentials/youtube-token.json`.

## Video tooling

Windows web workbench startup checks for FFmpeg and, when missing, downloads a portable build into `<data-dir>/tools/ffmpeg` (about 50MB via the fast mirror, up to roughly 200MB when falling back to official archives; no admin rights; no PATH changes). The CLI `doctor` checks that managed location before system PATH. `POST /api/tools/ffmpeg/install` starts or reports the installation, and `GET /api/bootstrap` exposes `ffmpegInstall`. Set `PODCAST_PUBLISHER_NO_AUTO_INSTALL=1` to disable startup auto-install, or `PODCAST_PUBLISHER_FFMPEG_URL` to prioritize a custom zip/tgz mirror.

## Failure bundle

The bundle contains sanitized logs and metadata, not credentials or browser profile files. Optional screenshots may contain page content; only include them when the user agrees.
