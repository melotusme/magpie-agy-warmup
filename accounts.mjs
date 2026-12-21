import { readFileSync, statSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { readQuota } from "./engine.mjs";

export function identify(logins, auth) {
  const list = logins.filter(
    (a) => a.agent === "plugin:agy-cli" && typeof a.user === "string" && a.user,
  );
  const accounts = list.map((a) => {
    const meta =
      typeof a.home === "string" && a.home.startsWith("agy-cli#")
        ? auth[a.home]?.metadata
        : null;
    const valid = meta?.email?.toLowerCase() === a.user.toLowerCase();
    const home = valid ? meta.agyHome : undefined;
    const primary = valid && home === undefined;
    const isolated = typeof home === "string" && /^[a-z0-9]{8,32}$/.test(home);
    return {
      id: createHash("sha256").update(a.user.toLowerCase()).digest("hex"),
      user: a.user,
      plan: typeof a.plan === "string" ? a.plan : "",
      on: !!a.on,
      current: primary,
      home: isolated ? home : null,
      valid: primary || isolated,
    };
  });
  const ambiguous = accounts.filter((a) =>
    accounts.some(
      (b) =>
        b !== a &&
        (a.id === b.id ||
          (a.current && b.current) ||
          (a.home && a.home === b.home)),
    ),
  );
  for (const a of ambiguous) a.valid = a.current = false;
  return accounts;
}
export function directory(dir) {
  const paths = ["logins.json", "plugin-auth.json"].map((n) => join(dir, n));
  let last,
    rows = [];
  return () => {
    try {
      const tag = paths.map((p) => statSync(p).mtimeMs).join("/");
      if (tag !== last) {
        // Only the account identity and isolated home mapping survive this read.
        rows = identify(
          ...paths.map((p) => JSON.parse(readFileSync(p, "utf8"))),
        );
        last = tag;
      }
      return rows;
    } catch {
      return [];
    }
  };
}
export function accountEnv(a, env) {
  if (!a.valid) throw Error("missing mapping");
  if (a.current) return env;
  const base = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  for (const folder of ["agy-bridge", "magpie-agy-bridge"]) {
    const home = join(base, folder, "accounts", a.home);
    try {
      if (lstatSync(home).isDirectory())
        return {
          ...env,
          HOME: home,
          ...(process.platform === "win32" ? { USERPROFILE: home } : {}),
          SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
        };
    } catch {}
  }
  throw Error("missing home");
}
export function monitor({ list, query, save, state, marker, plan }) {
  const jobs = new Map();
  const cache = (state.snapshots ??= {});
  function cards() {
    return list().map(({ home, valid, ...a }) => {
      let snapshot = cache[a.id] || {};
      const job = state.jobs?.[a.id];
      if (job?.checked && job.checked >= (snapshot.checked || 0)) {
        snapshot = {
          ...snapshot,
          rows: job.rows,
          checked: job.checked,
          failed: snapshot.failed > job.checked ? snapshot.failed : 0,
        };
      }
      return { ...a, ...snapshot, valid, refreshing: jobs.has(a.id) };
    });
  }
  async function read(a, staleOnly) {
    const mark = marker();
    let snapshot;
    try {
      const rows = readQuota(await query(a), true);
      if (
        mark !== marker() ||
        !list().some(
          (b) =>
            b.valid &&
            a.id === b.id &&
            a.home === b.home &&
            a.current === b.current,
        )
      )
        throw Error();
      snapshot = { ...cache[a.id], checked: Date.now(), rows, failed: 0 };
    } catch {
      snapshot = { ...cache[a.id], failed: Date.now() };
    }
    cache[a.id] = snapshot;
    save();
    if (
      plan &&
      a.valid &&
      (!staleOnly || !(snapshot.planAt > Date.now() - 86400000))
    ) {
      try {
        const name = await plan(a);
        if (
          name &&
          mark === marker() &&
          list().some((b) => b.id === a.id && b.valid && b.home === a.home)
        ) {
          snapshot.plan = name;
          snapshot.planAt = Date.now();
          save();
        }
      } catch {}
    }
    return !snapshot.failed;
  }
  async function refresh(id, staleOnly = false) {
    const selected = cards().filter(
      (a) =>
        (!id || a.id === id) &&
        (!staleOnly ||
          Math.max(a.checked || 0, a.failed || 0) < Date.now() - 300000),
    );
    if (id && !selected.length) throw Error("账号已变更，请重新打开页面");
    let failed = 0;
    const queue = selected.slice();
    const worker = async () => {
      while (queue.length) {
        const item = queue.shift();
        const a = list().find((x) => x.id === item.id);
        if (!a) {
          failed++;
          continue;
        }
        if (!jobs.has(a.id))
          jobs.set(
            a.id,
            read(a, staleOnly).finally(() => jobs.delete(a.id)),
          );
        if (!(await jobs.get(a.id))) failed++;
      }
    };
    await Promise.all([worker(), worker()]);
    return { count: selected.length, failed };
  }
  return { cards, refresh };
}

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
export function tierName(tier) {
  const name =
    typeof tier?.name === "string" ? tier.name.trim().slice(0, 90) : "";
  const base = {
    "g1-pro-tier": "Google AI Pro",
    "g1-ultra-tier": "Google AI Ultra",
    "g1-ultra-lite-tier": "Google AI Ultra Lite",
  }[tier?.id];
  if (name) return name;
  if (base) return base + " · 子类型未确认";
  return "";
}
// Ask only for ACP session metadata. Never send a prompt or enable client tools.
export function probeTier(env, cwd) {
  return new Promise((resolve) => {
    const child = spawn(
      "agy",
      ["acp", "--include-default-customizations=false", "--disable-telemetry"],
      { cwd, env, stdio: ["pipe", "pipe", "ignore"] },
    );
    const lines = createInterface({ input: child.stdout });
    let name = "",
      done = false;
    const timeout = setTimeout(finish, 18000);
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      child.kill();
      resolve(name);
    }
    child.once("error", finish);
    child.once("close", finish);
    child.stdin.on("error", finish);
    function send(id, method, params) {
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    }
    let close = false;
    lines.on("line", (line) => {
      if (done) return;
      try {
        const { id, result, error } = JSON.parse(line);
        if (error) return finish();
        if (id === 1) {
          close = !!result.agentCapabilities?.sessionCapabilities?.close;
          send(2, "session/new", { cwd, mcpServers: [] });
        } else if (id === 2) {
          name = tierName(result?._meta?.antigravity?.tier);
          if (close && result?.sessionId)
            send(3, "session/close", { sessionId: result.sessionId });
          else finish();
        } else if (id === 3) finish();
      } catch {
        finish();
      }
    });
    send(1, "initialize", {
      protocolVersion: 1,
      clientInfo: { name: "agy-warmup", version: "1.3.0" },
      clientCapabilities: {
        terminal: false,
        fs: { readTextFile: false, writeTextFile: false },
      },
    });
  });
}
