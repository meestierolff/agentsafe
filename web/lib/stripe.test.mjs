import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { SKU, TEAM_LICENSE_SKU, countPaidSales, createCheckout, findPromotionCode, isAgentSafeSale, isLadderSale, licensePayloadFor, licensedSession, saleProperties, salesAreOpen, tierOf, verifyWebhook } from "./stripe.mjs";

// Replaces the network with canned Stripe pages for one test.
function withStripePages(pages, run) {
  const original = globalThis.fetch;
  const previousKey = process.env.STRIPE_SECRET_KEY;
  const requested = [];
  process.env.STRIPE_SECRET_KEY = "test-key-not-real";
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    const page = pages[Math.min(requested.length - 1, pages.length - 1)];
    return { ok: true, status: 200, json: async () => page };
  };
  return run(requested).finally(() => {
    globalThis.fetch = original;
    if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousKey;
  });
}

const session = (id, overrides = {}) => ({ id, status: "complete", payment_status: "paid", amount_total: 1900, metadata: { sku: SKU }, ...overrides });
// What Stripe reported in test mode for a checkout a 100%-off licence code made free:
// "paid", like a sale, with nothing charged.
const free = (id, overrides = {}) =>
  session(id, { amount_subtotal: 1900, amount_total: 0, discounts: [{ coupon: null, promotion_code: "promo_1" }], metadata: { sku: SKU, promotion_code: "promo_1" }, ...overrides });
const otherProduct = (n) => Array.from({ length: n }, (_, i) => session(`cs_other_${i}`, { metadata: { sku: "something-else" } }));

test("only paid AgentSafe sessions count as sales", async () => {
  const page = {
    has_more: false,
    data: [session("cs_1"), session("cs_2"), session("cs_3", { payment_status: "unpaid" }), ...otherProduct(4), session("cs_4", { metadata: {} })],
  };
  await withStripePages([page], async () => assert.equal(await countPaidSales(), 2));
});

test("sales are still found when another product fills the first page", async () => {
  // On a Stripe account shared with other products, AgentSafe sales may not be among the
  // latest 100 sessions. Missing them would push the price back down.
  const first = { has_more: true, data: otherProduct(100) };
  const second = { has_more: false, data: [...Array.from({ length: 7 }, (_, i) => session(`cs_as_${i}`)), ...otherProduct(10)] };
  await withStripePages([first, second], async (requested) => {
    assert.equal(await countPaidSales(), 7);
    assert.equal(requested.length, 2);
    assert.match(requested[1], /starting_after=cs_other_99/);
  });
});

test("counting stops once the price can no longer change", async () => {
  const full = { has_more: true, data: Array.from({ length: 100 }, (_, i) => session(`cs_as_${i}`)) };
  await withStripePages([full, full, full], async (requested) => {
    assert.ok((await countPaidSales()) >= 40);
    assert.equal(requested.length, 1, "40 sales already put the price at its cap");
  });
});

const team = (id, overrides = {}) => session(id, { amount_total: 9900, metadata: { sku: SKU, tier: "team" }, ...overrides });
const refunded = (id, overrides = {}) => session(id, { payment_intent: { id: "pi_1", latest_charge: { id: "ch_1", refunded: true } }, ...overrides });

test("Team sales do not move the Personal ladder", async () => {
  const page = { has_more: false, data: [session("cs_p1"), team("cs_t1"), team("cs_t2"), session("cs_p2", { metadata: { sku: SKU, tier: "personal" } })] };
  await withStripePages([page], async () => assert.equal(await countPaidSales(), 2));
});

test("a refunded sale does not count, so the price can come back down", async () => {
  const page = {
    has_more: false,
    data: [session("cs_kept", { payment_intent: { id: "pi_2", latest_charge: { id: "ch_2", refunded: false } } }), refunded("cs_back"), session("cs_old")],
  };
  await withStripePages([page], async (requested) => {
    assert.equal(await countPaidSales(), 2);
    assert.match(decodeURIComponent(requested[0]), /expand\[\]=data\.payment_intent\.latest_charge/);
  });
});

