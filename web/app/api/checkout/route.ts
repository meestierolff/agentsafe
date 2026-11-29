import { NextResponse, after } from "next/server";
import { NO_SOURCE, cleanUtmSource } from "../../../lib/campaign.mjs";
import { EVENTS, trackServer } from "../../../lib/events.mjs";
import { parseTier, priceFor } from "../../../lib/pricing.mjs";
import { normalizePromoCode } from "../../../lib/promo.mjs";
import { countPaidSales, createCheckout, findPromotionCode, salesAreOpen, teamSalesOpen } from "../../../lib/stripe.mjs";

// Starts a Stripe Checkout for one licence, Personal or Team, at today's price.
// The price is computed here: Team is fixed, Personal comes from Stripe's own sale count.
// The request carries no amount, only which licence and which post the visitor came from.
//
// The form on /redeem also posts here, with a licence code. A valid code goes to the
// Personal checkout with its 100% discount applied; anything else goes back to /redeem
// with the reason. The code itself is never put in a URL or a log.
export async function POST(request: Request) {
  const origin = new URL(request.url).origin;
  const form = await submittedForm(request);
  const back = (error: string) => NextResponse.redirect(`${origin}/redeem?error=${error}`, 303);
  const typed = form.code;

  if (!salesAreOpen()) return typed === null ? NextResponse.redirect(`${origin}/#pricing`, 303) : back("closed");

  if (typed === null) {
    const tier = parseTier(form.tier);
    const utmSource = cleanUtmSource(form.utmSource);
    if (tier === "team" && !teamSalesOpen()) return NextResponse.redirect(`${origin}/#teams`, 303);
    try {
      const sold = tier === "team" ? 0 : await countPaidSales();
      const session = await createCheckout({ tier, priceCents: priceFor(tier, sold), origin, utmSource });
      const headers = request.headers;
      after(() => trackServer(tier === "team" ? EVENTS.teamCheckout : EVENTS.checkout, { utm_source: utmSource ?? NO_SOURCE }, headers));
      return NextResponse.redirect(session.url, 303);
    } catch (error) {
      console.error("checkout failed", error);
      return NextResponse.redirect(`${origin}/#pricing`, 303);
    }
  }

  const code = normalizePromoCode(typed);
  if (!code) return back("invalid");
  try {
    const found = await findPromotionCode(code);
    if (!found.promo) return back(found.state === "valid" ? "failed" : found.state);
    // The checkout still shows today's price, so the reviewer sees what the code is worth.
    const sold = await countPaidSales();
    const session = await createCheckout({ priceCents: priceFor("personal", sold), origin, promotionCode: found.promo.id });
    return NextResponse.redirect(session.url, 303);
  } catch (error) {
    // Most likely the code was used or expired between the check and the checkout.
    console.error("licence code checkout failed", error instanceof Error ? error.message : error);
    const again = await findPromotionCode(code).catch(() => null);
    return back(again && again.state !== "valid" ? again.state : "failed");
  }
}

/**
 * The form's fields. `code` is null when there is none (the buy buttons); every field is
 * null when there is no form body at all, as from `curl -X POST` in scripts/open-sales.sh.
 */
async function submittedForm(request: Request): Promise<{ code: string | null; tier: string | null; utmSource: string | null }> {
  try {
    const data = await request.formData();
    const text = (name: string) => {
      const value = data.get(name);
      return typeof value === "string" ? value : null;
    };
    return { code: text("code"), tier: text("tier"), utmSource: text("utm_source") };
  } catch {
    return { code: null, tier: null, utmSource: null };
  }
}
