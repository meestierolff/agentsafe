// Two licences, both paid once.
//
// Personal follows a price ladder: $19 for the first ten buyers, then $5 more after every
// tenth sale, stopping at $39. Team is a flat $99 for up to five people. Only Personal
// sales move the ladder.
//
// The price is always worked out on the server from the number of sales Stripe reports;
// nothing the browser sends can change it.

export const LADDER = { startCents: 1900, stepCents: 500, salesPerStep: 10, capCents: 3900 };
export const TEAM = { priceCents: 9900, seats: 5 };
/** Days after purchase in which either licence is refunded on request. */
export const REFUND_DAYS = 14;
/** How a buyer asks for a refund. Public, because the site shows it. */
export const REFUND_CONTACT = { label: "@meestierolff on X", url: "https://x.com/meestierolff" };

/** @typedef {"personal" | "team"} Tier */
export const TIERS = /** @type {const} */ (["personal", "team"]);

/** What a form field says, read strictly: anything but "team" is Personal. */
export function parseTier(value) {
  return value === "team" ? "team" : "personal";
}

function cleanCount(sold) {
  return Number.isFinite(sold) && sold > 0 ? Math.floor(sold) : 0;
}

/** Personal price in cents for whoever buys next, given how many Personal licences have been sold. */
export function priceForNextSale(sold) {
  const steps = Math.floor(cleanCount(sold) / LADDER.salesPerStep);
  return Math.min(LADDER.startCents + steps * LADDER.stepCents, LADDER.capCents);
}

/** Price in cents for the next checkout of `tier`. */
export function priceFor(tier, personalSold) {
  return tier === "team" ? TEAM.priceCents : priceForNextSale(personalSold);
}

/** Every price the Personal ladder passes through, lowest first. */
export function ladderSteps() {
  return Array.from(
    { length: (LADDER.capCents - LADDER.startCents) / LADDER.stepCents + 1 },
    (_, i) => LADDER.startCents + i * LADDER.stepCents,
  );
}

export function ladderState(sold) {
  const count = cleanCount(sold);
  const priceCents = priceForNextSale(count);
  const atCap = priceCents >= LADDER.capCents;
  return {
    sold: count,
    priceCents,
    leftAtThisPrice: atCap ? null : LADDER.salesPerStep - (count % LADDER.salesPerStep),
    nextPriceCents: atCap ? null : priceCents + LADDER.stepCents,
  };
}

/** Whole dollars when the amount has no cents ($19), otherwise two decimals. */
export function formatUSD(cents) {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}
