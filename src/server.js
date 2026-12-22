import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAdminClient, verifyAccessToken } from "./services/database.js";
import { SessionManager } from "./services/session-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 10000);
let manager;
const authAttempts = new Map();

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

function getSessionManager() {
  if (!manager) manager = new SessionManager();
  return manager;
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

function requiredConfiguration() {
  const required = [
    "SUPABASE_URL",
    "SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_SECRET_KEY",
    "SESSION_ENCRYPTION_KEY",
  ];
  const missing = required.filter((key) => !process.env[key]);
  if (process.env.SESSION_ENCRYPTION_KEY && !/^[a-f0-9]{64}$/i.test(process.env.SESSION_ENCRYPTION_KEY)) {
    missing.push("SESSION_ENCRYPTION_KEY (must be 64 hex characters)");
  }
  return missing;
}

function authRateLimit(req, res, next) {
  const ip = req.ip || "unknown";
  const now = Date.now();
  const entry = authAttempts.get(ip) ?? { count: 0, until: 0 };
  if (entry.until > now) {
    return res.status(429).json({ error: "Too many authentication attempts. Wait before trying again." });
  }
  entry.count += 1;
  if (entry.count > 12) {
    entry.count = 0;
    entry.until = now + 10 * 60_000;
  }
  authAttempts.set(ip, entry);
  next();
}

function validateCredentials(email, password) {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return "Enter a valid email address.";
  }
  if (typeof password !== "string" || password.length < 10 || password.length > 128) {
    return "Password must be between 10 and 128 characters.";
  }
  return null;
}

async function supabaseAuthRequest(pathname, body, accessToken = null) {
  const baseUrl = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!baseUrl || !publishableKey) {
    const error = new Error("Supabase Auth is not configured on the server.");
    error.status = 503;
    throw error;
  }

  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/auth/v1/${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: publishableKey,
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.msg || payload.message || payload.error_description || payload.error || "Supabase authentication failed.");
    error.status = response.status;
    throw error;
  }
  return payload;
}

function requireSameOrigin(req, res, next) {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Cross-origin request rejected." });
  next();
}

async function requireUser(req, res, next) {
  try {
    const authorization = req.get("authorization") || "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ error: "Sign in to continue." });

    const user = await verifyAccessToken(match[1]);
    if (!user) return res.status(401).json({ error: "Your session expired. Please sign in again." });
    req.user = user;
    next();
  } catch (error) {
    console.error("[auth-verify]", error.message);
    res.status(503).json({ error: "Authentication service is temporarily unavailable." });
  }
}

function routeError(res, error) {
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status >= 500) console.error("[api]", error.message);
  res.status(status).json({ error: status >= 500 ? "The request could not be completed. Check server configuration and logs." : error.message });
}

app.get("/healthz", (_req, res) => {
  res.status(200).json({ ok: true, app: "PHANTOM MDBOT", mode: "multi-session" });
});

app.get("/api/setup-status", (_req, res) => {
  const missing = requiredConfiguration();
  res.json({
    ready: missing.length === 0,
    missing,
    maxActiveSessions: Number.parseInt(process.env.MAX_ACTIVE_SESSIONS || "4", 10),
    maxSessionsPerUser: Number.parseInt(process.env.MAX_SESSIONS_PER_USER || "1", 10),
  });
});

app.post("/api/auth/signup", requireSameOrigin, authRateLimit, async (req, res) => {
  const { email, password } = req.body ?? {};
  const validationError = validateCredentials(email, password);
  if (validationError) return res.status(400).json({ error: validationError });
  try {
    const result = await supabaseAuthRequest("signup", { email: email.trim(), password });
    res.status(201).json({
      user: result.user ? { id: result.user.id, email: result.user.email } : null,
      session: result.access_token ? {
        access_token: result.access_token,
        refresh_token: result.refresh_token,
        expires_in: result.expires_in,
        token_type: result.token_type,
      } : null,
      needsEmailConfirmation: !result.access_token,
      message: result.access_token
        ? "Account created. You are signed in."
        : "Account created. Check your email to confirm it, then sign in.",
    });
  } catch (error) {
    routeError(res, error);
  }
});

