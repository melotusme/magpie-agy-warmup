import test from "node:test";
import assert from "node:assert/strict";
import { cycle, preset, hour, readQuota } from "./engine.mjs";
import { readFileSync } from "node:fs";
const defaults = JSON.parse(
  readFileSync(new URL("preset.json", import.meta.url)),
);
function example() {
  const s = { enabled: true, config: { ...defaults }, rows: {} };
  let now = 20 * hour,
    key = 1;
  const calls = [],
    buckets = ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"].map(
      (id) => ({
        id,
        remaining_fraction: 1,
        reset_time: new Date(now + hour).toISOString(),
      }),
    );
  const f = {
    save() {},
    now: () => now,
    marker: () => key,
    async run(...a) {
      if (a[0] === "usage")
        return { command: { data: { groups: [{ buckets }] } } };
      calls.push(a[a.indexOf("--model") + 1]);
    },
  };
  return {
    s,
    f,
    calls,
    buckets,
    advance: (n) => (now += n),
    switch: () => key++,
    run: (cmd) => cycle(s, cmd, f),
  };
}
test("both pools warm once despite moving idle window", async () => {
  const t = example();
  await t.run("tick");
  t.advance(hour);
  await t.run("tick");
  assert.deepEqual(t.calls, [defaults.gemini, defaults.claude]);
  t.advance(5 * hour);
  await t.run("tick");
  assert.equal(t.calls.length, 4);
});
test("active and exhausted pools, manual respects weekly limits", async () => {
  const t = example();
  t.buckets[0].remaining_fraction = 0.7;
  t.buckets[3].remaining_fraction = 0;
  await t.run("tick");
  assert.equal(t.calls.length, 0);
  await t.run("both");
  assert.deepEqual(t.calls, [defaults.gemini]);
  t.buckets[0].remaining_fraction = 0;
  await t.run("gemini");
  assert.equal(t.calls.length, 1);
});
test("off allows manual, pool switch independent", async () => {
  const t = example();
  t.s.enabled = false;
  await t.run("tick");
  assert.equal(t.calls.length, 0);
  await t.run("claude");
  t.s.enabled = true;
  t.s.config.claudeAuto = false;
  t.advance(6 * hour);
  await t.run("tick");
  assert.deepEqual(t.calls, [defaults.claude, defaults.gemini]);
});
test("account marker invalidates stale quota and prevents cross-account dispatch", async () => {
  const t = example(),
    orig = t.f.run;
  t.f.run = (...args) => {
    t.switch();
    return orig(...args);
  };
  await assert.rejects(t.run("both"));
  assert.deepEqual(t.calls, []);
});
test("timeout does not replay", async () => {
  const t = example(),
    orig = t.f.run;
  t.f.run = async (...args) => {
    const o = await orig(...args);
    if (!o) throw Error();
    return o;
  };
  await t.run("both");
  t.advance(hour);
  await t.run("tick");
  assert.equal(t.calls.length, 2);
  assert.match(t.s.rows.gemini.result, /未确认/);
});
test("reject malformed quotas and preset, discard unrelated fields", () => {
  assert.throws(() => readQuota({ command: { data: { groups: [] } } }));
  assert.throws(() => preset({ ...defaults, gemini: "--help" }));
  assert.deepEqual(preset({ ...defaults, enabled: true }), defaults);
});
test("weekly-only account skips unsupported warmup requests", async () => {
  const t = example();
  t.buckets.splice(2);
  t.buckets.shift();
  await t.run("both");
  assert.deepEqual(t.calls, []);
  assert.equal(t.s.rows.gemini.week.left, 1);
});
test("weekly floor applies to manual and timed 5h, equality allowed", async () => {
  for (const cmd of ["both", "tick"]) {
    const t = example();
    t.buckets[1].remaining_fraction = 0.099;
    t.buckets[3].remaining_fraction = 0.1;
    t.f.schedule = { gemini: { minWeek: 10 }, claude: { minWeek: 10 } };
    if (cmd === "tick")
      t.f.slots = Object.fromEntries(
        ["gemini", "claude"].map((k) => [
          k,
          [{ time: t.f.now(), rule: { mode: "daily" } }],
        ]),
      );
    await t.run(cmd);
    assert.deepEqual(t.calls, [defaults.claude]);
  }
  const t = example();
  t.f.schedule = { gemini: { minWeek: 0 }, claude: { minWeek: 20 } };
  t.buckets[1].remaining_fraction = 0;
  t.buckets[3].remaining_fraction = 0.15;
  await t.run("both");
  assert.deepEqual(t.calls, []);
});
test("weekly and 5h share one dispatch and persist distinct reservations", async () => {
  const t = example();
  const tick = () => {
    t.f.slots = {
      claude: [true, false].map((weekly) => ({
        weekly,
        time: t.f.now(),
        rule: { mode: "daily" },
      })),
    };
    return t.run("tick");
  };
  t.buckets[3].reset_time = new Date(t.f.now() + 168 * hour).toISOString();
  assert.match(await tick(), /周 \+ 5H/);
  assert.deepEqual(t.calls, [defaults.claude]);
  assert.equal(t.s.rows.claude.weekJob.slot, t.s.rows.claude.slot);
  t.advance(24 * hour);
  t.f.slots = {
    claude: [{ weekly: true, time: t.f.now(), rule: { mode: "daily" } }],
  };
  await t.run("tick");
  assert.equal(t.calls.length, 1);
  t.advance(144 * hour);
  await tick();
  assert.equal(t.calls.length, 2);
});
test("weekly manual skips in-use week and depleted 5h, supports week-only quotas", async () => {
  const t = example();
  t.f.weeklyManual = true;
  t.buckets[3].remaining_fraction = 0.99;
  await t.run("claude");
  t.buckets[3].remaining_fraction = 1;
  t.buckets[2].remaining_fraction = 0;
  await t.run("claude");
  assert.equal(t.calls.length, 0);
  t.buckets.splice(2, 1);
  await t.run("claude");
  assert.deepEqual(t.calls, [defaults.claude]);
});
