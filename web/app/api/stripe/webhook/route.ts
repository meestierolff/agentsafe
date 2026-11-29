import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { EVENTS, trackServer } from "../../../../lib/events.mjs";
import { isAgentSafeSale, saleProperties, verifyWebhook } from "../../../../lib/stripe.mjs";

// Stripe calls this after a checkout completes. It refreshes the home page, so the price
// ladder moves the moment a sale lands instead of up to a minute later, and it records
// the sale for the funnel. Licences do not depend on it: a buyer's key is derived from
// their paid session when they open their thank-you link.
//
// The purchase event is sent from here rather than from the thank-you page because that
// page can be reopened (it would count twice) and its address holds the session id that
// shows the licence key. Free licence-code checkouts are not sales and send nothing.
export async function POST(request: Request) {
  const body = await request.text();
  const event = verifyWebhook(body, request.headers.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET);
  if (!event) return new Response("Signature check failed.", { status: 400 });

  // The Stripe account also sells other products, and their events arrive here too.
  // Acknowledge them and do nothing, so Stripe does not keep retrying.
  if (isAgentSafeSale(event)) {
    revalidatePath("/");
    const headers = request.headers;
    after(() => trackServer(EVENTS.purchase, saleProperties(event.data.object), headers));
  }
  return Response.json({ received: true });
}
