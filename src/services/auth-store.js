import { createClient } from "@supabase/supabase-js";
import {
  BufferJSON,
  initAuthCreds,
  makeCacheableSignalKeyStore,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { decryptText, encryptText, parseEncryptionKey } from "../security/crypto.js";

const TABLE = "phantom_bot_auth_state";
const logger = pino({ level: "silent" });

export class SupabaseAuthStore {
  constructor(sessionId, client = null) {
    if (!sessionId) throw new Error("A session ID is required for isolated auth storage.");
    this.sessionId = sessionId;
    const { SUPABASE_URL, SUPABASE_SECRET_KEY, SESSION_ENCRYPTION_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !SESSION_ENCRYPTION_KEY) {
      throw new Error("Supabase is not configured. Add SUPABASE_URL, SUPABASE_SECRET_KEY and SESSION_ENCRYPTION_KEY.");
    }

    this.key = parseEncryptionKey(SESSION_ENCRYPTION_KEY);
    this.client = client ?? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { headers: { "X-Client-Info": "phantom-mdbot/1.0.0" } },
    });

    const rawKeys = {
      get: async (type, ids) => {
        if (!ids.length) return {};
        const names = ids.map((id) => `auth:key:${type}:${id}`);
        const { data, error } = await this.client
          .from(TABLE)
          .select("key,ciphertext")
          .eq("session_id", this.sessionId)
          .in("key", names);
        if (error) throw new Error(`Could not read encrypted auth keys: ${error.message}`);

        const byName = new Map((data ?? []).map((row) => [row.key, row.ciphertext]));
        const result = {};
        for (const id of ids) {
          const ciphertext = byName.get(`auth:key:${type}:${id}`);
          if (ciphertext) result[id] = this.decode(ciphertext);
        }
        return result;
      },
      set: async (updates) => {
        for (const [type, values] of Object.entries(updates)) {
          const writes = [];
          const deletes = [];
          for (const [id, value] of Object.entries(values ?? {})) {
            const key = `auth:key:${type}:${id}`;
            if (value == null) {
              deletes.push(key);
            } else {
              writes.push({
                session_id: this.sessionId,
                key,
                ciphertext: this.encode(value),
                updated_at: new Date().toISOString(),
              });
            }
          }

          if (writes.length) {
            const { error } = await this.client
              .from(TABLE)
              .upsert(writes, { onConflict: "session_id,key" });
            if (error) throw new Error(`Could not save encrypted auth keys: ${error.message}`);
          }

          if (deletes.length) {
            const { error } = await this.client
              .from(TABLE)
              .delete()
              .eq("session_id", this.sessionId)
              .in("key", deletes);
            if (error) throw new Error(`Could not delete encrypted auth keys: ${error.message}`);
          }
        }
      },
      clear: async () => this.clearAuth(),
    };

    this.keys = makeCacheableSignalKeyStore(rawKeys, logger);
  }

  encode(value) {
    return encryptText(JSON.stringify(value, BufferJSON.replacer), this.key);
  }

  decode(ciphertext) {
    return JSON.parse(decryptText(ciphertext, this.key), BufferJSON.reviver);
  }

  async getValue(key) {
    const { data, error } = await this.client
      .from(TABLE)
      .select("ciphertext")
      .eq("session_id", this.sessionId)
      .eq("key", key)
      .maybeSingle();
    if (error) throw new Error(`Could not read encrypted session state: ${error.message}`);
    return data?.ciphertext ? this.decode(data.ciphertext) : null;
  }

  async setValue(key, value) {
    if (value == null) {
      const { error } = await this.client
        .from(TABLE)
        .delete()
        .eq("session_id", this.sessionId)
        .eq("key", key);
      if (error) throw new Error(`Could not delete encrypted session state: ${error.message}`);
      return;
    }
    const { error } = await this.client.from(TABLE).upsert({
      session_id: this.sessionId,
      key,
      ciphertext: this.encode(value),
      updated_at: new Date().toISOString(),
    }, { onConflict: "session_id,key" });
    if (error) throw new Error(`Could not save encrypted session state: ${error.message}`);
  }

  async init() {
    const stored = await this.getValue("auth:creds");
    const creds = stored ?? initAuthCreds();
    this.state = { creds, keys: this.keys };
    if (!stored) await this.saveCreds();
    return this.state;
  }

  async saveCreds() {
    if (this.state?.creds) await this.setValue("auth:creds", this.state.creds);
  }

  async clearAuth() {
    const { error } = await this.client
      .from(TABLE)
      .delete()
      .eq("session_id", this.sessionId);
    if (error) throw new Error(`Could not clear this session's encrypted state: ${error.message}`);
  }
}
