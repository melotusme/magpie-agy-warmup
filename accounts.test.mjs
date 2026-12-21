import test from "node:test";
import assert from "node:assert/strict";
import { identify, monitor, tierName } from "./accounts.mjs";
import { startWithRetry } from "./startup.mjs";
const list = () =>
  identify(
    [
      { agent: "plugin:agy-cli", user: "one", home: "agy-cli#a" },
      { agent: "plugin:agy-cli", user: "two", home: "agy-cli#b" },
      { agent: "codex", user: "other" },
    ],
    {
      "agy-cli#a": { metadata: { email: "one" } },
      "agy-cli#b": { metadata: { email: "two", agyHome: "abcd1234" } },
    },
  );
test("Only AGY Google identities, no fallback for invalid home", () => {
  assert.deepEqual(
    list().map((a) => a.current),
    [true, false],
  );
  assert.equal(
    identify([{ agent: "plugin:agy-cli", home: "agy-cli#b", user: "other" }], {
      "agy-cli#b": { metadata: { email: "two" } },
    })[0].valid,
    false,
  );
});
test("Trial is distinct even with the same Pro ID", () => {
  const id = "g1-pro-tier";
  assert.equal(
    tierName({ id, name: "Google AI Pro · Trial" }),
    "Google AI Pro · Trial",
  );
  assert.match(tierName({ id }), /未确认/);
});
test("Only weekly on Starter, independent reads, failures retain the original time", async () => {
  let fail = false,
    calls = 0;
  const m = monitor({
    list,
    state: {},
    marker: () => 0,
    save() {},
    query: async () => {
      calls++;
      if (fail) throw Error();
      return {
        command: {
          data: {
            groups: [
              { buckets: [{ id: "gemini-weekly", remaining_fraction: 0.42 }] },
            ],
          },
        },
      };
    },
    plan: async () => "Starter",
  });
  const id = list()[1].id;
  await Promise.all([m.refresh(id), m.refresh(id)]);
  assert.equal(calls, 1);
  const [other, a] = m.cards();
  assert.equal(other.checked, undefined);
  assert.equal(a.plan, "Starter");
  assert.equal(a.rows.gemini.week.left, 0.42);
  assert.equal(a.rows.gemini.left, null);
  assert.equal(a.rows.claude.week, null);
  fail = true;
  assert.equal((await m.refresh(id)).failed, 1);
  assert.equal(m.cards()[1].checked, a.checked);
  assert.equal((await m.refresh(null, true)).count, 1);
});
test("temporary port conflict recovers without restart", () => {
  let tries = 0,
    retry;
  const service = startWithRetry(
    () => {
      if (++tries < 2) throw Object.assign(Error(), { code: "EADDRINUSE" });
    },
    (fn) => (retry = fn),
  );
  retry();
  assert.equal(tries, 2);
  service.stop();
});
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { serve } from "./index.mjs";
test(
  "a blocked host cannot write the migration, the new listener migrates once",
  { skip: !globalThis.Bun },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-test-"));
    const held = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = held.port,
      folder = join(root, "agy-warmup"),
      path = join(folder, "state.json");
    let service;
    try {
      mkdirSync(folder);
      const data = JSON.stringify({
        enabled: false,
        config: JSON.parse(readFileSync("preset.json", "utf8")),
        rows: {},
      });
      writeFileSync(path, data);
      writeFileSync(
        join(root, "logins.json"),
        JSON.stringify([
          {
            user: "fixture",
            agent: "plugin:agy-cli",
            home: "agy-cli#first",
            on: true,
          },
        ]),
      );
      writeFileSync(
        join(root, "plugin-auth.json"),
        JSON.stringify({ "agy-cli#first": { metadata: { email: "fixture" } } }),
      );
      assert.throws(() => serve(root, port, "test"), /in use/);
      assert.equal(readFileSync(path, "utf8"), data);
      await held.stop(true);
      service = serve(root, port, "test");
      const base = "http://127.0.0.1:" + port;
      const response = await fetch(base);
      const csp = response.headers.get("content-security-policy");
      assert.equal(csp.match(/connect-src ([^;]+)/)?.[1], base);
      const status = (key) => fetch(base + "/status", {
        method: "POST", headers: { Origin: "null", "x-agy-key": key },
      });
      assert.equal((await status("invalid")).status, 403);
      assert.equal((await status("test")).status, 200);
      assert.equal(
        Object.keys(JSON.parse(readFileSync(path, "utf8")).schedules).length,
        1,
      );
      assert.equal(
        readdirSync(folder).some((x) => x.endsWith(".tmp")),
        false,
      );
    } finally {
      service?.stop();
      await held.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
);
