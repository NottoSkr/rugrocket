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

test("shakeout wicks are scheduled from flight start alone", () => {
  const started = 1_000_000;
  let sawLateWick = false;
  for (let i = 0; i < 80; i++) {
    const shakes = scheduleShakeouts(started);
    assert.equal(shakes.length <= 2, true);
    assert.equal(shakes.length >= 1, true);
    for (const shake of shakes) {
      const duration = shake.end - shake.start;
      assert.equal(duration >= 500 && duration <= 700, true);
      assert.equal(shake.start >= started + 700, true);
      assert.equal(shake.end <= started + 16_000, true);
      if (shake.start >= started + 6_000) sawLateWick = true;
    }
  }
  assert.equal(sawLateWick, true);
});
