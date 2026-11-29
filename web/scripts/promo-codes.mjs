// Free licence codes for reviewers: make them, see who redeemed what, label and disable.
//
// Stripe holds the codes and their redemptions; this script is the admin view. It needs
// Stripe credentials, so only someone with access to the Stripe account can run it.
// Two ways to give them:
//
//   node scripts/promo-codes.mjs list --profile <stripe-cli-profile> --live   # your Stripe CLI login
//   STRIPE_SECRET_KEY=sk_test_… node scripts/promo-codes.mjs list      # a key in the environment
//
// With --profile, requests go through the Stripe CLI, so no secret key passes through this
// process. Without --live the CLI uses test mode.
//
// Commands:
//   create <count> [--expires YYYY-MM-DD] [--product agentsafe_mac_lifetime] [--out file]
//       Makes <count> single-use codes and appends them to the private codes file
//       (default: promo-codes.txt at the repository root, which git ignores). Codes are
//       never printed. --expires stops a code being redeemed after that day (UTC);
//       licences already issued never expire.
//   list [--mask]       Every code: created, status, when redeemed, licence issued, label.
//   label <code> <text> Notes who you sent a code to (stored on the code in Stripe).
//   disable <code>      Stops an unredeemed code working. Cannot be undone.

import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PROMO_COUPON_ID, generatePromoCode, normalizePromoCode, promoState } from "../lib/promo.mjs";
import { SKU, licenseIdFor } from "../lib/stripe.mjs";

// Promotion codes changed shape in 2025 (`promotion[coupon]` instead of `coupon`). Pinned
// so this script keeps working if the account's default API version moves.
const STRIPE_VERSION = "2026-07-29.dahlia";
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_OUT = resolve(REPO, "promo-codes.txt");
const SITE = "https://safeagent.live";

// ── Command line ─────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) positional.push(arg);
  else if (["--live", "--mask"].includes(arg)) flags[arg.slice(2)] = true;
  else flags[arg.slice(2)] = argv[++i];
}
const [command, ...rest] = positional;

function fail(message) {
  console.error(message);
  process.exit(1);
}

// ── Talking to Stripe ────────────────────────────────────────────

class StripeError extends Error {
  constructor(error) {
    super(error?.message ?? "Stripe request failed");
    this.code = error?.code;
    this.status = error?.status;
  }
}

/** Requests through the Stripe CLI, using its stored login for `profile`. */
function viaCli(profile, live) {
  const run = promisify(execFile);
  return async (method, path, params = {}) => {
    const args = [method.toLowerCase(), `/v1${path}`, "--project-name", profile, "--stripe-version", STRIPE_VERSION];
    for (const [name, value] of Object.entries(params)) args.push("-d", `${name}=${value}`);
    if (live) args.push("--live");
    // The CLI asks before live writes; this script is the confirmation.
    if (live && method !== "GET") args.push("--confirm");
    let stdout;
    try {
      ({ stdout } = await run("stripe", args, { maxBuffer: 64 * 1024 * 1024 }));
    } catch (error) {
      stdout = error.stdout;
      if (!stdout) throw new Error(`Stripe CLI failed: ${error.stderr || error.message}`);
    }
    const json = JSON.parse(stdout);
    if (json.error) throw new StripeError(json.error);
    return json;
  };
}

