import test from "node:test";
import assert from "node:assert/strict";
import { cleanUtmSource } from "./campaign.mjs";

test("plain tags are kept, in lowercase", () => {
  assert.equal(cleanUtmSource("hn"), "hn");
  assert.equal(cleanUtmSource("Reddit"), "reddit");
  assert.equal(cleanUtmSource(" x.com "), "x.com");
  assert.equal(cleanUtmSource("r_macapps-2"), "r_macapps-2");
});

test("anything that is not a short plain tag is dropped", () => {
  for (const bad of ["", " ", "a b", "<script>", "hn&session_id=cs_1", "https://evil.example", "-dash-first", "x".repeat(41), null, undefined, 42]) {
    assert.equal(cleanUtmSource(bad), null, String(bad));
  }
});
