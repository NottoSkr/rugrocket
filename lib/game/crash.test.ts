import assert from "node:assert/strict";
import test from "node:test";
import { blowoutThresholdAbove } from "./crash.ts";

test("boost blowout stays strictly above the multiplier when boost turns on", () => {
  for (const floor of [1, 1.4, 2, 3.5, 8]) {
    for (let seed = 0; seed < 40; seed++) {
      const bytes = Array.from({ length: 32 }, (_, index) => (seed * 17 + index * 13) & 255);
      const threshold = blowoutThresholdAbove(floor, bytes);
      assert.equal(threshold > floor, true);
    }
  }
});
