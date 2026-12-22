import test from "node:test";
import assert from "node:assert/strict";

test("runtime dependencies and multi-session modules import", async () => {
  const baileys = await import("@whiskeysockets/baileys");
  assert.equal(typeof baileys.default, "function");
  assert.equal(typeof baileys.initAuthCreds, "function");
  assert.equal(typeof baileys.makeCacheableSignalKeyStore, "function");
  await import("../src/services/auth-store.js");
  await import("../src/services/database.js");
  await import("../src/services/session-manager.js");
  await import("../src/services/whatsapp.js");
  await import("../src/server.js").then(async () => {
    // The server module listens on a port; CI runs the test process in isolation.
  });
});
