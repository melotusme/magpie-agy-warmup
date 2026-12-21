import test from "node:test";
import assert from "node:assert/strict";
import { rules, due, install, migrate, legacy } from "./schedule.mjs";
import { preset, cycle } from "./engine.mjs";
const at = (day, h = 0, m = 0) => new Date(2026, 11, day, h, m).getTime();
const work = { mode: "reset", weekdays: true, start: "06:00", end: "23:00" };
const daily = { mode: "daily", times: ["06:00", "11:00", "16:00"] };
const lead = { mode: "lead", times: ["01:00"], lead: 120, weekdays: true };
test("reset follows original quota, weekend and exclusive end", () => {
  assert.equal(due(work, { next: at(18, 23) }, at(18, 15)), at(21, 6));
  assert.equal(due(work, {}, at(21, 8)), at(21, 8));
  assert.equal(due(work, { guard: at(21, 13) }, at(21, 8)), at(21, 13));
  assert.equal(due({ mode: "off" }), 0);
});
test("overnight window", () => {
  const night = { mode: "reset", start: "22:00", end: "07:00" };
  assert.equal(due(night, {}, at(22, 1)), at(22, 1));
  assert.equal(due(night, {}, at(22, 7)), at(22, 22));
});
test("lead falls on preceding Sunday, weekdays follow usage date", () => {
  assert.equal(due(lead, {}, at(18, 12)), at(20, 23));
});
test("clock slots: repeat suppression and five minute catch-up", () => {
  assert.equal(due(daily, {}, at(21, 6, 4)), at(21, 6));
  assert.equal(due(daily, { slot: at(21, 6) }, at(21, 6, 4)), at(21, 11));
  assert.equal(due(daily, {}, at(21, 6, 6)), at(21, 11));
  assert.equal(due(daily, { guard: at(21, 11, 1) }, at(21, 11)), at(21, 11, 1));
});
test("invalid schedules rejected, templates contain no identity fields", () => {
  for (const p of [
    { ...daily, times: ["25:30"] },
    { ...lead, lead: 0 },
    { ...work, start: "23:00" },
  ])
    assert.throws(() => rules({ gemini: p, claude: work }));
  const input = { gemini: { ...daily, user: "private" }, claude: work };
  assert.ok(!JSON.stringify(rules(input)).includes("private"));
});
test("migration preserves prior account only, explicit bulk and template", () => {
  const cfg = {
    gemini: "gemini-test",
    claude: "claude-test",
    geminiAuto: true,
    claudeAuto: false,
  };
  const s = { config: cfg, owner: "a", rows: { gemini: { next: 123 } } };
  migrate(s, "a");
  migrate(s, "b");
  assert.equal(s.jobs.a.rows.gemini.next, 123);
  assert.deepEqual(s.schedules.a, legacy(cfg));
  assert.equal(s.schedules.b, undefined);
  const accounts = [{ id: "a" }, { id: "b" }];
  install(s, accounts, "b", { gemini: daily, claude: lead }, false, false);
  assert.equal(s.schedules.a.gemini.mode, "reset");
  assert.equal(s.config.schedule, undefined);
  install(s, accounts, "b", { gemini: work, claude: lead }, true, true);
  assert.deepEqual(s.schedules.a, s.schedules.b);
  assert.deepEqual(preset(s.config).schedule, s.schedules.a);
});
test("scheduled dispatch targets just one pool and never retries same slot", async () => {
  const now = at(21, 6);
  const state = { key: 1, rows: {}, config: { gemini: "gemini-test" } };
  const calls = [],
    history = [];
  await cycle(state, "tick", {
    marker: () => 1,
    save() {},
    now: () => now,
    slots: { gemini: { time: now, rule: daily } },
    report: (...args) => history.push(args),
    run: async (...args) => {
      if (args[0] === "usage")
        return {
          command: {
            data: {
              groups: [
                {
                  buckets: ["gemini-5h", "gemini-weekly"].map((id) => ({
                    id,
                    remaining_fraction: 1,
                  })),
                },
              ],
            },
          },
        };
      calls.push(args[args.indexOf("--model") + 1]);
    },
  });
  assert.deepEqual(calls, ["gemini-test"]);
  assert.equal(history.at(-1)[1], "成功");
  assert.equal(due(daily, state.rows.gemini, now), at(21, 11));
});
test("weekday 06:30 and weekly schedule are independent", () => {
  const morning = { mode: "daily", weekdays: true, times: ["06:30"] };
  const plan = rules({
    gemini: { ...morning, minWeek: 10 },
    claude: { mode: "off", weekly: morning, minWeek: 10 },
  });
  assert.equal(due(plan.claude, {}, at(21, 6, 30)), 0);
  assert.equal(due(plan.claude.weekly, {}, at(18, 6, 36)), at(21, 6, 30));
  assert.equal(due(plan.gemini, {}, at(19)), at(21, 6, 30));
  for (const minWeek of [-1, 101, 2.5, null, "10"])
    assert.throws(() => rules({ ...plan, gemini: { ...morning, minWeek } }));
  assert.throws(() =>
    rules({
      ...plan,
      claude: { mode: "off", weekly: { mode: "daily", times: [] } },
    }),
  );
});