app.post("/api/auth/login", requireSameOrigin, authRateLimit, async (req, res) => {
  const { email, password } = req.body ?? {};
  const validationError = validateCredentials(email, password);
  if (validationError) return res.status(400).json({ error: validationError });
  try {
    const result = await supabaseAuthRequest("token?grant_type=password", { email: email.trim(), password });
    res.json({
      user: result.user ? { id: result.user.id, email: result.user.email } : null,
      session: {
        access_token: result.access_token,
        refresh_token: result.refresh_token,
        expires_in: result.expires_in,
        token_type: result.token_type,
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

app.post("/api/auth/refresh", requireSameOrigin, async (req, res) => {
  const refreshToken = req.body?.refresh_token;
  if (typeof refreshToken !== "string" || refreshToken.length > 5000) {
    return res.status(400).json({ error: "A valid refresh token is required." });
  }
  try {
    const result = await supabaseAuthRequest("token?grant_type=refresh_token", { refresh_token: refreshToken });
    res.json({
      user: result.user ? { id: result.user.id, email: result.user.email } : null,
      session: {
        access_token: result.access_token,
        refresh_token: result.refresh_token,
        expires_in: result.expires_in,
        token_type: result.token_type,
      },
    });
  } catch (error) {
    routeError(res, error);
  }
});

app.post("/api/auth/logout", requireSameOrigin, async (req, res) => {
  const authorization = req.get("authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (token && process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY) {
    try {
      await fetch(`${process.env.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/logout`, {
        method: "POST",
        headers: {
          apikey: process.env.SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {}
  }
  res.json({ ok: true });
});

app.get("/api/me", requireUser, (req, res) => {
  res.json({ id: req.user.id, email: req.user.email });
});

app.get("/api/sessions", requireUser, async (req, res) => {
  try {
    res.json({ sessions: await getSessionManager().list(req.user.id) });
  } catch (error) {
    routeError(res, error);
  }
});

app.post("/api/sessions", requireUser, requireSameOrigin, async (req, res) => {
  try {
    const session = await getSessionManager().create(req.user.id);
    res.status(201).json({ session });
  } catch (error) {
    routeError(res, error);
  }
});

app.get("/api/sessions/:id/qr", requireUser, async (req, res) => {
  try {
    res.json(await getSessionManager().getQr(req.params.id, req.user.id));
  } catch (error) {
    routeError(res, error);
  }
});

app.post("/api/sessions/:id/connect", requireUser, requireSameOrigin, async (req, res) => {
  const missing = requiredConfiguration();
  if (missing.length) return res.status(503).json({ error: `Server setup incomplete: ${missing.join(", ")}` });
  try {
    res.json(await getSessionManager().connect(req.params.id, req.user.id));
  } catch (error) {
    routeError(res, error);
  }
});

app.post("/api/sessions/:id/disconnect", requireUser, requireSameOrigin, async (req, res) => {
  try {
    res.json(await getSessionManager().disconnect(req.params.id, req.user.id));
  } catch (error) {
    routeError(res, error);
  }
});

app.delete("/api/sessions/:id", requireUser, requireSameOrigin, async (req, res) => {
  try {
    res.json(await getSessionManager().remove(req.params.id, req.user.id));
  } catch (error) {
    routeError(res, error);
  }
});

app.use("/api", (_req, res) => res.status(404).json({ error: "API route not found." }));

app.use((error, _req, res, _next) => {
  console.error("[server]", error.message);
  res.status(500).json({ error: "Unexpected server error." });
});

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`PHANTOM MDBOT multi-session dashboard listening on port ${PORT}`);
  if (requiredConfiguration().length === 0 && process.env.BOT_AUTO_CONNECT !== "false") {
    getSessionManager().restore().catch((error) => console.error("[session-restore]", error.message));
  }
});

async function shutdown() {
  console.log("Shutting down PHANTOM MDBOT...");
  if (manager) await manager.shutdown().catch(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
