import makeWASocket, { DisconnectReason } from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import { SupabaseAuthStore } from "./auth-store.js";
import { containsLink, createCommandHandler, extractMessageText } from "../commands.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL || "silent" });

function participantIsAdmin(metadata, jid) {
  const found = metadata?.participants?.find((person) =>
    person.id === jid || person.phoneNumber === jid
  );
  return found?.admin === "admin" || found?.admin === "superadmin";
}

export class WhatsAppBot {
  constructor() {
    this.socket = null;
    this.authStore = null;
    this.status = "disconnected";
    this.qrDataUrl = null;
    this.lastError = null;
    this.connectedNumber = null;
    this.startedAt = null;
    this.starting = false;
    this.stopRequested = false;
    this.retryCount = 0;
    this.retryTimer = null;
    this.sendQueue = Promise.resolve();
    this.senderWindows = new Map();
    this.groupCache = new Map();
    this.settingsCache = new Map();
    this.activity = [];
    this.commandHandler = createCommandHandler(this);
  }

  record(action, detail = "") {
    this.activity.unshift({
      at: new Date().toISOString(),
      action,
      detail: String(detail).slice(0, 100),
    });
    this.activity = this.activity.slice(0, 30);
  }

  allowCommand(sender) {
    const now = Date.now();
    const entries = (this.senderWindows.get(sender) ?? []).filter((time) => now - time < 60_000);
    if (entries.length && now - entries[entries.length - 1] < 2200) return false;
    if (entries.length >= 6) return false;
    entries.push(now);
    this.senderWindows.set(sender, entries);
    if (this.senderWindows.size > 5000) {
      for (const [key, values] of this.senderWindows) {
        if (!values.length || now - values[values.length - 1] > 120_000) this.senderWindows.delete(key);
      }
    }
    return true;
  }

  getStatus() {
    return {
      status: this.status,
      connected: this.status === "connected",
      number: this.connectedNumber,
      uptime: this.startedAt ? Math.floor((Date.now() - this.startedAt) / 1000) : 0,
      qrAvailable: Boolean(this.qrDataUrl),
      lastError: this.lastError,
      retryCount: this.retryCount,
      activity: this.activity,
    };
  }

  async start() {
    if (this.starting) return this.getStatus();
    if (this.status === "connected") return this.getStatus();

    this.starting = true;
    this.stopRequested = false;
    this.status = "connecting";
    this.qrDataUrl = null;
    this.lastError = null;
    this.record("connection_start");

    try {
      this.authStore = new SupabaseAuthStore();
      const auth = await this.authStore.init();

      const socket = makeWASocket({
        auth,
        logger,
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        connectTimeoutMs: 45_000,
        defaultQueryTimeoutMs: 30_000,
        retryRequestDelayMs: 500,
        maxMsgRetryCount: 3,
      });

      this.socket = socket;
      socket.ev.on("creds.update", () => {
        this.authStore?.saveCreds().catch((error) => {
          this.lastError = "Could not persist encrypted WhatsApp session state.";
          console.error("[auth-store]", error.message);
        });
      });

      socket.ev.on("connection.update", (update) => {
        void this.handleConnectionUpdate(update, socket);
      });

      socket.ev.on("messages.upsert", async ({ type, messages }) => {
        if (type !== "notify" || this.status !== "connected") return;
        for (const message of messages ?? []) {
          try {
            await this.handleIncoming(message);
          } catch (error) {
            console.error("[message-handler]", error.message);
          }
        }
      });

      socket.ev.on("group-participants.update", async (event) => {
        try {
          await this.handleGroupParticipants(event);
        } catch (error) {
          console.error("[group-event]", error.message);
        }
      });

      return this.getStatus();
    } catch (error) {
      this.status = "error";
      this.lastError = error.message;
      this.record("connection_error", error.message);
      throw error;
    } finally {
      this.starting = false;
    }
  }

