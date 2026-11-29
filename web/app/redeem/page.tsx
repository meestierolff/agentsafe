import type { Metadata } from "next";
import { salesAreOpen } from "../../lib/stripe.mjs";
import { AppIcon, TitleBar } from "../components/chrome";
import { SiteMenuBar } from "../components/site-menu-bar";

export const metadata: Metadata = {
  title: "Redeem an AgentSafe licence code",
  robots: { index: false },
};

// Why a code did not work, from /api/checkout. Only these words can appear in the link.
const REASONS: Record<string, string> = {
  invalid: "That code is not valid. Check it was copied in full: it looks like AGENTSAFE-XXXX-XXXX.",
  used: "That code has already been redeemed. If you redeemed it, the licence link you were sent to afterwards still shows your key.",
  expired: "That code has expired. Ask the person who sent it to you for a new one.",
  closed: "Licences are not available right now. Please try again later.",
  failed: "Something went wrong on our side. Please try again in a minute.",
};

export default async function Redeem({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const reason = error ? REASONS[error] : undefined;
  const downloadUrl = process.env.DOWNLOAD_URL || undefined;

  return (
    <div className="page">
      <div className="pinstripes" aria-hidden="true" />
      <div className="page-content">
        <SiteMenuBar base="/" downloadUrl={downloadUrl} />
        <div className="hero-wrap">
          <div className="page-backdrop" aria-hidden="true">
            <div className="aurora" />
            <div className="stars" />
          </div>
          <main className="page-window-wrap">
            <section className="window page-window" aria-labelledby="redeem-title">
              <TitleBar title="Redeem a Licence Code" />
              <div className="page-window-body">
                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <AppIcon size={52} />
                  <h1 id="redeem-title">Redeem your licence code.</h1>
                </div>
                <p>
                  Enter the code you were sent. Stripe then shows the licence price, the 100% discount and a total of
                  $0.00. No card is needed. Confirm there and you get the same Personal licence buyers get.
                </p>
                {reason && <p className="notice" role="alert">{reason}</p>}
                {salesAreOpen() ? (
                  <form action="/api/checkout" method="post" className="row">
                    <input
                      className="licence-code"
                      name="code"
                      required
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      placeholder="AGENTSAFE-XXXX-XXXX"
                      aria-label="Licence code"
                      maxLength={40}
                    />
                    <button type="submit" className="btn btn-md btn-aqua">Redeem</button>
                  </form>
                ) : (
                  <p className="notice">{REASONS.closed}</p>
                )}
                <p>Each code works once. Your licence key is shown on the next page; keep that page&rsquo;s link.</p>
              </div>
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
