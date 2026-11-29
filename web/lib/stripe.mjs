// Talks to Stripe's REST API directly. A handful of calls are all this site needs, so
// there is no SDK to keep up to date.
//
// Stripe is also the only record of sales. There is no database: the site stores no
// customer emails, and the sale count for the price ladder comes from Stripe itself.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { LADDER, TEAM } from "./pricing.mjs";
import { promoState } from "./promo.mjs";

const API = "https://api.stripe.com/v1";
/** Marks every AgentSafe checkout, Personal and Team, in Stripe's metadata. */
export const SKU = "agentsafe-mac";
/** The `sku` inside a Team licence key. Personal keys keep `SKU`, as before. */
export const TEAM_LICENSE_SKU = "agentsafe-mac-team";

/**
 * Sales open only when there is a payment key and a build to download. Taking money for
 * an app nobody can install yet would be the wrong order.
 */
export function salesAreOpen() {
  return Boolean(process.env.STRIPE_SECRET_KEY && process.env.DOWNLOAD_URL);
}

/**
 * Team is sold once its Stripe product is configured. Setting `STRIPE_TEAM_PRODUCT_ID` is
 * the switch: the Team report needs AgentSafe 0.5, so it is set when that release is out.
 */
export function teamSalesOpen() {
  return salesAreOpen() && Boolean(process.env.STRIPE_TEAM_PRODUCT_ID);
}

async function call(path, { method = "GET", params, revalidate } = {}) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Stripe is not configured.");
  const body = params ? new URLSearchParams(params) : undefined;
  const url = method === "GET" && body ? `${API}${path}?${body}` : `${API}${path}`;
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: method === "POST" ? body : undefined,
    ...(revalidate === undefined ? { cache: "no-store" } : { next: { revalidate } }),
  });
  const json = await response.json();
  if (!response.ok) {
    const error = new Error(`Stripe ${path} failed: ${json?.error?.message ?? response.status}`);
    error.status = response.status;
    throw error;
  }
  return json;
}

// Refunds are read from the charge behind each session. A restricted key without read
// access to payment intents and charges is refused that, and Stripe could refuse the
// expansion for other reasons too. Whatever the reason, the request is made again without
// it, so sales are counted as before (refunds included) rather than checkout failing.
let chargeWarningLogged = false;
async function withCharges(path, params, expandPath, options) {
  try {
    return await call(path, { ...options, params: { ...params, "expand[]": expandPath } });
  } catch (error) {
    if (!chargeWarningLogged) {
      chargeWarningLogged = true;
      console.error("Stripe refused to expand charges, so refunds are not taken into account:", error?.message);
    }
    return call(path, { ...options, params });
  }
}

/** "team" for a Team checkout. Sessions from before Team existed carry no tier and are Personal. */
export function tierOf(session) {
  return session?.metadata?.tier === "team" ? "team" : "personal";
}

/** True when the charge behind a session was refunded in full. Needs the charge expanded. */
export function wasRefunded(session) {
  const charge = session?.payment_intent?.latest_charge;
  return Boolean(charge && typeof charge === "object" && charge.refunded === true);
}

/**
 * True for a completed AgentSafe checkout that took money. Only these move the price.
 *
 * A checkout made free by a licence code also reports `payment_status: "paid"`, so the
 * amount is what tells a sale from a free licence.
 */
export function isSale(session) {
  return session?.metadata?.sku === SKU && session.payment_status === "paid" && session.amount_total > 0;
}

/** A sale that moves the Personal ladder: Personal, paid, and not refunded. */
export function isLadderSale(session) {
  return isSale(session) && tierOf(session) === "personal" && !wasRefunded(session);
}

/**
 * How many Personal licences have been paid for and kept. Team sales and refunded sales
 * do not move the ladder. The ladder stops rising at 40 sales, so counting stops there.
 */
export async function countPaidSales({ revalidate } = {}) {
  // Past this many sales the price is at its cap, so counting further changes nothing.
  const enough = Math.ceil((LADDER.capCents - LADDER.startCents) / LADDER.stepCents) * LADDER.salesPerStep;
  let count = 0;
  let startingAfter;
  // Walk back through the account's sessions. If the Stripe account also sells other
  // things, AgentSafe sales may not be on the first page, and missing them would lower
  // the price. Twenty pages (2,000 sessions) is a generous bound for one request.
  for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
    const params = { status: "complete", limit: "100", ...(startingAfter ? { starting_after: startingAfter } : {}) };
    const page = await withCharges("/checkout/sessions", params, "data.payment_intent.latest_charge", { revalidate });
    count += page.data.filter(isLadderSale).length;
    if (count >= enough || !page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1].id;
  }
  return count;
}

/**
 * A Stripe Checkout for one licence of `tier` at `priceCents`. With `promotionCode` (the
 * id of a code `findPromotionCode` called valid) the discount is applied before the buyer
 * arrives, so Stripe shows the price, the 100% discount and a total of $0.00, and asks
 * for no card. Codes are for Personal licences only. Without one, the checkout is exactly
 * the paid one.
 *
 * `utmSource` (already cleaned by `cleanUtmSource`) is kept on the session, so sales can
 * be counted per post or link, and passed on to the thank-you page's address.
 *
 * @param {{ tier?: "personal" | "team", priceCents: number, origin: string, promotionCode?: string, utmSource?: string | null }} options
 */
