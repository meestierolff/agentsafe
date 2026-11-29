"use client";

import { track, type BeforeSendEvent } from "@vercel/analytics";
import { useEffect, type ReactNode } from "react";
import { NO_SOURCE, cleanUtmSource } from "../../lib/campaign.mjs";

// Browser-side events: a page view tagged with the source, and download clicks.
// Checkouts and purchases are counted on the server (lib/events.mjs).
//
// The source is read from the address bar at the moment it is needed. Nothing is stored
// in the browser: no cookie, no localStorage. In-page links (#pricing) keep the query
// string, so a visitor who arrives with ?utm_source=hn and buys on the same visit is
// counted for hn. One who leaves and comes back without the tag counts as "(none)".

export function sourceFromAddress(): string | null {
  if (typeof window === "undefined") return null;
  return cleanUtmSource(new URLSearchParams(window.location.search).get("utm_source"));
}

/**
 * Drops every query parameter before an event leaves the browser, except the utm_* tags
 * that say which post or link a visitor came from. The thanks page URL carries a Stripe
 * checkout session ID that reveals the buyer's licence key, so this is an allowlist: a
 * parameter added later is dropped until someone decides otherwise.
 */
export function keepOnlyCampaignTags(event: BeforeSendEvent): BeforeSendEvent {
  const url = new URL(event.url);
  for (const name of [...url.searchParams.keys()]) {
    if (!name.toLowerCase().startsWith("utm_")) url.searchParams.delete(name);
  }
  url.hash = "";
  return { ...event, url: url.toString() };
}

type QueueWindow = Window & { va?: (...params: unknown[]) => void; vaq?: unknown[][] };

/**
 * `track` drops an event when Vercel's queue does not exist yet, and `<Analytics>` only
 * creates it from inside a Suspense boundary, after this component's effect has run. So
 * the page view on load was lost. This creates the same queue the package creates
 * (`initQueue` in @vercel/analytics), which its script drains once it loads, and puts the
 * URL filter first in it, so no event can be queued ahead of the filter.
 */
function send(name: string, properties: Record<string, string>) {
  const w = window as QueueWindow;
  if (!w.va) {
    w.va = (...params) => { (w.vaq ??= []).push(params); };
    w.va("beforeSend", keepOnlyCampaignTags);
  }
  track(name, properties);
}

/**
 * One `page_viewed` per load of the home page, with the source. Vercel's own page views
 * cannot be split by source on this plan; these can. Only the home page sends it: the
 * thank-you page's address holds the session id that shows a licence key, and no custom
 * event is sent from there.
 */
export function PageViewEvent() {
  useEffect(() => {
    if (window.location.pathname !== "/") return;
    send("page_viewed", { utm_source: sourceFromAddress() ?? NO_SOURCE, path: "/" });
  }, []);
  return null;
}

/** A link to the DMG that records `download_clicked` and where on the page it was. */
export function DownloadLink({ href, place, className, children }: { href: string; place: string; className?: string; children: ReactNode }) {
  return (
    <a className={className} href={href} onClick={() => send("download_clicked", { utm_source: sourceFromAddress() ?? NO_SOURCE, place })}>
      {children}
    </a>
  );
}

/**
 * The buy button for one licence. It posts which licence and the visitor's source; the
 * server works out the price. The server records the checkout, because this page is
 * already being left for Stripe when the form submits.
 */
export function CheckoutForm({ tier, className, children }: { tier: "personal" | "team"; className?: string; children: ReactNode }) {
  return (
    <form
      action="/api/checkout"
      method="post"
      onSubmit={(event) => {
        const field = event.currentTarget.elements.namedItem("utm_source");
        if (field instanceof HTMLInputElement) field.value = sourceFromAddress() ?? "";
      }}
    >
      <input type="hidden" name="tier" value={tier} />
      <input type="hidden" name="utm_source" defaultValue="" />
      <button type="submit" className={className}>{children}</button>
    </form>
  );
}
