// The sales funnel per utm_source, in the terminal.
//
//   node scripts/funnel.mjs --profile <stripe-cli-profile> --live                  # since launch
//   node scripts/funnel.mjs --profile <stripe-cli-profile> --live --since 2026-12-01
//
// Reads two places, both read-only:
//   - Vercel Web Analytics custom events (page_viewed, download_clicked), through your
//     Vercel CLI login (`vercel api`). The project comes from `.vercel/project.json`, which
//     `vercel link` writes, or from --vercel-project and --vercel-team.
//   - Stripe Checkout sessions, through your Stripe CLI login. No secret key passes through
//     this script. Without --live it reads test mode.
//
// Checkouts and purchases come from Stripe, not from analytics events: Stripe cannot miss
// one. Visits and downloads only exist in analytics, so a visitor with an ad blocker is
// missing from those two columns.

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { buildFunnel, eventsFromVercel } from "../lib/funnel.mjs";

const run = promisify(execFile);
const LAUNCH = "2026-11-22";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};
const live = argv.includes("--live");
const profile = flag("profile");
const since = flag("since") ?? LAUNCH;
const until = flag("until") ?? new Date().toISOString().slice(0, 10);
const linked = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../.vercel/project.json", import.meta.url), "utf8"));
  } catch {
    return {};
  }
})();
const VERCEL = { projectId: flag("vercel-project") ?? linked.projectId, teamId: flag("vercel-team") ?? linked.orgId };
if (!profile) {
  console.error("Usage: node scripts/funnel.mjs --profile <stripe-cli-profile> [--live] [--since YYYY-MM-DD] [--until YYYY-MM-DD]");
  process.exit(1);
}

async function vercelEvents() {
  if (!VERCEL.projectId || !VERCEL.teamId) return { events: [], warning: "No Vercel project: run `vercel link` in web/, or pass --vercel-project and --vercel-team." };
  const query = new URLSearchParams({ ...VERCEL, since: `${since}T00:00:00Z`, until: `${until}T23:59:59Z`, limit: "100" });
  query.append("by", "eventName");
  query.append("by", "eventData/utm_source");
  try {
    const { stdout } = await run("vercel", ["api", `/v1/query/web-analytics/events/aggregate?${query}`], { maxBuffer: 16 * 1024 * 1024 });
    return { events: eventsFromVercel(JSON.parse(stdout)) };
  } catch (error) {
    return { events: [], warning: `Vercel analytics could not be read (${(error.stderr || error.message).trim().split("\n")[0]}). Visits and downloads show 0.` };
  }
}

async function stripeGet(path, params) {
  const args = ["get", path, "--project-name", profile, ...(live ? ["--live"] : [])];
  for (const [name, value] of Object.entries(params)) args.push("-d", `${name}=${value}`);
  let stdout;
  try {
    ({ stdout } = await run("stripe", args, { maxBuffer: 64 * 1024 * 1024 }));
  } catch (error) {
    stdout = error.stdout;
    if (!stdout) throw new Error(`Stripe CLI failed: ${error.stderr || error.message}`);
  }
  const json = JSON.parse(stdout);
  if (json.error) throw Object.assign(new Error(json.error.message), { status: json.error.status, type: json.error.type });
  return json;
}

async function stripeSessions() {
  const created = Math.floor(Date.parse(`${since}T00:00:00Z`) / 1000);
  const end = Math.floor(Date.parse(`${until}T23:59:59Z`) / 1000);
  let expand = true;
  let warning;
  const sessions = [];
  let startingAfter;
  for (let page = 0; page < 50; page++) {
    const params = { limit: "100", "created[gte]": String(created), "created[lte]": String(end), ...(startingAfter ? { starting_after: startingAfter } : {}) };
    let result;
    try {
      result = await stripeGet("/v1/checkout/sessions", expand ? { ...params, "expand[]": "data.payment_intent.latest_charge" } : params);
    } catch (error) {
      // A restricted key may not read charges. Count without refunds rather than fail.
      if (!expand || !/permission|restricted|403/i.test(`${error.message} ${error.status}`)) throw error;
      expand = false;
      warning = "The Stripe login cannot read charges, so refunds are not subtracted.";
      page--;
      continue;
    }
    sessions.push(...result.data);
    if (!result.has_more || result.data.length === 0) break;
    startingAfter = result.data[result.data.length - 1].id;
  }
  return { sessions, warning };
}

const [{ events, warning: vercelWarning }, { sessions, warning: stripeWarning }] = await Promise.all([vercelEvents(), stripeSessions()]);
const rows = buildFunnel({ sessions, events });

const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const table = rows.map((r) => ({
  source: r.source,
  "page views": r.views,
  downloads: r.downloads,
  "checkouts (P/T)": `${r.checkouts}/${r.teamCheckouts}`,
  "purchases (P/T)": `${r.purchases}/${r.teamPurchases}`,
  refunded: r.refunded,
  revenue: money(r.revenueCents),
}));

console.log(`AgentSafe funnel, ${since} to ${until} (${live ? "live" : "TEST MODE"}). P = Personal, T = Team. Revenue includes VAT.`);
console.table(table);
for (const warning of [vercelWarning, stripeWarning]) if (warning) console.log(`Note: ${warning}`);