  async handleConnectionUpdate({ connection, qr, lastDisconnect }, socket) {
    if (socket !== this.socket) return;

    if (qr) {
      try {
        this.qrDataUrl = await QRCode.toDataURL(qr, {
          errorCorrectionLevel: "M",
          margin: 2,
          width: 320,
        });
        this.status = "qr_ready";
        this.record("qr_ready");
      } catch (error) {
        this.lastError = "Could not render the QR code.";
      }
    }

    if (connection === "open") {
      this.status = "connected";
      this.qrDataUrl = null;
      this.connectedNumber = socket.user?.id?.split(":")[0] ?? null;
      this.startedAt = Date.now();
      this.retryCount = 0;
      this.lastError = null;
      this.record("connected");
    }

    if (connection === "close") {
      this.socket = null;
      this.qrDataUrl = null;
      this.connectedNumber = null;
      this.startedAt = null;

      if (this.stopRequested) {
        this.status = "disconnected";
        this.record("manual_disconnect");
        return;
      }

      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (statusCode === DisconnectReason.loggedOut) {
        this.status = "logged_out";
        this.lastError = "WhatsApp logged this linked device out. A fresh QR scan is required.";
        this.record("logged_out");
        return;
      }

      this.status = "disconnected";
      this.lastError = statusCode ? `Connection closed (code ${statusCode}).` : "Connection closed.";
      this.record("connection_closed", statusCode ?? "unknown");

      // Recover only from ordinary network disconnects. Stop after a few attempts;
      // never try to evade platform restrictions or repeatedly hammer the service.
      if (this.retryCount < 4) {
        const delay = Math.min(30_000, 2_000 * (2 ** this.retryCount));
        this.retryCount += 1;
        this.status = "reconnecting";
        this.retryTimer = setTimeout(() => {
          this.start().catch((error) => {
            this.status = "error";
            this.lastError = error.message;
          });
        }, delay);
      } else {
        this.status = "retry_exhausted";
        this.lastError = "Reconnect attempts paused. Review the connection and press Connect to try again.";
      }
    }
  }

  async sendText(jid, text, options = {}) {
    this.sendQueue = this.sendQueue.catch(() => {}).then(async () => {
      await sleep(850);
      if (!this.socket || this.status !== "connected") {
        throw new Error("WhatsApp is not connected.");
      }
      return this.socket.sendMessage(jid, { text: String(text).slice(0, 3800) }, options);
    });
    return this.sendQueue;
  }

  async getGroupMetadata(jid) {
    const cached = this.groupCache.get(jid);
    if (cached && Date.now() - cached.at < 30_000) return cached.value;
    if (!this.socket) throw new Error("Socket unavailable.");
    const value = await this.socket.groupMetadata(jid);
    this.groupCache.set(jid, { at: Date.now(), value });
    return value;
  }

  async isGroupAdmin(jid, participantJid) {
    const metadata = await this.getGroupMetadata(jid);
    return participantIsAdmin(metadata, participantJid);
  }

  async getChatSetting(jid, setting) {
    const cached = this.settingsCache.get(jid);
    if (cached && setting in cached) return Boolean(cached[setting]);
    const value = await this.authStore?.getValue(`chat-settings:${jid}`) ?? {};
    this.settingsCache.set(jid, value);
    return Boolean(value[setting]);
  }

  async setChatSetting(jid, setting, value) {
    const current = await this.authStore?.getValue(`chat-settings:${jid}`) ?? {};
    const next = { ...current, [setting]: Boolean(value) };
    await this.authStore.setValue(`chat-settings:${jid}`, next);
    this.settingsCache.set(jid, next);
  }

  async handleIncoming(message) {
    const jid = message?.key?.remoteJid;
    if (!jid || jid === "status@broadcast" || message.key.fromMe) return;

    const text = extractMessageText(message);
    const isGroup = jid.endsWith("@g.us");

    if (isGroup && text && containsLink(text) && await this.getChatSetting(jid, "antiLink")) {
      const metadata = await this.getGroupMetadata(jid);
      const author = message.key.participant ?? "";
      const botJid = this.socket?.user?.id ?? "";
      const botIsAdmin = participantIsAdmin(metadata, botJid);
      const senderIsAdmin = participantIsAdmin(metadata, author);
      if (botIsAdmin && !senderIsAdmin) {
        await this.socket.sendMessage(jid, { delete: message.key });
        this.record("group_link_removed");
        return;
      }
    }

    await this.commandHandler(message);
  }

  async handleGroupParticipants(event) {
    if (!event?.id || !Array.isArray(event.participants) || event.action !== "add") return;
    if (!await this.getChatSetting(event.id, "welcome")) return;
    const mentions = event.participants.filter((id) => typeof id === "string");
    if (!mentions.length || mentions.length > 10) return;
    const tagText = mentions.map((id) => `@${id.split("@")[0]}`).join(" ");
    await this.sendText(event.id, `Welcome to the group, ${tagText}! 👋`, { mentions });
    this.record("group_welcome");
  }

  async disconnect() {
    this.stopRequested = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.qrDataUrl = null;
    this.connectedNumber = null;
    this.startedAt = null;
    this.status = "disconnected";
    if (socket) {
      try { socket.end(new Error("Disconnected by owner")); } catch {}
    }
    this.record("manual_disconnect");
    return this.getStatus();
  }

  async resetSession() {
    await this.disconnect();
    if (!this.authStore) this.authStore = new SupabaseAuthStore();
    await this.authStore.clearAll();
    this.authStore = null;
    this.status = "disconnected";
    this.record("session_reset");
    return this.getStatus();
  }
}
