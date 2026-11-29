// Which post or link a visitor came from, read from `?utm_source=`.
//
// The value is typed by whoever writes a link, so it is cleaned before it goes anywhere:
// into Stripe's metadata, the thank-you page's address and analytics events. Anything that
// is not a short plain tag is dropped rather than repaired.

const TAG = /^[a-z0-9][a-z0-9._-]{0,39}$/;

/** @returns {string | null} a lowercase tag such as "hn" or "reddit", or null. */
export function cleanUtmSource(value) {
  if (typeof value !== "string") return null;
  const tag = value.trim().toLowerCase();
  return TAG.test(tag) ? tag : null;
}

/** The label used in analytics and reports when a visitor came with no tag. */
export const NO_SOURCE = "(none)";
