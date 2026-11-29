// Analytics events sent from the server: checkouts started and purchases completed.
//
// These happen as the visitor leaves for Stripe or while nobody is on the page (the
// Stripe webhook), so a browser-side event could be lost. Each event carries at most two
// properties, the plan limit, and never anything about the buyer: no email, no session id.

import { track } from "@vercel/analytics/server";

export const EVENTS = /** @type {const} */ ({
  download: "download_clicked",
  checkout: "checkout_started",
  teamCheckout: "team_checkout_started",
  purchase: "purchase_completed",
  view: "page_viewed",
});

const SITE = process.env.SITE_URL ?? "https://safeagent.live";

/**
 * Sends one event. A failure is logged and swallowed: analytics must never break a sale.
 *
 * @param {string} name one of EVENTS
 * @param {Record<string, string>} properties at most two
 * @param {Headers} headers the request's, for Vercel's visitor and country counts
 */
export async function trackServer(name, properties, headers) {
  // The library posts to the deployment's own address, which this project's deployment
  // protection blocks for anyone without a Vercel login. The public domain is open.
  if (process.env.VERCEL_ENV === "production" && !process.env.VERCEL_WEB_ANALYTICS_ENDPOINT) {
    process.env.VERCEL_WEB_ANALYTICS_ENDPOINT = new URL("/_vercel/insights/event", SITE).toString();
  }
  try {
    await track(name, properties, { headers });
  } catch (error) {
    console.error("analytics event failed", name, error instanceof Error ? error.message : error);
  }
}
