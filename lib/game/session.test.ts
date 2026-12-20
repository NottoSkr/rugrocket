import assert from "node:assert/strict";
import test from "node:test";
import { allowCashOut, connectionAddress } from "./session.ts";

function requestWith(headers: Record<string, string>) {
  return new Request("http://127.0.0.1/api/action", { headers });
}

test("trusted client address ignores spoofed hops and shared proxy fallbacks", () => {
  assert.equal(connectionAddress(requestWith({})), null);
  assert.equal(connectionAddress(requestWith({ "x-real-ip": "203.0.113.8" })), null);
  assert.equal(
    connectionAddress(requestWith({ "x-forwarded-for": "198.51.100.9, 203.0.113.4" })),
    "203.0.113.4",
  );
  assert.equal(
    connectionAddress(requestWith({ "x-forwarded-for": "198.51.100.9, 203.0.113.4, 10.0.0.8" })),
    "203.0.113.4",
  );
  assert.equal(connectionAddress(requestWith({ "x-forwarded-for": "10.1.2.3" })), null);
});

test("cash-out has its own bounded burst budget", () => {
  const client = `client:cash-${Date.now()}`;
  for (let i = 0; i < 10; i++) assert.equal(allowCashOut(client, null, false), true);
  assert.equal(allowCashOut(client, null, false), false);
  assert.equal(allowCashOut(`${client}-other`, null, false), true);
});
