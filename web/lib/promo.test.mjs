import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROMO_ALPHABET, generatePromoCode, normalizePromoCode, promoState } from "./promo.mjs";
import { signLicense, verifyLicense } from "./license.mjs";
import { SKU, licenseIdFor } from "./stripe.mjs";

test("codes look like AGENTSAFE-XXXX-XXXX and use only unambiguous characters", () => {
  for (let i = 0; i < 500; i++) {
    const code = generatePromoCode();
    assert.match(code, /^AGENTSAFE-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    for (const character of code.slice(10).replace("-", "")) assert.ok(PROMO_ALPHABET.includes(character));
  }
  assert.equal(PROMO_ALPHABET.length, 31);
  assert.doesNotMatch(PROMO_ALPHABET, /[01OIL]/);
});

test("codes do not repeat", () => {
  const codes = new Set(Array.from({ length: 5000 }, generatePromoCode));
  assert.equal(codes.size, 5000);
});

test("every character position is used, so the randomness is not stuck", () => {
  const seen = Array.from({ length: 8 }, () => new Set());
  for (let i = 0; i < 2000; i++) {
    [...generatePromoCode().slice(10).replace("-", "")].forEach((character, position) => seen[position].add(character));
  }
  for (const set of seen) assert.equal(set.size, PROMO_ALPHABET.length);
});

test("what people type is forgiven for case, spaces and missing dashes", () => {
  for (const typed of ["AGENTSAFE-ABCD-EFGH", "agentsafe-abcd-efgh", "  AgentSafe-ABCD-efgh \n", "AGENTSAFEABCDEFGH", "agentsafe abcd efgh"]) {
    assert.equal(normalizePromoCode(typed), "AGENTSAFE-ABCD-EFGH", typed);
  }
});

test("anything that cannot be a code is refused before it reaches Stripe", () => {
  for (const typed of ["", null, undefined, "AGENTSAFE-ABC-EFGH", "AGENTSAFE-ABCD-EFGH-X", "OTHER-ABCD-EFGH", "AGENTSAFE-AB$D-EFGH", "x".repeat(5000)]) {
    assert.equal(normalizePromoCode(typed), null, String(typed));
  }
});

test("a code's Stripe record decides whether it can be redeemed", () => {
  const now = 1_800_000_000;
  const record = (overrides) => ({ active: true, max_redemptions: 1, times_redeemed: 0, expires_at: null, metadata: { sku: SKU }, ...overrides });
  assert.equal(promoState(record({}), SKU, now), "valid");
  assert.equal(promoState(record({ expires_at: now + 60 }), SKU, now), "valid");
  assert.equal(promoState(record({ times_redeemed: 1, active: false }), SKU, now), "used");
  assert.equal(promoState(record({ expires_at: now }), SKU, now), "expired");
  assert.equal(promoState(record({ expires_at: now - 1, active: false }), SKU, now), "expired");
  assert.equal(promoState(record({ active: false }), SKU, now), "invalid", "disabled by hand");
  assert.equal(promoState(record({ metadata: {} }), SKU, now), "invalid", "not an AgentSafe code");
  assert.equal(promoState(record({ metadata: { sku: "something-else" } }), SKU, now), "invalid");
  assert.equal(promoState(null, SKU, now), "invalid");
});

test("a licence from a free checkout is the same licence a buyer gets, and verifies", () => {
  // Signed with the shared TEST key, exactly as the thanks page signs any completed session.
  const vector = JSON.parse(readFileSync(new URL("../../shared/license-test-vector.json", import.meta.url), "utf8"));
  const seed = Buffer.from(vector.seedHex, "hex").toString("base64");
  const payload = { id: licenseIdFor("cs_test_free_checkout"), email: "reviewer@example.com", iat: 1_800_000_000, sku: SKU };
  const licence = signLicense(payload, seed);
  assert.deepEqual(Object.keys(payload), Object.keys(vector.payload), "no extra or missing fields: the app sees an ordinary licence");
  assert.deepEqual(verifyLicense(licence, vector.publicKeyBase64), payload);
});
