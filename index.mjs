import { randomBytes } from "node:crypto";
import { checks, legacy, install, migrate } from "./schedule.mjs";
import { directory, accountEnv, monitor, probeTier } from "./accounts.mjs";
import { startWithRetry } from "./startup.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  statSync,
  existsSync,
} from "node:fs";
import { join, delimiter } from "node:path";
import { homedir } from "node:os";
import { cycle, preset, pools } from "./engine.mjs";

const file = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const defaults = preset(JSON.parse(file("preset.json")));
const repo = "melotusme/magpie-agy-warmup";
const exec = promisify(execFile);
const env = {
  ...process.env,
  PATH: [
    process.env.PATH,
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]
    .filter(Boolean)
    .join(delimiter),
};
async function pull() {
  try {
    const { stdout } = await exec(
      "gh",
      [
        "api",
        "repos/" + repo + "/contents/preset.json?ref=main",
        "-H",
        "Accept: application/vnd.github.raw+json",
      ],
      { env, timeout: 12000 },
    );
    return preset(JSON.parse(stdout));
  } catch {
    const r = await fetch(
      "https://raw.githubusercontent.com/" + repo + "/main/preset.json",
      { signal: AbortSignal.timeout(10000) },
    );
    if (!r.ok) throw Error();
    return preset(await r.json());
  }
}
async function publish(settings) {
  const endpoint = "repos/" + repo + "/contents/preset.json";
  const gh = async (...args) =>
    (
      await exec("gh", ["api", "--hostname", "github.com", ...args], {
        env,
        timeout: 15000,
      })
    ).stdout;
  const user = JSON.parse(await gh("user"));
  if (user.login.toLowerCase() !== repo.split("/")[0]) throw Error();
  const current = JSON.parse(await gh(endpoint + "?ref=main"));
  const config = preset(settings);
  if (
    JSON.stringify(
      preset(JSON.parse(Buffer.from(current.content, "base64"))),
    ) === JSON.stringify(config)
  )
    return "GitHub 预设已是最新";
  const content = Buffer.from(JSON.stringify(config, null, 2) + "\n").toString(
    "base64",
  );
  await gh(
    endpoint,
    "--method",
    "PUT",
    "-f",
    "branch=main",
    "-f",
    "message=Update AGY warmup preset",
    "-f",
    "sha=" + current.sha,
    "-f",
    "content=" + content,
    "-f",
    "committer[name]=" + user.login,
    "-f",
    "committer[email]=" +
      user.id +
      "+" +
      user.login +
      "@users.noreply.github.com",
  );
  return "已发布到公开仓库，其他电脑可以拉取";
}
let running;
export function serve(dir, port, token) {
  const folder = join(dir, "agy-warmup"),
    cwd = join(folder, "empty"),
    path = join(folder, "state.json");
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  function marker() {
    try {
      return statSync(join(dir, "agy-switched-at")).mtimeMs;
    } catch {
      return 0;
    }
  }
  async function run(a, ...args) {
    let reason = "AGY 未确认请求，请检查模型和登录状态";
    try {
      const { stdout } = await exec("agy", args, {
        env: accountEnv(a, env),
        cwd,
        timeout: 95000,
        maxBuffer: 1024 * 1024,
      });
      const obj = JSON.parse(stdout);
      if (obj.status === "SUCCESS") return obj;
      if (/quota|limit reached/i.test(obj.response))
        reason = "服务端拒绝，额度受限";
      else if (/auth|login|sign.in/i.test(obj.response))
        reason = "登录失效或需要验证";
    } catch (e) {
      if (e.killed) reason = "AGY 请求超时，结果未确认";
      if (e.code === "ENOENT") reason = "未找到 agy 命令";
      if (e.message === "missing home") reason = "账号隔离目录不可用";
    }
    throw Object.assign(Error(reason), { safeReason: reason });
  }
  const s = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { enabled: false, config: defaults, rows: {} };
  s.config = preset(s.config);
  function save() {
    const tmp = path + "." + randomBytes(12).toString("hex") + ".tmp";
    try {
      writeFileSync(tmp, JSON.stringify(s), { mode: 0o600, flag: "wx" });
      renameSync(tmp, path);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }
  const list = directory(dir);
  const active = () => list().find((a) => a.current)?.id;
  const accounts = monitor({
    list,
    save,
    state: s,
    marker,
    plan: (a) => probeTier(accountEnv(a, env), cwd),
    query: async (a) => {
      const { stdout } = await exec("agy", ["usage", "--json"], {
        env: accountEnv(a, env),
        cwd,
        timeout: 45000,
        maxBuffer: 1024 * 1024,
      });
      const result = JSON.parse(stdout);
      if (result.status !== "SUCCESS") throw Error();
      return result;
    },
  });
  let busy = false;
  const available = (a) => a.valid && a.on;
  function describe(a) {
    const schedule = s.schedules?.[a.id] || legacy();
    const job = s.jobs?.[a.id] || { rows: {} };
    const next = {},
      windows = {};
    const paused = !a.valid
      ? "映射异常"
      : !a.on
        ? "账号停用"
        : !s.enabled
          ? "总开关关闭"
          : "";
    for (const k of pools) {
      const times = checks(schedule[k], job.rows[k]);
      for (const w in times)
        times[w] = times[w] && !paused ? Math.max(job.retry || 0, times[w]) : 0;
      windows[k] = times;
      next[k] = Math.min(...Object.values(times).filter(Boolean)) || 0;
      if (!Number.isFinite(next[k])) next[k] = 0;
    }
    return { ...a, schedule, next, windows, paused };
  }
  function record(id, pool, mode, status, reason, replace = false) {
    const entry = {
      id,
      pool,
      mode,
      status,
      reason,
      at: Date.now(),
      model: s.config[pool],
    };
    if (replace) s.history.shift();
    s.history.unshift(entry);
    s.history.length = Math.min(s.history.length, 500);
  }
  async function dispatch(a, cmd) {
    const manual = cmd !== "tick";
    if (!a || !available(a)) {
      if (manual) throw Error("账号停用或映射异常，请先检查 AGY 登录");
      return;
    }
    const desc = describe(a),
      slots = {};
    const job = (s.jobs[a.id] ??= { rows: {} });
    const now = Date.now();
    if (!manual) {
      for (const k of pools) {
        if (!desc.next[k] || desc.next[k] > now) continue;
        const plan = desc.schedule[k],
          times = checks(plan, job.rows[k], now);
        const entries = [];
        if (times.week && times.week <= now)
          entries.push({ weekly: true, time: times.week, rule: plan.weekly });
        if (times.five && times.five <= now)
          entries.push({ time: times.five, rule: plan });
        if (entries.length) slots[k] = entries;
      }
      if (!Object.keys(slots).length) return;
    }
    const mark = marker();
    const valid = () =>
      marker() === mark &&
      list().some(
        (x) =>
          x.id === a.id &&
          available(x) &&
          x.home === a.home &&
          x.current === a.current,
      );
    const mode = manual ? "手动" : "自动";
    job.config = s.config;
    job.key = a.id;
    try {
      const result = await cycle(job, cmd.replace(/-week$/, ""), {
        run: (...args) => run(a, ...args),
        save,
        marker: () => (valid() ? a.id : NaN),
        slots: manual ? undefined : slots,
        schedule: desc.schedule,
        weeklyManual: cmd.endsWith("-week"),
        report: (k, ...args) => record(a.id, k, mode, ...args),
      });
      job.retry = 0;
      save();
      return result;
    } catch (e) {
      const reason = !valid()
        ? "账号已切换，任务中止"
        : e.safeReason || "AGY 额度返回异常，请检查登录状态";
      job.retry = Date.now() + 180000;
      for (const k of pools)
        if (
          manual ? cmd === "both" || k === cmd.replace(/-week$/, "") : slots[k]
        )
          record(a.id, k, mode, "失败", reason);
      save();
      if (manual) throw Error(reason);
    }
  }
  async function act(cmd, data = {}) {
    if (busy) throw Error("上一次操作仍在进行，请稍后重试");
    busy = true;
    try {
      if (!s.schedules) {
        migrate(s, active());
        save();
      }
      if (cmd === "settings") {
        const cfg = preset(data.config);
        if (typeof data.enabled !== "boolean") throw Error("无效的开关");
        s.config = cfg;
        s.enabled = data.enabled;
        save();
        return "已保存本机设置";
      }
      if (cmd === "schedule") {
        const count = install(
          s,
          list(),
          data.id,
          data.plan,
          data.all === true,
          data.share === true,
        );
        save();
        return "已保存 " + count + " 个账号的预热计划";
      }
      if (cmd === "publish") {
        try {
          return await publish(s.config);
        } catch {
          throw Error("发布失败，请检查 gh 登录及仓库权限");
        }
      }
      if (cmd === "pull") {
        try {
          return await pull();
        } catch {
          throw Error("拉取失败，请检查网络或 GitHub CLI 登录");
        }
      }
      if (cmd === "tick") {
        for (const a of list()) await dispatch(a, cmd);
        return;
      }
      return await dispatch(
        list().find((a) => a.id === (data.id || active())),
        cmd,
      );
    } finally {
      busy = false;
    }
  }
  // WebKit gives the sandboxed plugin frame an opaque origin. Explicitly
  // allow requests only to this listener, even when 'self' cannot match.
  const origin = "http://127.0.0.1:" + port;
  const headers = {
    "Access-Control-Allow-Origin": "null",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'self'; connect-src " +
      origin +
      "; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' wails: http://127.0.0.1:* http://localhost:* http://wails.localhost https://wails.localhost",
  };
  const json = (data, status = 200) => Response.json(data, { headers, status });
  const assets = {
    "/": ["app.html", "text/html"],
    "/app.js": ["app.js", "text/javascript"],
    "/app.css": ["app.css", "text/css"],
    "/icon.svg": ["icon.svg", "image/svg+xml"],
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 240,
    reusePort: false,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.headers.get("host") !== url.host || url.origin !== origin)
        return json({}, 403);
      if (url.pathname === "/health")
        return Response.json(
          { service: "agy-warmup" },
          { headers: { ...headers, "Access-Control-Allow-Origin": "*" } },
        );
      if (Object.hasOwn(assets, url.pathname) && req.method === "GET") {
        const [name, type] = assets[url.pathname];
        return new Response(file("page/" + name), {
          headers: { ...headers, "Content-Type": type + "; charset=utf-8" },
        });
      }
      if (req.headers.get("origin") === "null" && req.method === "OPTIONS") {
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "null",
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "x-agy-key,content-type",
          },
        });
      }
      if (
        req.headers.get("x-agy-key") !== token ||
        req.method !== "POST" ||
        ![origin, "null"].includes(req.headers.get("origin"))
      )
        return json({}, 403);
      if (url.pathname === "/status")
        return json({
          enabled: s.enabled,
          config: s.config,
          busy,
          defaults,
          accounts: accounts.cards().map(describe),
          history: s.history || [],
          rows: s.jobs?.[active()]?.rows || {},
        });
      const cmd = url.pathname.slice(1);
      if (cmd === "accounts") {
        try {
          const { id, staleOnly } = await req.json();
          const { count, failed } = await accounts.refresh(
            id,
            staleOnly === true,
          );
          return json({
            result: count
              ? failed
                ? "刷新成功 " + (count - failed) + " 个，失败 " + failed + " 个"
                : "已更新 " + count + " 个账号的额度"
              : "",
            failed,
          });
        } catch {
          return json({ error: "账号刷新失败，请重试" }, 400);
        }
      }
      if (
        ![
          ...pools,
          "gemini-week",
          "claude-week",
          "both",
          "schedule",
          "settings",
          "pull",
          "publish",
        ].includes(cmd)
      )
        return json({}, 404);
      try {
        return json({ result: await act(cmd, await req.json()) });
      } catch (e) {
        return json({ error: e.message }, 400);
      }
    },
  });
  // A replacement host may start before the old listener releases the port.
  // Only a successfully bound service may persist its migration.
  try {
    const current = active();
    if (!s.schedules && current) {
      migrate(s, current);
      save();
    }
  } catch (error) {
    server.stop(true);
    throw error;
  }
  const timer = setInterval(() => {
    if (s.enabled && !busy) act("tick").catch(() => {});
  }, 30000);
  return {
    stop() {
      clearInterval(timer);
      server.stop(true);
    },
  };
}
export default {
  id: "magpie-agy-warmup",
  async server(input, o = {}) {
    if (!running && /^[a-f0-9]{64}$/.test(o.token))
      running = startWithRetry(() =>
        serve(
          input?.directory || join(homedir(), ".config", "magpie"),
          Number(o.port || 3517),
          o.token,
        ),
      );
    return {};
  },
};
