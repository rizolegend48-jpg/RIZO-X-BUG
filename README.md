# RIZO X MUBASHIR MD — Railway-ready project

## What was fixed
- Main process now starts both the WhatsApp bot and the Express pairing website.
- Corrected Linux case-sensitive import (`sessionmanager.js`).
- Fixed image paths by placing logo and favicon under `public/images/`.
- Added `/health` for Railway health checks.
- Added basic per-IP rate limiting and request validation to pairing endpoints.
- Connected the website's QR tab to `/api/qr`.
- Removed the three fake server choices; the portal now shows the single real Railway service.
- Bot settings controls in the current webpage still save in that browser's local storage only; they do not yet update server-side bot configuration.
- Kept the normal `.menu`, `.ping`, and `.alive` commands.
- Removed the crash, bug-payload, and spam commands from the command loader and project.

## Deploy on Railway
1. Upload/push the contents of this folder to your GitHub repository.
2. Create a Railway project from that repository.
3. Set the start command to `npm start` (or leave the detected start command).
4. Use Node.js 20 or newer.
5. Generate a Railway public domain for the service.
6. Optional but recommended: attach a Railway Volume and set `SESSION_DIR` to the mounted volume path so linked WhatsApp sessions persist across redeploys.
7. Set `MAX_SESSIONS` to a sensible value for your server memory. Default is 10.
8. Open `https://YOUR-DOMAIN/health`; it should return JSON with `ok: true`.

## Environment variables
- `PORT`: supplied automatically by Railway; do not hardcode it.
- `SESSION_DIR`: persistent session directory; recommended when using a Railway Volume.
- `MAX_SESSIONS`: max simultaneous sessions (default 10).
- `BOT_NAME`, `OWNER_NAME`, `OWNER_NUMBER`, `PREFIX`, `CHANNEL_LINK`, `WORK_TYPE`: optional bot settings.

## Local run
```bash
npm install
npm start
```
Then open `http://localhost:3000`.

## Notes
- Pair only WhatsApp accounts you own or are authorized to manage.
- Do not share pairing codes or QR codes with anyone.
- Railway's filesystem is ephemeral unless a Volume is attached. Without a Volume, sessions may be lost after redeploy/restart.
