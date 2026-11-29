import type { Metadata } from "next";
import { signLicense } from "../../lib/license.mjs";
import { REFUND_CONTACT, REFUND_DAYS, TEAM } from "../../lib/pricing.mjs";
import { licensePayloadFor, licensedSession, tierOf } from "../../lib/stripe.mjs";
import { AppIcon, TitleBar } from "../components/chrome";
import { SiteMenuBar } from "../components/site-menu-bar";
import { CopyButton } from "../copy-button";

export const metadata: Metadata = {
  title: "Your AgentSafe licence",
  robots: { index: false },
  // This page's link carries the checkout session that shows the licence. Links out of
  // it (to the download, back to the home page) send only the site's origin as referrer.
  referrer: "origin",
};
// The licence depends on the link's session id, so this page is never cached.
export const dynamic = "force-dynamic";

export default async function Thanks({ searchParams }: { searchParams: Promise<{ session_id?: string; preview?: string }> }) {
  const { session_id, preview } = await searchParams;
  const session = await licensedSession(session_id);

  // The licence is derived from the completed session, paid or made free by a licence
  // code, so reopening this link always shows the same key. A Team session gives a Team
  // key. Nothing about the buyer is stored on this site.
  let license = session ? signLicense(licensePayloadFor(session), process.env.LICENSE_SIGNING_KEY) : null;
  const team = session ? tierOf(session) === "team" : preview === "team";
  // Lets the paid view be checked locally without a purchase. Never active in production.
  if (!license && (preview === "1" || preview === "team") && process.env.NODE_ENV === "development") {
    license = "AS1.preview-only-not-a-real-licence.this-key-will-not-activate-the-app";
  }

  return <LicencePage license={license} team={team} downloadUrl={process.env.DOWNLOAD_URL || undefined} />;
}

function LicencePage({ license, team, downloadUrl }: { license: string | null; team: boolean; downloadUrl?: string }) {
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
            <section className="window page-window" aria-labelledby="licence-title">
              <TitleBar title={license ? (team ? "AgentSafe Team Licence" : "AgentSafe Licence") : "Licence not found"} />
              <div className="page-window-body">
                {license ? (
                  <>
                    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                      <AppIcon size={52} />
                      <h1 id="licence-title">Thank you. Here is your licence key.</h1>
                    </div>
                    {team ? (
                      <p>
                        Open AgentSafe, go to Settings, paste this key and choose Activate. This Team licence covers up to{" "}
                        {TEAM.seats} people, including commercial use: share the key with them. Each person can export a scan
                        report of their Mac from the Leaks tab (AgentSafe 0.5 or later).
                      </p>
                    ) : (
                      <p>Open AgentSafe, go to Settings, paste this key and choose Activate. It works on every Mac you own.</p>
                    )}
                    <textarea className="licence-key" readOnly defaultValue={license} aria-label="Licence key" />
                    <div className="row">
                      <CopyButton text={license} />
                      {/* A plain link: no analytics event is sent from this page (its address holds the session id). */}
                      {downloadUrl && <a className="btn btn-md btn-grey" href={downloadUrl}>Download AgentSafe for Mac</a>}
                    </div>
                    <p>
                      <b>Keep this page&rsquo;s link.</b> Opening it again shows the same key. We do not keep a copy of your
                      email, so the link is your record.
                    </p>
                    <p>
                      Changed your mind? Ask within {REFUND_DAYS} days for a full refund, by message to{" "}
                      <a href={REFUND_CONTACT.url}>{REFUND_CONTACT.label}</a>. After a refund this link stops showing the key.
                    </p>
                  </>
                ) : (
                  <>
                    <h1 id="licence-title">We could not find a paid purchase for this link.</h1>
                    <p>
                      If you just paid, wait a few seconds and reload. If the link was cut off when you copied it, open it
                      again from your browser history. A refunded purchase no longer shows its key.
                    </p>
                    <div className="row"><a className="btn btn-md btn-grey" href="/#pricing">Back to AgentSafe</a></div>
                  </>
                )}
              </div>
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