/** Requests with a secret key from the environment. */
function viaKey(key) {
  return async (method, path, params = {}) => {
    const body = new URLSearchParams(params);
    const query = method === "GET" && body.size ? `?${body}` : "";
    const response = await fetch(`https://api.stripe.com/v1${path}${query}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        "Stripe-Version": STRIPE_VERSION,
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: method === "POST" ? body : undefined,
    });
    const json = await response.json();
    if (!response.ok) throw new StripeError({ ...json.error, status: response.status });
    return json;
  };
}

function connect() {
  if (flags.profile) return { stripe: viaCli(flags.profile, Boolean(flags.live)), live: Boolean(flags.live), via: `Stripe CLI profile ${flags.profile}` };
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) fail("No Stripe credentials. Pass --profile <stripe-cli-profile> [--live], or set STRIPE_SECRET_KEY.");
  return { stripe: viaKey(key), live: /^(sk|rk)_live_/.test(key), via: "STRIPE_SECRET_KEY" };
}

async function* everyPage(stripe, path, params) {
  let startingAfter;
  for (let page = 0; page < 50; page++) {
    const result = await stripe("GET", path, { limit: "100", ...params, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    yield* result.data;
    if (!result.has_more || result.data.length === 0) return;
    startingAfter = result.data[result.data.length - 1].id;
  }
}

/** The AgentSafe promotion code with this code, or exit with a message. */
async function codeRecord(stripe, typed) {
  const code = normalizePromoCode(typed);
  if (!code) fail(`Not a licence code: ${typed}`);
  const page = await stripe("GET", "/promotion_codes", { code, limit: "10" });
  const record = page.data.find((promo) => promo.metadata?.sku === SKU);
  if (!record) fail(`No AgentSafe code ${mask(code)} in this Stripe account (${flags.live ? "live" : "test"} mode).`);
  return record;
}

// ── Presentation ─────────────────────────────────────────────────

const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);
const minute = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");
/** AGENTSAFE-AB••-••GH: enough to tell codes apart in a terminal someone else can see. */
const mask = (code) => code.replace(/^(AGENTSAFE-..)..-..(..)$/, "$1••-••$2");
const STATUS = { valid: "available", used: "redeemed", expired: "expired", invalid: "disabled" };

function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  for (const row of rows) console.log(row.map((cell, column) => String(cell).padEnd(widths[column])).join("  ").trimEnd());
}

/** Refuse to write codes anywhere git would pick them up. */
function assertIgnoredByGit(file) {
  try {
    execFileSync("git", ["-C", dirname(file), "check-ignore", "-q", file]);
  } catch (error) {
    // Exit status 1: inside a repository and not ignored. 128: not a repository at all.
    if (error.status === 1) fail(`${file} is not ignored by git. Add it to .gitignore first.`);
  }
}

// ── Commands ─────────────────────────────────────────────────────

async function ensureCoupon(stripe, product) {
  try {
    const coupon = await stripe("GET", `/coupons/${PROMO_COUPON_ID}`, { "expand[]": "applies_to" });
    const products = coupon.applies_to?.products ?? [];
    if (!coupon.valid || coupon.percent_off !== 100 || products.length !== 1 || products[0] !== product) {
      fail(`Coupon ${PROMO_COUPON_ID} exists but is not a valid 100% coupon for ${product} only. Fix or delete it in Stripe.`);
    }
    return coupon;
  } catch (error) {
    if (!(error instanceof StripeError) || error.code !== "resource_missing") throw error;
  }
  return stripe("POST", "/coupons", {
    id: PROMO_COUPON_ID,
    name: "AgentSafe free licence",
    percent_off: "100",
    duration: "once",
    // Only the AgentSafe product: the account sells other things, and these codes must
    // not make those free.
    "applies_to[products][0]": product,
    "metadata[sku]": SKU,
  });
}

async function create(stripe, live) {
  const count = Number(rest[0]);
  if (!Number.isInteger(count) || count < 1 || count > 50) fail("Usage: create <count 1-50> [--expires YYYY-MM-DD]");
  let expiresAt;
  if (flags.expires) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(flags.expires)) fail("--expires takes a date: YYYY-MM-DD (the code works until the end of that day, UTC).");
    expiresAt = Math.floor(Date.parse(`${flags.expires}T23:59:59Z`) / 1000);
    if (!(expiresAt > Date.now() / 1000 + 3600)) fail("--expires must be a date in the future.");
  }
  const product = flags.product ?? process.env.STRIPE_PRODUCT_ID ?? "agentsafe_mac_lifetime";
  const out = resolve(flags.out ?? DEFAULT_OUT);
  assertIgnoredByGit(out);

  await stripe("GET", `/products/${product}`); // fails loudly if the product is not in this account and mode
  await ensureCoupon(stripe, product);

  const made = [];
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; ; attempt++) {
      const code = generatePromoCode();
      try {
        const promo = await stripe("POST", "/promotion_codes", {
          "promotion[type]": "coupon",
          "promotion[coupon]": PROMO_COUPON_ID,
          code,
          max_redemptions: "1",
          ...(expiresAt ? { expires_at: String(expiresAt) } : {}),
          "metadata[sku]": SKU,
        });
        made.push(promo);
        break;
      } catch (error) {
        // A clash with an existing code is astronomically unlikely; try a fresh one.
        if (attempt < 2 && error instanceof StripeError && /already exists/i.test(error.message)) continue;
        throw error;
      }
    }
  }

  const header = existsSync(out)
    ? ""
    : [
        "# AgentSafe free licence codes. PRIVATE: not in git, do not share this file.",
        "# Each code gives one person one free lifetime licence and works once.",
        `# Redeem at ${SITE}/redeem. Status: node scripts/promo-codes.mjs list --profile <stripe-cli-profile> --live`,
        "",
      ].join("\n");
  const lines = made.map((promo) =>
    [promo.code, promo.livemode ? "live" : "TEST", `created ${day(promo.created)}`, promo.expires_at ? `expires ${day(promo.expires_at)}` : "no expiry", promo.id].join("  "),
  );
  appendFileSync(out, `${header}${lines.join("\n")}\n`, { mode: 0o600 });
  chmodSync(out, 0o600);
  console.log(`Created ${made.length} ${live ? "LIVE" : "test-mode"} codes. They are in ${out} (not printed here).`);
}

async function list(stripe) {
  const codes = [];
  for await (const promo of everyPage(stripe, "/promotion_codes", { coupon: PROMO_COUPON_ID })) {
    if (promo.metadata?.sku === SKU) codes.push(promo);
  }
  if (codes.length === 0) return console.log("No AgentSafe licence codes in this Stripe account and mode.");

  // A redemption is a completed, free AgentSafe checkout whose discount is the code.
  // Stripe's own `discounts` is read, not our metadata: if a code was already used up,
  // Stripe drops the discount from the checkout and it becomes an ordinary paid one.
  const redeemed = new Map();
  if (codes.some((promo) => promo.times_redeemed > 0)) {
    const since = Math.min(...codes.map((promo) => promo.created));
    for await (const session of everyPage(stripe, "/checkout/sessions", { status: "complete", "created[gte]": String(since) })) {
      if (session.metadata?.sku !== SKU || session.amount_total !== 0) continue;
      for (const discount of session.discounts ?? []) {
        if (discount.promotion_code && !redeemed.has(discount.promotion_code)) redeemed.set(discount.promotion_code, session);
      }
    }
  }

  const rows = [["CODE", "CREATED (UTC)", "STATUS", "REDEEMED (UTC)", "LICENCE", "EXPIRES", "LABEL"]];
  // Stripe lists newest first; reversed, codes made in the same second keep their order,
  // so this list matches the private codes file line for line.
  for (const promo of codes.reverse().sort((a, b) => a.created - b.created)) {
    const session = redeemed.get(promo.id);
    rows.push([
      flags.mask ? mask(promo.code) : promo.code,
      minute(promo.created),
      STATUS[promoState(promo, SKU)],
      // Checkout sessions do not record when they completed. This is when the free
      // checkout was opened; it completes within that checkout's lifetime.
      session ? minute(session.created) : promo.times_redeemed > 0 ? "yes (session not found)" : "-",
      session ? licenseIdFor(session.id) : "-",
      promo.expires_at ? day(promo.expires_at) : "never",
      promo.metadata?.label ?? "",
    ]);
  }
  table(rows);
  const tally = (state) => codes.filter((promo) => promoState(promo, SKU) === state).length;
  console.log(`\n${codes.length} codes: ${tally("valid")} available, ${tally("used")} redeemed, ${tally("expired")} expired, ${tally("invalid")} disabled.`);
}

async function label(stripe) {
  const [typed, ...words] = rest;
  if (!typed || words.length === 0) fail('Usage: label <code> "who it went to"');
  const promo = await codeRecord(stripe, typed);
  await stripe("POST", `/promotion_codes/${promo.id}`, { "metadata[label]": words.join(" ").slice(0, 500) });
  console.log(`Labelled ${mask(promo.code)}.`);
}

async function disable(stripe) {
  const promo = await codeRecord(stripe, rest[0]);
  if (!promo.active) return console.log(`${mask(promo.code)} is already inactive (${STATUS[promoState(promo, SKU)]}).`);
  await stripe("POST", `/promotion_codes/${promo.id}`, { active: "false" });
  console.log(`Disabled ${mask(promo.code)}. It can no longer be redeemed; any licence it already gave keeps working.`);
}

const commands = { create, list, label, disable };
if (!commands[command]) fail("Usage: node scripts/promo-codes.mjs <create|list|label|disable> … (see the top of this file)");
const { stripe, live, via } = connect();
console.error(`Stripe ${live ? "LIVE" : "test"} mode, via ${via}.`);
await commands[command](stripe, live).catch((error) => fail(`Failed: ${error.message}`));