export async function createCheckout({ tier = "personal", priceCents, origin, promotionCode, utmSource }) {
  const team = tier === "team";
  if (team && promotionCode) throw new Error("Licence codes are for Personal licences only.");
  const productId = team ? process.env.STRIPE_TEAM_PRODUCT_ID : process.env.STRIPE_PRODUCT_ID;
  const productName = team ? `AgentSafe Team licence, up to ${TEAM.seats} people` : "AgentSafe Personal licence, every Mac you own";
  const campaign = utmSource ? `&utm_source=${encodeURIComponent(utmSource)}` : "";
  return call("/checkout/sessions", {
    method: "POST",
    params: {
      ...(promotionCode ? { "discounts[0][promotion_code]": promotionCode, "metadata[promotion_code]": promotionCode } : {}),
      mode: "payment",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": String(priceCents),
      // Tax-inclusive: the buyer pays exactly the price shown on the page, and any VAT is
      // taken out of it. Consumer prices in the EU must be shown with VAT included.
      "line_items[0][price_data][tax_behavior]": "inclusive",
      ...(productId
        ? { "line_items[0][price_data][product]": productId }
        : { "line_items[0][price_data][product_data][name]": productName }),
      // Stripe Tax works out the VAT or sales tax from the buyer's location.
      ...(process.env.STRIPE_AUTOMATIC_TAX === "off" ? {} : { "automatic_tax[enabled]": "true" }),
      "metadata[sku]": SKU,
      "metadata[tier]": tier,
      "metadata[price_cents]": String(priceCents),
      ...(utmSource ? { "metadata[utm_source]": utmSource } : {}),
      success_url: `${origin}/thanks?session_id={CHECKOUT_SESSION_ID}${campaign}`,
      cancel_url: promotionCode ? `${origin}/redeem` : `${origin}/#pricing`,
    },
  });
}

/**
 * The session behind a thank-you link when it earned a licence: a completed AgentSafe
 * checkout that was paid for, or made free by a licence code. Otherwise null.
 *
 * `status === "complete"` matters for free checkouts. Their session id is visible in the
 * Stripe page's address, and a licence must not come out of one nobody submitted: the
 * code is only used up when the checkout completes.
 */
export async function licensedSession(sessionId) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId ?? "")) return null;
  try {
    const session = await withCharges(`/checkout/sessions/${sessionId}`, {}, "payment_intent.latest_charge", {});
    // A refunded purchase no longer shows its key. A key already copied keeps working:
    // licences are checked offline and cannot be withdrawn.
    const earned = session.status === "complete" && session.payment_status === "paid" && session.metadata?.sku === SKU && !wasRefunded(session);
    return earned ? session : null;
  } catch {
    return null;
  }
}

/**
 * Looks up a licence code someone typed (already normalised).
 *
 * @param {string} code
 * @returns {Promise<{state: "valid" | "used" | "expired" | "invalid", promo?: {id: string}}>}
 *   `promo` is the Stripe promotion code when `state` is "valid".
 */
export async function findPromotionCode(code) {
  // Stripe matches `code` without regard to case, and returns inactive (used or expired)
  // codes too, so the reason a code no longer works can be shown.
  const page = await call("/promotion_codes", { params: { code, limit: "10" } });
  const candidates = (page.data ?? []).filter((promo) => promo.metadata?.sku === SKU);
  const states = candidates.map((promo) => ({ promo, state: promoState(promo, SKU) }));
  const valid = states.find((s) => s.state === "valid");
  if (valid) return valid;
  // Report the most useful reason for a code that exists but no longer works.
  for (const reason of ["used", "expired"]) if (states.some((s) => s.state === reason)) return { state: reason };
  return { state: "invalid" };
}

/**
 * What goes inside the licence key for a session: its tier decides the `sku`, and a Team
 * key also states its seats. The app reads both offline.
 */
export function licensePayloadFor(session) {
  const team = tierOf(session) === "team";
  return {
    id: licenseIdFor(session.id),
    email: session.customer_details?.email ?? undefined,
    iat: session.created,
    sku: team ? TEAM_LICENSE_SKU : SKU,
    ...(team ? { seats: TEAM.seats } : {}),
  };
}

/** A stable licence id that does not reveal the Stripe session id. */
export function licenseIdFor(sessionId) {
  return `lic_${createHash("sha256").update(sessionId).digest("hex").slice(0, 16)}`;
}

/**
 * Checks that a webhook call really came from Stripe, and returns the event.
 *
 * Stripe signs `<timestamp>.<body>` with the endpoint's secret. Anyone can find the URL
 * of a webhook, so an unsigned or wrongly signed call is ignored, and so is one whose
 * timestamp is more than five minutes old (a recorded call being replayed).
 *
 * @returns the parsed event, or null when the call should not be trusted.
 */
export function verifyWebhook(rawBody, signatureHeader, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret || !signatureHeader) return null;
  const parts = String(signatureHeader).split(",").map((part) => part.trim().split("="));
  const timestamp = Number(parts.find(([name]) => name === "t")?.[1]);
  const candidates = parts.filter(([name]) => name === "v1").map(([, value]) => value);
  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > 300) return null;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"));
  const genuine = candidates.some((candidate) => {
    const given = Buffer.from(String(candidate));
    // Compared in constant time, so the response time reveals nothing about the signature.
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!genuine) return null;
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

/**
 * True for a paid AgentSafe checkout. The Stripe account also carries other products,
 * and a free licence-code checkout is not a sale, so neither moves the price.
 */
export function isAgentSafeSale(event) {
  const completed = event?.type === "checkout.session.completed" || event?.type === "checkout.session.async_payment_succeeded";
  return Boolean(completed && isSale(event?.data?.object));
}

/**
 * The analytics properties for a sale: its tier and the source it came from. Nothing
 * about the buyer.
 */
export function saleProperties(session) {
  return { tier: tierOf(session), utm_source: session?.metadata?.utm_source ?? "(none)" };
}
