import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health probe uses one bounded KV lookup and avoids full ledger counts", async () => {
  const queries = [];
  const row = {
    heartbeat_value: JSON.stringify({ at: Date.now() }),
    heartbeat_at: "2027-01-01T12:00:00.000Z",
    heartbeat_age_ms: 1000,
    progress_value: JSON.stringify({ phase: "completed" }),
    progress_at: "2027-01-01T12:00:00.500Z",
    progress_age_ms: 500,
    lock_value: JSON.stringify({ until: 0 }),
  };
  const DB = {
    prepare(sql) {
      queries.push(sql);
      return { first: async () => row };
    },
  };
  const response = await worker.fetch(new Request("https://worker.example/health"), { DB }, {});
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.database, "connected");
  assert.equal(body.cron.healthy, true);
  assert.equal(body.cron.progress.phase, "completed");
  assert.equal(body.signals.counts_available, false);
  assert.equal(queries.length, 1);
  assert.doesNotMatch(queries[0], /COUNT\s*\(/i);
  assert.match(queries[0], /FROM\s+af_kv/i);
});

test("health probe reports database failure without pretending cron is healthy", async () => {
  const DB = { prepare() { return { first: async () => { throw new Error("D1 unavailable"); } }; } };
  const response = await worker.fetch(new Request("https://worker.example/health"), { DB }, {});
  const body = await response.json();

  assert.equal(body.database, "error");
  assert.equal(body.cron.healthy, false);
  assert.equal(body.cron.age_s, null);
});
