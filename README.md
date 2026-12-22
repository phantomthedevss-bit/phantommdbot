# PHANTOM MDBOT

**Made with 💜 by Phantom**

A multi-user WhatsApp Web bot with private QR pairing, Supabase Auth, encrypted per-user session storage, a responsive dashboard, and a modular command engine.

> **Unofficial integration notice:** Baileys is an unofficial WhatsApp Web integration and is not affiliated with WhatsApp. Linking accounts this way may be restricted by WhatsApp. No implementation can guarantee that an account will never be suspended. The project does not include stealth, anti-detection, enforcement bypass, contact scraping, or bulk unsolicited messaging.

## Multi-session model

- Each person registers and signs in with their own Supabase Auth account.
- Each registered user can link one WhatsApp account by scanning their own QR code.
- The session owner can view, connect, disconnect, and delete only their own session.
- The server enforces a global active-connection limit (4 by default; configure lower on small hosts).
- Auth state and Signal keys are encrypted with AES-256-GCM before being stored in Supabase.
- QR codes are kept in memory and are returned only to the signed-in owner of that session.
- Existing project tables are not used or modified by the bot.

This service is designed for individual users to operate their own linked account. It is not a shared credential vault for unrelated WhatsApp accounts and it does not provide unattended mass messaging.

## Features

- Email/password registration and login using Supabase Auth.
- Private per-user QR pairing dashboard.
- Encrypted session persistence in Supabase.
- Commands: !menu, !ping, !time, !calc, !ai, !about.
- Group info and optional admin-controlled anti-link / welcome settings.
- Per-sender command cooldowns and per-session outbound queue.
- Bounded reconnect attempts for ordinary network interruptions.
- No chat-history or address-book scraping.
- No broadcast or bulk-message feature.
- Mobile-friendly PHANTOM dashboard.

## Requirements

- Node.js 22 or later.
- A Supabase project with email/password Auth enabled.
- A Render account or another Node.js host.
- An account that the person linking it is authorized to control.
- Optional Gemini API key for !ai.

## Supabase database

Review the migration at:

supabase/migrations/20261222090000_create_phantom_bot_state.sql

It creates two new tables only:

- public.phantom_bot_sessions — one row per registered app user, with the owner ID and non-secret connection status.
- public.phantom_bot_auth_state — encrypted credentials and Signal key records scoped to one session ID.

Both tables have Row Level Security enabled. Direct access is revoked from anon and authenticated; only the server-side Supabase secret key is granted access. Server routes verify every access token with Supabase Auth and filter all session operations by the verified user's ID.

The migration does not alter or delete the existing project tables. Do not apply it to the hosted project before reviewing and approving it.

## Environment variables

Copy .env.example to .env for local use. Never commit .env.

| Name | Required | Purpose |
|---|---:|---|
| SUPABASE_URL | Yes | Supabase project URL. |
| SUPABASE_PUBLISHABLE_KEY | Yes | Supabase Auth API key. Safe to use as a publishable key. |
| SUPABASE_SECRET_KEY | Yes | Backend-only Supabase secret key. Never expose it in browser code or GitHub. |
| SESSION_ENCRYPTION_KEY | Yes | 32 random bytes encoded as 64 hexadecimal characters. Encrypts persisted WhatsApp auth state. |
| MAX_ACTIVE_SESSIONS | No | Global active-session cap. Defaults to 2. |
Each app user is limited to one linked WhatsApp account.
| GEMINI_API_KEY | No | Optional AI assistant key. |
| GEMINI_MODEL | No | Supported Gemini model ID for that API key. |
| BOT_PREFIX | No | Command prefix; defaults to !. |
| BOT_AUTO_CONNECT | No | Defaults to true. Restores prior sessions after a restart. |
| PORT | No | Defaults to 10000. |

Generate an encryption key locally:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Add the result directly to your local .env or Render environment settings. Keep a secure backup: if the key is lost or changed, previously stored WhatsApp auth state can no longer be decrypted.

Get your Supabase secret key at:
https://supabase.com/dashboard/project/bmtvkpugazahzujxnrzc/settings/api-keys

Never paste secrets into chat, source code, GitHub, or browser-side settings.

## Commands

| Command | Description |
|---|---|
| !menu | Show commands |
| !ping | Connection test |
| !time | Current server time in WAT |
| !calc 12*(4+3) | Safe calculator |
| !ai explain photosynthesis | Optional Gemini assistant |
| !about | Bot information |
| !groupinfo | Group details |
| !antilink on/off | Group admin opt-in moderation |
| !welcome on/off | Group admin opt-in welcome messages |

Group moderation features are off by default. The bot needs group admin privileges for link removal. Use commands only in chats where the bot is welcome.

## Local development

1. Copy .env.example to .env and fill in the values.
2. Apply the reviewed SQL migration to the target Supabase project.
3. Run:

   ```bash
   npm install
   npm run check
   npm test
   npm start
   ```

4. Open http://localhost:10000.
5. Register/sign in, create your WhatsApp session, then scan the QR with WhatsApp → Linked devices → Link a device.

## Render deployment

The render.yaml Blueprint defines a free Node web service in Frankfurt and uses the main branch. A free service can spin down or restart, which interrupts live WhatsApp connections. Session persistence allows a reconnect attempt after restart, but it does not guarantee uninterrupted uptime. Larger numbers of simultaneous sessions need more memory and an always-on plan; review hosting costs before upgrading.

Before the first production connection:

1. Review and approve the SQL migration.
2. Add SUPABASE_SECRET_KEY and SESSION_ENCRYPTION_KEY in the Render Environment settings. The publishable key and project URL are already listed in render.yaml.
3. Set the Supabase Auth email confirmation and site/redirect URLs for the final Render URL.
4. Open the dashboard, register, sign in, and scan your QR.

## Security and privacy

- Session data is segregated by session ID and tied to the owning Supabase user.
- RLS is enabled and browser roles cannot query the bot session tables directly.
- The backend verifies user JWTs with the Supabase Auth server before serving session data.
- WhatsApp auth state is encrypted before being written to the database.
- QR codes are not persisted in the database.
- The app does not scrape contacts or retain full chat histories.
- A service operator with access to Render environment variables can operate the bot. Protect hosting account access and encryption-key backups.
- If a linked device is no longer trusted, disconnect it from WhatsApp Linked Devices and remove the session from the dashboard.
- This project includes basic rate limits and does not attempt to evade platform restrictions.

## License

MIT.
