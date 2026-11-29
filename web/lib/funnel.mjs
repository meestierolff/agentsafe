// The funnel per source: visits, downloads, checkouts, purchases.
//
// Two records are combined. Vercel Web Analytics has the browser-side events (page views
// tagged with their source, download clicks). Stripe has the checkouts and the sales, and
// is the one to trust for money: an analytics event can be blocked by a browser extension,
// a Stripe session cannot.

import { NO_SOURCE } from "./campaign.mjs";
import { SKU, isSale, tierOf, wasRefunded } from "./stripe.mjs";

const blank = () => ({ views: 0, downloads: 0, checkouts: 0, teamCheckouts: 0, purchases: 0, teamPurchases: 0, refunded: 0, revenueCents: 0 });

/**
 * @param {{ sessions: any[], events: { eventName: string, source: string, count: number }[] }} input
 *   `sessions`: Stripe Checkout sessions (any product; others are ignored).
 *   `events`: Vercel custom event counts by name and `utm_source`.
 * @returns {{ source: string, views: number, downloads: number, checkouts: number, teamCheckouts: number, purchases: number, teamPurchases: number, refunded: number, revenueCents: number }[]}
 *   one row per source, most purchases first, with a "total" row last.
 */
export function buildFunnel({ sessions, events }) {
  const rows = new Map();
  const row = (source) => {
    const key = source || NO_SOURCE;
    if (!rows.has(key)) rows.set(key, { source: key, ...blank() });
    return rows.get(key);
  };

  for (const { eventName, source, count } of events) {
    if (eventName === "page_viewed") row(source).views += count;
    if (eventName === "download_clicked") row(source).downloads += count;
  }

  for (const session of sessions) {
    if (session?.metadata?.sku !== SKU) continue;
    // A free licence-code checkout is a reviewer, not a buyer.
    if (session.metadata?.promotion_code) continue;
    const r = row(session.metadata?.utm_source);
    const team = tierOf(session) === "team";
    if (team) r.teamCheckouts++; else r.checkouts++;
    if (!isSale(session)) continue;
    if (wasRefunded(session)) { r.refunded++; continue; }
    if (team) r.teamPurchases++; else r.purchases++;
    r.revenueCents += session.amount_total;
  }

  const list = [...rows.values()].sort(
    (a, b) => b.purchases + b.teamPurchases - (a.purchases + a.teamPurchases) || b.views - a.views || a.source.localeCompare(b.source),
  );
  const total = list.reduce((sum, r) => {
    for (const key of Object.keys(blank())) sum[key] += r[key];
    return sum;
  }, { source: "total", ...blank() });
  return [...list, total];
}

// Vercel's event rows name their count field in a way that is not documented here; the
// visits endpoint answers with both `visitors` and `pageviews`. Events are what is wanted,
// so these names are tried in this order, and unique visitors only as a last resort.
const COUNT_FIELDS = ["events", "count", "total", "pageviews", "visitors"];

/**
 * Reads Vercel's answer to `events/aggregate?by=eventName&by=eventData/utm_source`.
 * Rows look like `{ eventName, "eventData/utm_source": "hn", <count field> }`.
 * Not yet checked against a real non-empty answer: the first live run should confirm it.
 */
export function eventsFromVercel(response) {
  return (response?.data ?? []).map((item) => {
    const field = COUNT_FIELDS.find((name) => typeof item[name] === "number")
      ?? Object.keys(item).find((key) => key !== "eventName" && typeof item[key] === "number");
    return { eventName: item.eventName, source: item["eventData/utm_source"] || NO_SOURCE, count: field ? item[field] : 0 };
  });
}
