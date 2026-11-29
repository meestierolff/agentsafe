"use client";

import { track } from "@vercel/analytics";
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
 * One `page_viewed` per load of the home page, with the source. Vercel's own page views
 * cannot be split by source on this plan; these can. Only the home page sends it: the
 * thank-you page's address holds the session id that shows a licence key, and no custom
 * event is sent from there.
 */
export function PageViewEvent() {
  useEffect(() => {
    if (window.location.pathname !== "/") return;
    track("page_viewed", { utm_source: sourceFromAddress() ?? NO_SOURCE, path: "/" });
  }, []);
  return null;
}

/** A link to the DMG that records `download_clicked` and where on the page it was. */
export function DownloadLink({ href, place, className, children }: { href: string; place: string; className?: string; children: ReactNode }) {
  return (
    <a className={className} href={href} onClick={() => track("download_clicked", { utm_source: sourceFromAddress() ?? NO_SOURCE, place })}>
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
