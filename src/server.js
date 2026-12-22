import "dotenv/config";
import express from "express";
import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WhatsAppBot } from "./services/whatsapp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const bot = new WhatsAppBot();
const PORT = Number(process.env.PORT || 10000);
const COOKIE_NAME = "phantom_admin";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const loginAttempts = new Map();

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "20kb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  next();
});

app.use(express.static(path.join(__dirname, "../public"), {
  index: "index.html",
  etag: false,
  maxAge: 0,
}));

function missingConfiguration() {
  const required = [
    "SUPABASE_URL",
    "SUPABASE_SECRET_KEY",
    "SESSION_ENCRYPTION_KEY",
    "ADMIN_PASSWORD",
    "ADMIN_SESSION_SECRET",
  ];
  return required.filter((key) => !process.env[key]);
}

function validEncryptionKey() {
  return /^[a-f0-9]{64}$/i.test(process.env.SESSION_ENCRYPTION_KEY || "");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function cookieOptions() {
  const secure = process.env.NODE_ENV === "production";
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
}

function clearCookie(res) {
  const secure = process.env.NODE_ENV === "production";
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`);
}

function createSessionToken() {
  const payload = `${Date.now()}.${randomBytes(18).toString("hex")}`;
  const signature = createHmac("sha256", process.env.ADMIN_SESSION_SECRET)
    .update(payload)
    .digest("hex");
  return `${payload}.${signature}`;
}

function getCookie(req, name) {
  const raw = req.headers.cookie ?? "";
  for (const item of raw.split(";")) {
    const [key, ...value] = item.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return "";
}

function isAuthenticated(req) {
  const token = getCookie(req, COOKIE_NAME);
  const parts = token.split(".");
  if (parts.length !== 3 || !process.env.ADMIN_SESSION_SECRET) return false;
  const [timestamp, nonce, signature] = parts;
  const issuedAt = Number(timestamp);
  if (!Number.isFinite(issuedAt) || Date.now() - issuedAt > SESSION_TTL_MS || issuedAt > Date.now() + 60_000) {
    return false;
  }
  const payload = `${timestamp}.${nonce}`;
  const expected = createHmac("sha256", process.env.ADMIN_SESSION_SECRET)
    .update(payload)
    .digest("hex");
  return safeEqual(signature, expected);
}

function requireAdmin(req, res, next) {
  if (!isAuthenticated(req)) return res.status(401).json({ error: "Sign in to the owner dashboard." });
  next();
}

function sameOrigin(req) {
  const origin = req.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get("host");
  } catch {
    return false;
  }
}

function isBotReady() {
  return missingConfiguration().length === 0 && validEncryptionKey();
}

app.get("/healthz", (_req, res) => {
  res.status(200).json({ ok: true, app: "PHANTOM MDBOT", status: bot.status });
});

app.get("/api/setup-status", (_req, res) => {
  const missing = missingConfiguration();
  if (process.env.SESSION_ENCRYPTION_KEY && !validEncryptionKey()) {
    missing.push("SESSION_ENCRYPTION_KEY (must be 64 hex characters)");
  }
  res.json({ ready: missing.length === 0, missing });
});

app.post("/api/login", (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin request rejected." });

  const ip = req.ip || "unknown";
  const now = Date.now();
  const attempts = loginAttempts.get(ip) ?? { count: 0, blockedUntil: 0 };
  if (attempts.blockedUntil > now) {
    return res.status(429).json({ error: "Too many login attempts. Try again later." });
  }

  if (!process.env.ADMIN_PASSWORD || !process.env.ADMIN_SESSION_SECRET) {
    return res.status(503).json({ error: "Dashboard is not configured yet. Add the required environment variables in Render." });
  }

  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!safeEqual(password, process.env.ADMIN_PASSWORD)) {
    attempts.count += 1;
    if (attempts.count >= 5) {
      attempts.count = 0;
      attempts.blockedUntil = now + 15 * 60_000;
    }
    loginAttempts.set(ip, attempts);
    return res.status(401).json({ error: "Incorrect dashboard password." });
  }

  loginAttempts.delete(ip);
  const token = createSessionToken();
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=${encodeURIComponent(token)}; ${cookieOptions()}`);
  return res.json({ ok: true });
});

app.post("/api/logout", requireAdmin, (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin request rejected." });
  clearCookie(res);
  res.json({ ok: true });
});

app.get("/api/session", requireAdmin, (_req, res) => res.json({ authenticated: true }));

app.get("/api/status", requireAdmin, (_req, res) => {
  res.json({ ...bot.getStatus(), configured: isBotReady() });
});

app.get("/api/qr", requireAdmin, (_req, res) => {
  res.json({ qr: bot.qrDataUrl, status: bot.status });
});

app.post("/api/connect", requireAdmin, async (_req, res) => {
  if (!sameOrigin(_req)) return res.status(403).json({ error: "Cross-origin request rejected." });
  if (!isBotReady()) {
    return res.status(503).json({ error: "Complete the required Render environment variables first." });
  }
  try {
    const status = await bot.start();
    res.json(status);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/disconnect", requireAdmin, async (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin request rejected." });
  res.json(await bot.disconnect());
});

app.post("/api/session/reset", requireAdmin, async (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin request rejected." });
  try {
    res.json(await bot.resetSession());
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.use("/api", (_req, res) => res.status(404).json({ error: "API route not found." }));

app.use((error, _req, res, _next) => {
  console.error("[server]", error.message);
  res.status(500).json({ error: "Unexpected server error." });
});

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`PHANTOM MDBOT dashboard listening on port ${PORT}`);
  if (isBotReady() && process.env.BOT_AUTO_CONNECT !== "false") {
    bot.start().catch((error) => console.error("[auto-connect]", error.message));
  }
});

async function shutdown() {
  console.log("Shutting down PHANTOM MDBOT...");
  await bot.disconnect().catch(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
