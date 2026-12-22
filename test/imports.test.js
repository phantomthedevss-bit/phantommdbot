import test from "node:test";
import assert from "node:assert/strict";

test("runtime dependencies and bot modules import", async () => {
  const baileys = await import("@whiskeysockets/baileys");
  assert.equal(typeof baileys.default, "function");
  assert.equal(typeof baileys.initAuthCreds, "function");
  assert.equal(typeof baileys.makeCacheableSignalKeyStore, "function");
  await import("../src/services/auth-store.js");
  await import("../src/services/whatsapp.js");
});