test("a key that cannot read charges still counts sales and still shows licences", async () => {
  // Production uses a restricted key. If Stripe refuses the charge expansion, checkout and
  // the thank-you page must keep working, counting as before.
  const original = globalThis.fetch;
  const previousKey = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = "rk_test_restricted";
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(decodeURIComponent(String(url)));
    if (String(url).includes("expand")) return { ok: false, status: 403, json: async () => ({ error: { message: "This API key does not have the required permissions." } }) };
    if (String(url).includes("/checkout/sessions/cs_")) return { ok: true, status: 200, json: async () => session("cs_paid") };
    return { ok: true, status: 200, json: async () => ({ has_more: false, data: [session("cs_1"), session("cs_2")] }) };
  };
  try {
    assert.equal(await countPaidSales(), 2);
    assert.equal((await licensedSession("cs_paid"))?.id, "cs_paid");
    assert.equal(requested.filter((u) => u.includes("expand")).length, 2, "each tried with the expansion first");
    assert.equal(requested.filter((u) => !u.includes("expand")).length, 2, "and again without it");
  } finally {
    globalThis.fetch = original;
    if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = previousKey;
  }
});

test("sessions from before Team existed are Personal", () => {
  assert.equal(tierOf(session("cs_old")), "personal");
  assert.equal(tierOf(team("cs_t")), "team");
  assert.equal(tierOf(session("cs_odd", { metadata: { sku: SKU, tier: "TEAM" } })), "personal");
  assert.equal(isLadderSale(session("cs_old")), true);
  assert.equal(isLadderSale(team("cs_t")), false);
});

test("free licence-code checkouts do not count as sales, so they never raise the price", async () => {
  const page = { has_more: false, data: [session("cs_paid_1"), free("cs_free_1"), free("cs_free_2"), session("cs_paid_2", { amount_total: 199 })] };
  await withStripePages([page], async () => assert.equal(await countPaidSales(), 2));
});

test("a thank-you link with a malformed id never reaches Stripe", async () => {
  await withStripePages([{}], async (requested) => {
    assert.equal(await licensedSession("../../v1/customers"), null);
    assert.equal(await licensedSession(undefined), null);
    assert.equal(requested.length, 0);
  });
});

test("a paid checkout and a completed free checkout both earn the licence", async () => {
  await withStripePages([session("cs_paid")], async () => assert.equal((await licensedSession("cs_paid"))?.id, "cs_paid"));
  await withStripePages([free("cs_free")], async () => assert.equal((await licensedSession("cs_free"))?.id, "cs_free"));
});

test("a free checkout nobody submitted earns nothing, so a code cannot be skipped past", async () => {
  // Its id is in the Stripe page's address. Opening the thank-you link with it must not
  // show a licence while the code is still unused.
  const opened = free("cs_open", { status: "open", payment_status: "unpaid" });
  await withStripePages([opened], async () => assert.equal(await licensedSession("cs_open"), null));
  // Even if Stripe ever reported an open session as paid, it is not complete.
  await withStripePages([{ ...opened, payment_status: "paid" }], async () => assert.equal(await licensedSession("cs_open"), null));
});

test("a refunded purchase no longer shows its licence", async () => {
  await withStripePages([refunded("cs_refunded")], async (requested) => {
    assert.equal(await licensedSession("cs_refunded"), null);
    assert.match(decodeURIComponent(requested[0]), /expand\[\]=payment_intent\.latest_charge/);
  });
  await withStripePages([team("cs_team")], async () => assert.equal((await licensedSession("cs_team"))?.id, "cs_team"));
});

test("a Team key says Team and its seats; a Personal key is unchanged", () => {
  const personal = licensePayloadFor(session("cs_p", { created: 1795000000, customer_details: { email: "a@example.com" } }));
  assert.deepEqual(Object.keys(personal).sort(), ["email", "iat", "id", "sku"]);
  assert.equal(personal.sku, SKU);
  const teamKey = licensePayloadFor(team("cs_t", { created: 1795000000 }));
  assert.equal(teamKey.sku, TEAM_LICENSE_SKU);
  assert.equal(teamKey.seats, 5);
  assert.notEqual(teamKey.id, personal.id);
  assert.ok(!JSON.stringify(teamKey).includes("cs_t"), "the licence never carries the session id");
});

test("sale analytics carry the tier and source, never the buyer", () => {
  const props = saleProperties(team("cs_t", { customer_details: { email: "buyer@example.com" }, metadata: { sku: SKU, tier: "team", utm_source: "hn" } }));
  assert.deepEqual(props, { tier: "team", utm_source: "hn" });
  assert.deepEqual(saleProperties(session("cs_p")), { tier: "personal", utm_source: "(none)" });
});

