import assert from "node:assert/strict";
import test from "node:test";
import { PUBLIC_ROOM, normalizeRoomId } from "./rooms.ts";
import { scheduleShakeouts } from "./shakeout.ts";

test("room ids keep case, require high-entropy length, and reject junk", () => {
  assert.equal(normalizeRoomId("public"), PUBLIC_ROOM);
  assert.equal(normalizeRoomId("ab12CD_-xy"), "ab12CD_-xy");
  assert.equal(normalizeRoomId("rug-7k2m"), "rug-7k2m");
  assert.equal(normalizeRoomId("nope!"), null);
  assert.equal(normalizeRoomId("short"), null);
  assert.equal(normalizeRoomId("a".repeat(25)), null);
  assert.equal(normalizeRoomId(12), null);
});

test("shakeout wicks end at least 1.5s before the hidden crash", () => {
  const started = 1_000_000;
  for (const flightMs of [800, 3200, 5000, 9000, 16000]) {
    for (let i = 0; i < 40; i++) {
      const crashAt = started + flightMs;
      const shakes = scheduleShakeouts(started, crashAt);
      assert.equal(shakes.length <= 2, true);
      if (flightMs < 3200) assert.equal(shakes.length, 0);
      for (const shake of shakes) {
        const duration = shake.end - shake.start;
        assert.equal(duration >= 500 && duration <= 700, true);
        assert.equal(shake.start >= started, true);
        assert.equal(shake.end <= crashAt - 1500, true);
      }
    }
  }
});
