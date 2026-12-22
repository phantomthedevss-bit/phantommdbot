import test from "node:test";
import assert from "node:assert/strict";
import { decryptText, encryptText, parseEncryptionKey } from "../src/security/crypto.js";
import { parseArithmetic } from "../src/commands.js";

const key = Buffer.alloc(32, 7);

test("AES-256-GCM round-trip", () => {
  const encrypted = encryptText("phantom-session-state", key);
  assert.notEqual(encrypted, "phantom-session-state");
  assert.equal(decryptText(encrypted, key), "phantom-session-state");
});

test("AES-256-GCM rejects tampering", () => {
  const encrypted = encryptText("secret", key);
  const [iv, tag, body] = encrypted.split(".");
  const altered = `${iv}.${tag}.${body.slice(0, -2)}aa`;
  assert.throws(() => decryptText(altered, key));
});

test("encryption key validation", () => {
  assert.equal(parseEncryptionKey("ab".repeat(32)).length, 32);
  assert.throws(() => parseEncryptionKey("too-short"));
});

test("calculator supports arithmetic without eval", () => {
  assert.equal(parseArithmetic("12*(4+3)"), "84");
  assert.equal(parseArithmetic("2^3^2"), "512");
  assert.throws(() => parseArithmetic("process.exit()"));
  assert.throws(() => parseArithmetic("1/0"));
});
