import test from "node:test";
import assert from "node:assert/strict";
import { buildFunnel, eventsFromVercel } from "./funnel.mjs";
import { SKU } from "./stripe.mjs";

const session = (overrides = {}, metadata = {}) => ({
  id: "cs_x", status: "complete", payment_status: "paid", amount_total: 1900, ...overrides, metadata: { sku: SKU, ...metadata },
});

test("each source gets its views, downloads, checkouts and purchases", () => {
  const rows = buildFunnel({
    events: [
      { eventName: "page_viewed", source: "hn", count: 120 },
      { eventName: "download_clicked", source: "hn", count: 14 },
      { eventName: "page_viewed", source: "(none)", count: 30 },
      { eventName: "checkout_started", source: "hn", count: 99 }, // Stripe is trusted for checkouts instead
    ],
    sessions: [
      session({}, { utm_source: "hn" }),
      session({ payment_status: "unpaid", status: "expired" }, { utm_source: "hn" }),
      session({ amount_total: 9900 }, { utm_source: "reddit", tier: "team" }),
      session({}, {}),
    ],
  });
  const hn = rows.find((r) => r.source === "hn");
  assert.deepEqual(
    { views: hn.views, downloads: hn.downloads, checkouts: hn.checkouts, purchases: hn.purchases, revenueCents: hn.revenueCents },
    { views: 120, downloads: 14, checkouts: 2, purchases: 1, revenueCents: 1900 },
  );
  const reddit = rows.find((r) => r.source === "reddit");
  assert.equal(reddit.teamCheckouts, 1);
  assert.equal(reddit.teamPurchases, 1);
  assert.equal(reddit.revenueCents, 9900);
  const total = rows.at(-1);
  assert.equal(total.source, "total");
  assert.equal(total.purchases + total.teamPurchases, 3);
  assert.equal(total.revenueCents, 1900 + 9900 + 1900);
});

test("reviewer codes, refunds and other products are not sales", () => {
  const rows = buildFunnel({
    events: [],
    sessions: [
      session({ amount_total: 0 }, { promotion_code: "promo_1" }),
      session({ payment_intent: { latest_charge: { refunded: true } } }, { utm_source: "x" }),
      { ...session(), metadata: { sku: "something-else" } },
    ],
  });
  const total = rows.at(-1);
  assert.equal(total.checkouts, 1, "the code checkout and the other product are left out");
  assert.equal(total.purchases, 0);
  assert.equal(total.refunded, 1);
  assert.equal(total.revenueCents, 0);
});

test("event counts are preferred over unique visitors when both are given", () => {
  const [row] = eventsFromVercel({ data: [{ eventName: "page_viewed", "eventData/utm_source": "hn", visitors: 3, events: 9 }] });
  assert.equal(row.count, 9);
});

test("the row shape production returns counts events, not visitors", () => {
  // Copied from a real answer on 29 Nov 2026, with the counts changed so the two differ.
  const response = { version: 1, data: [{ eventName: "checkout_started", "eventData/utm_source": "selftest", visitors: 1, count: 3 }] };
  assert.deepEqual(eventsFromVercel(response), [{ eventName: "checkout_started", source: "selftest", count: 3 }]);
});

test("Vercel's event rows are read whatever the count field is called", () => {
  const events = eventsFromVercel({ data: [{ eventName: "page_viewed", "eventData/utm_source": "hn", events: 5 }, { eventName: "download_clicked", "eventData/utm_source": "", count: 2 }] });
  assert.deepEqual(events, [
    { eventName: "page_viewed", source: "hn", count: 5 },
    { eventName: "download_clicked", source: "(none)", count: 2 },
  ]);
});
