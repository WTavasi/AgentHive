// Run with: node --test agenthive/tests/sim.test.mjs   (pytest runs it too, if Node is installed)
import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserTown, seededRandom } from "../static/assets/sim.js";

const town = (options = {}) => new BrowserTown({ random: seededRandom(7), ...options });
const placement = (t) => Object.fromEntries([...t.pods].flatMap(([pod, p]) => [...p.agents.keys()].map((id) => [id, pod])));

function assertSettled(t) {
  const where = placement(t);
  assert.equal(Object.keys(where).length, Object.keys(t.roster).length, "every agent is held exactly once");
  for (const [id, pod] of Object.entries(where)) assert.equal(pod, t.ring.owner(id));
}

test("agents start where the ring puts them", () => assertSettled(town()));

test("adding a server hands agents over live and moves fewer than hash % N", () => {
  const t = town();
  t.addPod();
  t.advance(1500);
  assertSettled(t);
  const r = t.lastRebalance;
  assert.ok(r.moved > 0 && r.moved < r.moved_modulo);
  assert.equal(r.handoffs, r.moved);
  assert.equal(r.lost_ticks, 0);
});

test("draining a server loses nothing", () => {
  const t = town();
  const before = Object.keys(placement(t)).length;
  t.drainPod("hive-1");
  t.advance(1500);
  assertSettled(t);
  assert.equal(Object.keys(placement(t)).length, before);
  assert.equal(t.lastRebalance.lost_ticks, 0);
  assert.ok(!t.pods.has("hive-1"));
});

test("a crash costs memories, and the same agents go home when the server returns", () => {
  const t = town();
  const before = placement(t);
  t.crashPod("hive-1");
  t.advance(3000);
  assertSettled(t);
  assert.ok(t.lastRebalance.restores > 0);
  assert.ok(t.lastRebalance.lost_ticks > 0);
  t.advance(9000);
  assert.deepEqual(placement(t), before);
});

test("the town survives losing every server", () => {
  const t = town({ pods: 1 });
  t.crashPod("hive-0");
  t.advance(3000);
  assert.throws(() => t.inspect(Object.keys(t.roster)[0]), /down/);
  t.advance(9000);
  assertSettled(t);
});

test("overlapping crashes, drains and additions still settle", () => {
  const t = town();
  t.crashPod("hive-0");
  t.addPod();
  t.advance(500);
  t.drainPod("hive-2");
  t.advance(400);
  t.crashPod("hive-1");
  t.advance(20000);
  assertSettled(t);
});

test("the last running server cannot be drained", () => {
  assert.throws(() => town({ pods: 1 }).drainPod("hive-0"), /only server/);
});