test("another product's checkout earns no AgentSafe licence", async () => {
  await withStripePages([session("cs_x", { metadata: { sku: "something-else" } })], async () => assert.equal(await licensedSession("cs_x"), null));
  await withStripePages([session("cs_y", { status: "expired", payment_status: "unpaid" })], async () => assert.equal(await licensedSession("cs_y"), null));
});

// ── Licence codes ──────────────────────────────────────────────────

const promo = (overrides = {}) => ({ id: "promo_1", code: "AGENTSAFE-ABCD-EFGH", active: true, max_redemptions: 1, times_redeemed: 0, expires_at: null, metadata: { sku: SKU }, ...overrides });

test("a valid code is found with a case-insensitive Stripe lookup", async () => {
  await withStripePages([{ data: [promo()] }], async (requested) => {
    const found = await findPromotionCode("AGENTSAFE-ABCD-EFGH");
    assert.equal(found.state, "valid");
    assert.equal(found.promo.id, "promo_1");
    assert.match(requested[0], /\/v1\/promotion_codes\?code=AGENTSAFE-ABCD-EFGH&limit=10$/);
  });
});

test("used, expired and unknown codes are told apart", async () => {
  const past = Math.floor(Date.now() / 1000) - 60;
  const cases = [
    [[promo({ active: false, times_redeemed: 1 })], "used"],
    [[promo({ active: false, expires_at: past })], "expired"],
    [[], "invalid"],
    [[promo({ active: false })], "invalid"],
  ];
  for (const [data, expected] of cases) {
    await withStripePages([{ data }], async () => assert.equal((await findPromotionCode("AGENTSAFE-ABCD-EFGH")).state, expected));
  }
});

test("another product's code with the same text does not unlock AgentSafe", async () => {
  await withStripePages([{ data: [promo({ metadata: {} }), promo({ metadata: { sku: "something-else" } })] }], async () => {
    assert.equal((await findPromotionCode("AGENTSAFE-ABCD-EFGH")).state, "invalid");
  });
});

test("a fresh code is preferred over an old used-up one with the same text", async () => {
  // Stripe allows re-creating a code once the old one is inactive.
  await withStripePages([{ data: [promo({ id: "promo_old", active: false, times_redeemed: 1 }), promo({ id: "promo_new" })] }], async () => {
    const found = await findPromotionCode("AGENTSAFE-ABCD-EFGH");
    assert.equal(found.state, "valid");
    assert.equal(found.promo.id, "promo_new");
  });
});

// ── Webhook signatures ─────────────────────────────────────────────

const secret = "whsec_" + "test_only_not_a_real_secret";
const sign = (body, timestamp, key = secret) => `t=${timestamp},v1=${createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex")}`;
const now = 1_800_000_000;
const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_1", payment_status: "paid", metadata: { sku: SKU } } } });

test("an event signed by Stripe is accepted", () => {
  assert.equal(verifyWebhook(body, sign(body, now), secret, now)?.id, "evt_1");
});

test("a changed body, a wrong secret or a missing header is rejected", () => {
  assert.equal(verifyWebhook(body.replace("cs_1", "cs_2"), sign(body, now), secret, now), null);
  assert.equal(verifyWebhook(body, sign(body, now, "whsec_" + "someone_elses"), secret, now), null);
  assert.equal(verifyWebhook(body, "", secret, now), null);
  assert.equal(verifyWebhook(body, null, secret, now), null);
  assert.equal(verifyWebhook(body, sign(body, now), "", now), null, "no secret configured means nothing verifies");
});

test("an old event cannot be replayed", () => {
  assert.equal(verifyWebhook(body, sign(body, now - 3600), secret, now), null);
});

test("a paid checkout refreshes the price; a free licence-code checkout does not", () => {
  const event = (object) => ({ type: "checkout.session.completed", data: { object } });
  assert.equal(isAgentSafeSale(event(session("cs_1"))), true);
  assert.equal(isAgentSafeSale(event(free("cs_2"))), false);
  assert.equal(isAgentSafeSale(event(session("cs_3", { metadata: { sku: "something-else" } }))), false);
});

test("a second signature in the header is accepted during a secret rollover", () => {
  const header = `t=${now},v1=${"0".repeat(64)},v1=${sign(body, now).split("v1=")[1]}`;
  assert.equal(verifyWebhook(body, header, secret, now)?.id, "evt_1");
});

// ── Checkout ───────────────────────────────────────────────────────

