import test from "node:test";
import assert from "node:assert/strict";
import { LADDER, TEAM, formatUSD, ladderState, ladderSteps, parseTier, priceFor, priceForNextSale } from "./pricing.mjs";

test("the first ten Personal buyers pay $19", () => {
  for (const sold of [0, 1, 9]) assert.equal(priceForNextSale(sold), 1900);
});

test("the Personal price goes up $5 after every tenth sale", () => {
  assert.equal(priceForNextSale(10), 2400);
  assert.equal(priceForNextSale(19), 2400);
  assert.equal(priceForNextSale(20), 2900);
  assert.equal(priceForNextSale(39), 3400);
});

test("the Personal price stops at $39", () => {
  assert.equal(priceForNextSale(40), 3900);
  assert.equal(priceForNextSale(10_000), 3900);
});

test("the ladder says how many are left at this price and what comes next", () => {
  assert.deepEqual(ladderState(0), { sold: 0, priceCents: 1900, leftAtThisPrice: 10, nextPriceCents: 2400 });
  assert.deepEqual(ladderState(13), { sold: 13, priceCents: 2400, leftAtThisPrice: 7, nextPriceCents: 2900 });
  assert.deepEqual(ladderState(40), { sold: 40, priceCents: 3900, leftAtThisPrice: null, nextPriceCents: null });
});

test("the ladder's steps are $19, $24, $29, $34, $39", () => {
  assert.deepEqual(ladderSteps(), [1900, 2400, 2900, 3400, 3900]);
});

test("a nonsense count never produces a nonsense price", () => {
  for (const bad of [-3, NaN, undefined, 2.7]) assert.ok(ladderSteps().includes(priceForNextSale(bad)));
});

test("Team is $99 whatever the Personal ladder says", () => {
  assert.equal(TEAM.priceCents, 9900);
  assert.equal(priceFor("team", 0), 9900);
  assert.equal(priceFor("team", 500), 9900);
  assert.equal(priceFor("personal", 25), 2900);
});

test("only the exact word team picks the Team licence", () => {
  assert.equal(parseTier("team"), "team");
  for (const other of ["personal", "TEAM", "", null, undefined, "team ", "enterprise"]) assert.equal(parseTier(other), "personal");
});

test("prices are written the way people read them", () => {
  assert.equal(formatUSD(1900), "$19");
  assert.equal(formatUSD(LADDER.capCents), "$39");
  assert.equal(formatUSD(9900), "$99");
  assert.equal(formatUSD(1950), "$19.50");
});
