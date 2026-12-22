# PHANTOM MDBOT

**Made with 💜 by Phantom**

A lightweight, owner-controlled WhatsApp Web bot built with Node.js, Baileys, Supabase and a private web dashboard.

> **Important:** Baileys is an unofficial WhatsApp Web integration and is not affiliated with or endorsed by WhatsApp. Linking an account this way may be restricted by WhatsApp. There is no reliable way to guarantee that an account will never be banned. This project deliberately does not include stealth, anti-detection, anti-spam bypass, contact scraping, or bulk unsolicited messaging.

## Features

- QR linking through a private owner dashboard.
- Encrypted WhatsApp authentication state stored in Supabase using AES-256-GCM.
- Owner password login with signed, HttpOnly, SameSite cookies.
- Commands: !menu, !ping, !time, !calc, !ai, !about, !owner.
- Group information, plus optional admin-controlled anti-link and welcome settings.
- Per-sender command cooldowns and rate limits.
- Outbound message queue to avoid rapid bursts.
- Network reconnects use bounded backoff and stop after repeated failures.
- No message-history or contact scraping feature.
- No broadcast or bulk-message command.
- Responsive mobile dashboard with connection status and event log.

## Requirements

- Node.js 20.0.0 or later (Node 22 is recommended).
- A Supabase project.
- A Render account or another Node.js host.
- A WhatsApp account that you are authorized to link.
- Optional Gemini API key for !ai.

## Local development

1. Copy .env.example to .env.
2. Fill in the private values locally. Never commit .env.
3. Apply the SQL migration in supabase/migrations/ to your Supabase project.
4. Install and start with npm install, npm run check, npm test, then npm start.
5. Open http://localhost:10000, sign in with ADMIN_PASSWORD, and choose Start connection.
6. On your phone, open WhatsApp → Linked devices → Link a device, then scan the QR.

The dashboard keeps the QR behind owner authentication. Do not share the dashboard password or QR.

## Environment variables

| Name | Required | Purpose |
|---|---:|---|
| SUPABASE_URL | Yes | Your Supabase project URL. |
| SUPABASE_SECRET_KEY | Yes | Backend-only Supabase secret key. Never expose it in browser code or GitHub. |
| SESSION_ENCRYPTION_KEY | Yes | 32 random bytes encoded as 64 hexadecimal characters; encrypts auth state at rest. |
| ADMIN_PASSWORD | Yes | Private dashboard password. Use a unique password. |
| ADMIN_SESSION_SECRET | Yes | Random secret used to sign dashboard cookies. |
| OWNER_NUMBER | No | Your number in international format, digits only. |
| GEMINI_API_KEY | No | Enables the optional !ai command. |
| GEMINI_MODEL | No | A currently supported Gemini model ID for your API project. |
| BOT_PREFIX | No | Command prefix; defaults to !. |
| BOT_AUTO_CONNECT | No | Defaults to true; reconnects on service startup if session state exists. |
| PORT | No | Defaults to 10000. |

Generate random values locally without sharing them by running:
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

Run it separately for SESSION_ENCRYPTION_KEY and ADMIN_SESSION_SECRET. Set a different strong value for ADMIN_PASSWORD. Add these values directly to your local .env or Render environment settings. Never paste them into a chat or commit them.

Get the Supabase secret key from:
https://supabase.com/dashboard/project/bmtvkpugazahzujxnrzc/settings/api-keys

The app uses the server-side secret key only. The publishable key is not needed by this backend.

## Supabase database

The migration creates one backend-only table:

- public.phantom_bot_state: encrypted auth credentials, Signal keys, and group settings.

RLS is enabled. Access for anon and authenticated is revoked; only the backend Supabase secret key should access it. Values are encrypted before they are written to the table.

**Do not apply the migration to a hosted project until you have reviewed and approved the exact change.** The migration does not alter or delete your existing tables.

## Commands

| Command | Description |
|---|---|
| !menu | List commands |
| !ping | Connection check |
| !time | Current server time in WAT |
| !calc 12*(4+3) | Safe arithmetic calculator |
| !ai explain photosynthesis | Optional Gemini assistant |
| !about | About PHANTOM MDBOT |
| !owner | Show configured owner contact |
| !groupinfo | Group details |
| !antilink on/off | Group admin opt-in moderation |
| !welcome on/off | Group admin opt-in welcome messages |

Commands only run after a user sends the command prefix. Group settings can only be changed by group admins. Anti-link cleanup requires the bot to have group admin permissions.

## Render deployment

This repository includes a render.yaml Blueprint for a Node web service in Frankfurt. The default plan is Free to avoid creating a paid service without your approval.

Render Free web services can spin down after inactivity. This can interrupt a live WhatsApp Web connection until the service wakes and reconnects. A continuously available bot needs an always-on hosting plan; review the price before upgrading.

After creating the service:

1. Add the required environment variables in Render.
2. Apply the Supabase migration only after reviewing and approving it.
3. Open the service URL and sign in.
4. Start the connection and scan the QR from your phone.

## Security and privacy notes

- The service hosts one WhatsApp account owned/controlled by the operator; other people can use bot commands by messaging that account. It does not host arbitrary customers' WhatsApp sessions.
- The bot does not scrape contacts or download full chat history.
- Session credentials are sensitive long-lived credentials. Encryption protects stored values, but whoever controls the Render environment and its secrets can operate the bot.
- If you suspect the dashboard or session has been exposed, disconnect the linked device from WhatsApp and reset the session.
- Anti-link and welcome features are off by default.
- Reconnect logic handles ordinary network failures only. It does not try to defeat platform restrictions.
- Use WhatsApp in a way that respects recipients' consent, group rules, and platform terms.

## License

MIT. See LICENSE when added.
