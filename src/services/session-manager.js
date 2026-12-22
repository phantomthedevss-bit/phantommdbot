import { createClient } from "@supabase/supabase-js";
import { WhatsAppBot } from "./whatsapp.js";

function intEnv(name, fallback, min, max) {
  const value = Number.parseInt(process.env[name] ?? String(fallback), 10);
  return Number.isInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export class SessionManager {
  constructor() {
    const url = process.env.SUPABASE_URL;
    const secret = process.env.SUPABASE_SECRET_KEY;
    if (!url || !secret) throw new Error("Supabase is not configured.");
    this.db = createClient(url, secret, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { headers: { "X-Client-Info": "phantom-mdbot-sessions/1.0.0" } },
    });
    this.instances = new Map();
    this.maxActive = intEnv("MAX_ACTIVE_SESSIONS", 4, 1, 20);
  }

  async list(userId) {
    const { data, error } = await this.db
      .from("phantom_bot_sessions")
      .select("id,phone_number,display_name,status,last_error,created_at,updated_at,last_connected_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(`Could not load your sessions: ${error.message}`);

    return (data ?? []).map((row) => {
      const instance = this.instances.get(row.id);
      return {
        ...row,
        ...(instance ? {
          status: instance.getStatus().status,
          phone_number: instance.getStatus().number ?? row.phone_number,
          last_error: instance.getStatus().lastError,
          uptime: instance.getStatus().uptime,
        } : {}),
      };
    });
  }

  async create(userId) {
    const { count, error: countError } = await this.db
      .from("phantom_bot_sessions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (countError) throw new Error(`Could not check your session limit: ${countError.message}`);
    const maxPerUser = intEnv("MAX_SESSIONS_PER_USER", 1, 1, 5);
    if ((count ?? 0) >= maxPerUser) {
      throw new Error(`Your account can create up to ${maxPerUser} WhatsApp session(s).`);
    }

    const { data, error } = await this.db
      .from("phantom_bot_sessions")
      .insert({ user_id: userId, status: "disconnected" })
      .select("id,phone_number,display_name,status,last_error,created_at,updated_at,last_connected_at")
      .single();
    if (error) throw new Error(`Could not create a WhatsApp session: ${error.message}`);
    return data;
  }

  async getOwned(sessionId, userId) {
    const { data, error } = await this.db
      .from("phantom_bot_sessions")
      .select("id,user_id,phone_number,display_name,status,last_error,created_at,updated_at,last_connected_at")
      .eq("id", sessionId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new Error(`Could not load the requested session: ${error.message}`);
    if (!data) {
      const notFound = new Error("Session not found.");
      notFound.status = 404;
      throw notFound;
    }
    return data;
  }

  activeCount() {
    return [...this.instances.values()].filter((bot) =>
      ["connecting", "qr_ready", "connected", "reconnecting"].includes(bot.status)
    ).length;
  }

  async start(session) {
    const owned = await this.getOwned(session.id, session.user_id);
    let bot = this.instances.get(owned.id);
    if (bot && ["connecting", "qr_ready", "connected", "reconnecting"].includes(bot.status)) {
      return bot.getStatus();
    }
    if (this.activeCount() >= this.maxActive) {
      const error = new Error(`The server is at its active-session limit (${this.maxActive}). Try again later.`);
      error.status = 429;
      throw error;
    }

    bot = new WhatsAppBot(owned, (state) => this.persistStatus(owned.id, owned.user_id, state));
    this.instances.set(owned.id, bot);
    try {
      await bot.start();
      return bot.getStatus();
    } catch (error) {
      this.instances.delete(owned.id);
      await this.persistStatus(owned.id, owned.user_id, {
        status: "error",
        lastError: error.message,
      });
      throw error;
    }
  }

  async persistStatus(sessionId, userId, state) {
    const patch = {
      status: state.status,
      updated_at: new Date().toISOString(),
      last_error: state.lastError ?? null,
    };
    if (state.number) patch.phone_number = state.number;
    if (state.status === "connected") patch.last_connected_at = new Date().toISOString();

    const { error } = await this.db
      .from("phantom_bot_sessions")
      .update(patch)
      .eq("id", sessionId)
      .eq("user_id", userId);
    if (error) console.error("[session-state]", error.message);
  }

  async getQr(sessionId, userId) {
    const session = await this.getOwned(sessionId, userId);
    const bot = this.instances.get(session.id);
    return {
      qr: bot?.qrDataUrl ?? null,
      status: bot?.status ?? session.status,
    };
  }

  async connect(sessionId, userId) {
    const session = await this.getOwned(sessionId, userId);
    return this.start(session);
  }

  async disconnect(sessionId, userId) {
    const session = await this.getOwned(sessionId, userId);
    const bot = this.instances.get(session.id);
    if (bot) {
      await bot.disconnect();
      this.instances.delete(session.id);
    }
    await this.persistStatus(session.id, userId, { status: "disconnected" });
    return { status: "disconnected" };
  }

  async remove(sessionId, userId) {
    await this.disconnect(sessionId, userId);
    const { error } = await this.db
      .from("phantom_bot_sessions")
      .delete()
      .eq("id", sessionId)
      .eq("user_id", userId);
    if (error) throw new Error(`Could not delete this session: ${error.message}`);
    return { deleted: true };
  }

  async restore() {
    if (process.env.BOT_AUTO_CONNECT === "false") return;
    const { data, error } = await this.db
      .from("phantom_bot_sessions")
      .select("id,user_id,status")
      .in("status", ["connected", "connecting", "qr_ready", "reconnecting"]);
    if (error) {
      console.error("[session-restore]", error.message);
      return;
    }
    for (const row of (data ?? []).slice(0, this.maxActive)) {
      try {
        await this.start(row);
      } catch (err) {
        console.error("[session-restore]", err.message);
      }
    }
  }

  async shutdown() {
    const bots = [...this.instances.values()];
    this.instances.clear();
    await Promise.allSettled(bots.map((bot) => bot.disconnect()));
  }
}
