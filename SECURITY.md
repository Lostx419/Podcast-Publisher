# Security

Podcast Publisher is a local tool.

- The HTTP server binds to `127.0.0.1` only and requires a random per-launch token for API calls.
- Browser credentials, cookies, and the dedicated browser profile stay in the local data directory and are never placed in repository files or support bundles.
- The application does not ask for platform passwords in its own UI. Login, QR codes, and CAPTCHA are completed directly in the platform's page inside the dedicated browser window.
- The application does not call undocumented internal platform APIs and does not attempt to bypass risk controls.
- Do not expose the local server to a LAN or the public internet. It is not designed as a multi-user service.
- If you find a bug that may expose credentials or browser data, do not upload raw logs, screenshots, or browser-profile directories to a public issue. Use the sanitized support bundle only after reviewing its contents.
