import { rules, allowed } from "./schedule.mjs";
export const pools = ["gemini", "claude"];
export const hour = 3600000;
export function preset(x) {
  const result = {};
  for (const k of pools) {
    if (
      typeof x?.[k] !== "string" ||
      !new RegExp("^" + k + "-[a-z0-9.-]{1,96}$").test(x[k]) ||
      typeof x[k + "Auto"] !== "boolean"
    )
      throw Error("预设中的模型或开关无效");
    result[k] = x[k];
    result[k + "Auto"] = x[k + "Auto"];
  }
  if (x.schedule) result.schedule = rules(x.schedule);
  return result;
}
export function readQuota(obj, partial = false) {
  const data = obj.command.data.groups.flatMap((g) => g.buckets);
  function bucket(id) {
    const b = data.find((b) => b.id === id);
    if (!b && partial) return null;
    const left = b?.remaining_fraction,
      reset = Date.parse(b?.reset_time) || 0;
    if (!Number.isFinite(left) || left < 0 || left > 1)
      throw Error("额度字段不完整");
    return { left, reset };
  }
  const result = Object.fromEntries(
    pools.map((k) => {
      const prefix = k === "gemini" ? "gemini" : "3p";
      return [
        k,
        {
          left: null,
          reset: 0,
          ...bucket(prefix + "-5h"),
          week: bucket(prefix + "-weekly"),
        },
      ];
    }),
  );
  if (!Object.values(result).some((q) => q.left != null || q.week))
    throw Error("无可用窗口");
  return result;
}
export function decide(q, now, manual = false) {
  if (q.left == null || !q.week) return ["未提供完整窗口", now + hour];
  if (q.week.left === 0) return ["周额度已耗尽", q.week.reset];
  if (q.left === 0) return ["五小时额度已耗尽", q.reset];
  if (manual) return ["send", 0];
  if (q.left < 1) return ["窗口已在使用", q.reset];
  if (q.guard > now) return ["已尝试，等待下一窗口", q.guard];
  return ["send", 0];
}
export async function cycle(
  s,
  cmd,
  { run, save, marker, now = Date.now, slots, report = () => {} },
) {
  const manual = pools.includes(cmd) || cmd === "both";
  const key = marker();
  if (s.key !== key) {
    s.key = key;
    s.rows = {};
    s.checked = 0;
  }
  const targets = pools.filter((k) =>
    manual
      ? cmd === "both" || cmd === k
      : slots
        ? !!slots[k]
        : cmd === "tick" &&
          s.enabled &&
          s.config[k + "Auto"] &&
          (s.rows[k]?.next || 0) <= now(),
  );
  if (cmd === "tick" && !targets.length) return;
  const quotas = readQuota(await run("usage", "--json"), true);
  function check() {
    if (key !== marker()) throw Error("账号切换中，请刷新");
  }
  check();
  s.checked = now();
  for (const k of pools) {
    const r = (s.rows[k] = { ...s.rows[k], ...quotas[k] });
    const [why, next] = decide(r, now());
    r.status = why === "send" ? "窗口空闲" : why;
    r.next = next > now() ? next + 10000 : now() + 60000;
  }
  save();
  const result = [];
  for (const k of targets) {
    check();
    const r = s.rows[k];
    const slot = slots?.[k];
    if (slot && slot.rule.mode !== "reset") r.slot = slot.time;
    const missed =
      slot &&
      (slot.rule.mode === "reset"
        ? !allowed(slot.rule, now())
        : now() - slot.time > 300000);
    const [why] = missed ? ["已过允许时段"] : decide(r, now(), manual);
    const name = k === "gemini" ? "Gemini" : "Claude";
    if (why !== "send") {
      report(k, "跳过", why);
      save();
      result.push(name + " · " + why);
      continue;
    }
    // Reserve before dispatch so a host reload or timeout cannot replay a request.
    Object.assign(r, {
      at: now(),
      guard: now() + 5 * hour,
      next: now() + 120000,
      model: s.config[k],
      result: "未确认",
      mode: manual ? "手动" : "自动",
      status: "等待额度回读",
    });
    report(k, "未确认", "请求已提交，等待返回");
    save();
    try {
      await run(
        "--no-server",
        "--disable-slash-commands",
        "--model",
        r.model,
        "--output-format",
        "json",
        "-p",
        "Reply only OK. Do not use tools.",
      );
      r.result = "请求成功";
    } catch (e) {
      r.result = e.safeReason || "未确认，请检查 agy 登录和模型可用性";
    }
    report(k, r.result === "请求成功" ? "成功" : "未确认", r.result, true);
    save();
    result.push(name + " · " + r.result);
  }
  return result.join(" / ");
}