test("checkout charges the given price, tax included, for the AgentSafe product", async () => {
  const original = globalThis.fetch;
  const saved = { key: process.env.STRIPE_SECRET_KEY, product: process.env.STRIPE_PRODUCT_ID, team: process.env.STRIPE_TEAM_PRODUCT_ID };
  process.env.STRIPE_SECRET_KEY = "test-key-not-real";
  process.env.STRIPE_PRODUCT_ID = "agentsafe_mac_lifetime";
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = new URLSearchParams(String(init.body));
    return { ok: true, status: 200, json: async () => ({ url: "https://checkout.stripe.test/c/pay" }) };
  };
  try {
    await createCheckout({ priceCents: 1900, origin: "https://safeagent.live" });
    assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "1900");
    assert.equal(sent.get("line_items[0][price_data][currency]"), "usd");
    assert.equal(sent.get("line_items[0][price_data][product]"), "agentsafe_mac_lifetime");
    assert.equal(sent.get("line_items[0][price_data][tax_behavior]"), "inclusive", "the page says $19, so the buyer pays $19");
    assert.equal(sent.get("automatic_tax[enabled]"), "true");
    assert.equal(sent.get("metadata[sku]"), SKU);
    assert.equal(sent.get("metadata[tier]"), "personal");
    assert.equal(sent.get("metadata[utm_source]"), null, "no tag, no source");
    assert.equal(sent.get("success_url"), "https://safeagent.live/thanks?session_id={CHECKOUT_SESSION_ID}");
    assert.equal(sent.get("cancel_url"), "https://safeagent.live/#pricing");
    assert.equal(sent.get("discounts[0][promotion_code]"), null, "a paid checkout carries no discount");
    assert.equal(sent.get("allow_promotion_codes"), null, "and offers no code field on Stripe's page");
    const paidParams = [...sent.keys()].sort();

    // With a licence code: the same checkout, the same price shown, plus the discount.
    await createCheckout({ priceCents: 1900, origin: "https://safeagent.live", promotionCode: "promo_123" });
    assert.equal(sent.get("discounts[0][promotion_code]"), "promo_123");
    assert.equal(sent.get("metadata[promotion_code]"), "promo_123");
    assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "1900", "Stripe shows the full price, then the discount");
    assert.equal(sent.get("automatic_tax[enabled]"), "true");
    assert.equal(sent.get("cancel_url"), "https://safeagent.live/redeem");
    assert.deepEqual(
      [...sent.keys()].filter((key) => !paidParams.includes(key)).sort(),
      ["discounts[0][promotion_code]", "metadata[promotion_code]"],
      "the code adds the discount and nothing else",
    );

    // Team: its own product, its own tier, the source carried through.
    process.env.STRIPE_TEAM_PRODUCT_ID = "agentsafe_mac_team";
    await createCheckout({ tier: "team", priceCents: 9900, origin: "https://safeagent.live", utmSource: "hn" });
    assert.equal(sent.get("line_items[0][price_data][product]"), "agentsafe_mac_team");
    assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "9900");
    assert.equal(sent.get("line_items[0][price_data][tax_behavior]"), "inclusive");
    assert.equal(sent.get("metadata[tier]"), "team");
    assert.equal(sent.get("metadata[sku]"), SKU);
    assert.equal(sent.get("metadata[utm_source]"), "hn");
    assert.equal(sent.get("success_url"), "https://safeagent.live/thanks?session_id={CHECKOUT_SESSION_ID}&utm_source=hn");
    await assert.rejects(createCheckout({ tier: "team", priceCents: 9900, origin: "https://safeagent.live", promotionCode: "promo_1" }), /Personal licences only/);
  } finally {
    globalThis.fetch = original;
    for (const [name, value] of [["STRIPE_SECRET_KEY", saved.key], ["STRIPE_PRODUCT_ID", saved.product], ["STRIPE_TEAM_PRODUCT_ID", saved.team]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("sales stay closed until there is both a payment key and something to download", () => {
  const saved = { key: process.env.STRIPE_SECRET_KEY, url: process.env.DOWNLOAD_URL };
  try {
    delete process.env.STRIPE_SECRET_KEY; delete process.env.DOWNLOAD_URL;
    assert.equal(salesAreOpen(), false);
    process.env.STRIPE_SECRET_KEY = "test-key-not-real";
    assert.equal(salesAreOpen(), false, "nobody should pay for an app they cannot download yet");
    process.env.DOWNLOAD_URL = "https://example.org/AgentSafe.dmg";
    assert.equal(salesAreOpen(), true);
  } finally {
    for (const [name, value] of [["STRIPE_SECRET_KEY", saved.key], ["DOWNLOAD_URL", saved.url]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
