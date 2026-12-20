import assert from "node:assert/strict";
import test from "node:test";
import {
  settleRoundPot,
  sharePercent,
  survivorWeight,
  toCents,
} from "./payout.ts";

test("weighted split pays each survivor by locked weight", () => {
  const weights = [survivorWeight(toCents(1), 2), survivorWeight(toCents(1), 4)];
  const settled = settleRoundPot(toCents(4), weights);
  assert.equal(settled.feeCents, 8n);
  assert.equal(settled.distributableCents, 392n);
  assert.equal(settled.payouts[0], 130n);
  assert.equal(settled.payouts[1], 261n);
  assert.equal(settled.payouts[0] + settled.payouts[1] <= settled.distributableCents, true);
  assert.equal(settled.rolloverCents, 0n);
});

test("zero survivors roll the entire pot forward", () => {
  const settled = settleRoundPot(toCents(3.5), []);
  assert.equal(settled.feeCents, 0n);
  assert.equal(settled.distributableCents, 0n);
  assert.equal(settled.rolloverCents, 350n);
});

test("one survivor takes the entire distributable pot", () => {
  const settled = settleRoundPot(toCents(2.5), [survivorWeight(toCents(0.25), 3.2)]);
  assert.equal(settled.distributableCents, 245n);
  assert.deepEqual(settled.payouts, [245n]);
  assert.equal(sharePercent(settled.payouts[0], settled.distributableCents), 100);
});

test("checked split never pays more than the distributable pot", () => {
  const weights = [1n, 1n, 1n];
  const settled = settleRoundPot(100n, weights);
  const paid = settled.payouts.reduce((sum, payout) => sum + payout, 0n);
  assert.equal(settled.distributableCents, 98n);
  assert.equal(paid <= settled.distributableCents, true);
  assert.equal(settled.payouts.every((payout) => payout >= 0n), true);
});
