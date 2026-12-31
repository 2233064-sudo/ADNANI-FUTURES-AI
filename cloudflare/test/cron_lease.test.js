import test from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./helpers/d1.js";
import { acquireScanLease, releaseScanLease, tick } from "../src/service.js";
import { kvGet } from "../src/store.js";

test("scan lease expiry uses the D1 clock, not a stale Worker clock argument", async () => {
  const db = makeD1();
  const first = await acquireScanLease(db, { token: "first", ttl: 5000, now: 0 });
  assert.equal(first, "first");

  const row = await kvGet(db, "lock:tick");
  const clientNow = Date.now();
  assert.ok(row.until >= clientNow - 1000, `lease unexpectedly used client clock: ${row.until}`);
  assert.ok(row.until <= clientNow + 6000, `lease expiry is outside expected TTL: ${row.until}`);

  const blocked = await acquireScanLease(db, { token: "second", ttl: 5000, now: 0 });
  assert.equal(blocked, null);

  await releaseScanLease(db, "first");
  const reclaimed = await acquireScanLease(db, { token: "second", ttl: 5000, now: 0 });
  assert.equal(reclaimed, "second");
});

test("cron records a skipped-lock phase and the blocking lease expiry", async () => {
  const db = makeD1();
  await acquireScanLease(db, { token: "manual-scan", ttl: 60000 });
  const lease = await kvGet(db, "lock:tick");

  const result = await tick({ DB: db }, { kc: {}, now: Date.now() });
  assert.equal(result.skipped, "locked");
  assert.equal(result.lock_until, lease.until);

  const progress = await kvGet(db, "heartbeat:cron:progress");
  assert.equal(progress.phase, "skipped-lock");
  assert.equal(progress.lock_until, lease.until);
});
