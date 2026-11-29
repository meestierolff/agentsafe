// Free licence codes: `AGENTSAFE-XXXX-XXXX`, each good for one free Personal licence.
//
// A code is a Stripe promotion code on a 100%-off coupon that only applies to the
// AgentSafe product. Stripe holds every code and its redemption count, so there is still
// no database: a code is used up when the free Stripe checkout it opened completes, and
// Stripe refuses a second completion even if two people open checkouts at the same time.
//
// This file has no network access. It makes codes, reads what people type, and decides
// what a code's Stripe record means.

import { randomInt } from "node:crypto";

export const PROMO_PREFIX = "AGENTSAFE";
// No 0/O, 1/I/L: a code read off a screen or out of an email cannot be mistyped that way.
export const PROMO_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
// The coupon behind every code. A fixed id lets the admin script find it again.
export const PROMO_COUPON_ID = "agentsafe_free_licence";

function group() {
  let out = "";
  // randomInt draws from the system CSPRNG without modulo bias.
  for (let i = 0; i < 4; i++) out += PROMO_ALPHABET[randomInt(PROMO_ALPHABET.length)];
  return out;
}

/** A new random code. 31^8 ≈ 8.5e11 possibilities, so codes cannot be guessed. */
export function generatePromoCode() {
  return `${PROMO_PREFIX}-${group()}-${group()}`;
}

/**
 * What someone typed, as a code, or null when it cannot be one. Case, spaces and missing
 * dashes are forgiven, so "agentsafe abcd efgh" works. Anything else never reaches Stripe.
 */
export function normalizePromoCode(input) {
  const compact = String(input ?? "").toUpperCase().replace(/\s+/g, "");
  const match = /^AGENTSAFE-?([A-Z0-9]{4})-?([A-Z0-9]{4})$/.exec(compact);
  return match ? `${PROMO_PREFIX}-${match[1]}-${match[2]}` : null;
}

/**
 * What a Stripe promotion code record means for someone trying to redeem it.
 *
 * @returns "valid" | "used" | "expired" | "invalid"
 */
export function promoState(promo, sku, nowSeconds = Math.floor(Date.now() / 1000)) {
  // Only codes made for AgentSafe count. The Stripe account sells other products, whose
  // codes must not unlock AgentSafe even if someone types one in.
  if (!promo || promo.metadata?.sku !== sku) return "invalid";
  if (promo.max_redemptions && promo.times_redeemed >= promo.max_redemptions) return "used";
  if (promo.expires_at && promo.expires_at <= nowSeconds) return "expired";
  return promo.active ? "valid" : "invalid";
}
