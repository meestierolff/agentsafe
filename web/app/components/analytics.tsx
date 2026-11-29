"use client";

import { Analytics } from "@vercel/analytics/next";
import { PageViewEvent, keepOnlyCampaignTags } from "./tracking";

/**
 * Vercel Web Analytics: page views without cookies. Every query parameter except the
 * utm_* tags is dropped before anything leaves the browser (see `keepOnlyCampaignTags`).
 */
export function SiteAnalytics() {
  return (
    <>
      <Analytics beforeSend={keepOnlyCampaignTags} />
      <PageViewEvent />
    </>
  );
}
