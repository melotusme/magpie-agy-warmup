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
export function decide(q, now, manual = false, minWeek = 10) {
  if (q.left == null || !Number.isFinite(q.week?.left))
    return ["未提供完整窗口", now + hour];
  if (q.week.left === 0) return ["周额度已耗尽", q.week.reset];
  if (q.week.left < minWeek / 100) {
    const pct = (q.week.left * 100).toFixed(2);
    return [
      "周剩余 " + pct + "%，低于 " + minWeek + "% 保护线",
      q.week.reset > now ? q.week.reset : now + hour,
    ];
  }
  if (q.left === 0) return ["五小时额度已耗尽", q.reset];
  if (manual) return ["send", 0];
  if (q.left < 1) return ["窗口已在使用", q.reset];
  if (q.guard > now) return ["已尝试，等待下一窗口", q.guard];
  return ["send", 0];
}
function weeklyDecision(q, now) {
  const week = q.week;
  if (!Number.isFinite(week?.left)) return ["缺少周额度", now + hour];
  if (week.left < 1)
    return ["本周窗口已在使用", week.reset > now ? week.reset : now + hour];
  if (q.weekJob.guard > now) return ["本周已尝试", q.weekJob.guard];
  if (q.left === 0) return ["五小时额度已耗尽", q.reset];
  if (q.guard > now) return ["近期已尝试", q.guard];
  return ["send", 0];
}
export async function cycle(
  s,
  cmd,
  {
    run,
    save,
    marker,
    now = Date.now,
    slots,
    schedule,
    weeklyManual = false,
    report = () => {},
  },
) {
  const manual = pools.includes(cmd) || cmd === "both";
  const key = marker();
  if (s.key !== key) {
    s.key = key;
    s.rows = {};
    s.checked = 0;
  }
  const threshold = (k) =>
    schedule?.[k]?.minWeek ?? slots?.[k]?.rule?.minWeek ?? 10;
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
    r.weekJob ??= {};
    const [, weekNext] = weeklyDecision(r, now());
    r.weekJob.next = weekNext > now() ? weekNext + 10000 : now() + 60000;
    const [why, next] = decide(r, now(), false, threshold(k));
    r.status = why === "send" ? "窗口空闲" : why;
    r.next = next > now() ? next + 10000 : now() + 60000;
  }
  save();
  const result = [];
  for (const k of targets) {
    check();
    const r = s.rows[k];
    const entries = [slots?.[k] ?? { weekly: weeklyManual }].flat();
    const ready = [],
      skipped = [];
    for (const slot of entries) {
      const row = slot.weekly ? r.weekJob : r;
      const label = slot.weekly ? "周" : "5H";
      if (slot.rule && slot.rule.mode !== "reset") row.slot = slot.time;
      const missed =
        slot.rule &&
        (slot.rule.mode === "reset"
          ? !allowed(slot.rule, now())
          : now() - slot.time > 300000);
      const [why] = missed
        ? ["已过允许时段"]
        : slot.weekly
          ? weeklyDecision(r, now())
          : decide(r, now(), manual, threshold(k));
      if (why === "send") ready.push(label);
      else {
        skipped.push(label + " · " + why);
        report(k, "跳过", skipped.at(-1));
      }
    }
    const name = k === "gemini" ? "Gemini" : "Claude";
    if (!ready.length) {
      save();
      result.push(name + " · " + skipped.join(" / "));
      continue;
    }
    const label = ready.join(" + ") + " · ";
    if (r.week?.left === 1) {
      r.weekJob.guard =
        r.week.reset > now() ? r.week.reset : now() + 7 * 24 * hour;
      r.weekJob.next = r.weekJob.guard;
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
    report(k, "未确认", label + "请求已提交，等待返回");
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
    report(
      k,
      r.result === "请求成功" ? "成功" : "未确认",
      label + r.result,
      true,
    );
    save();
    result.push(name + " · " + label + r.result);
  }
  return result.join(" / ");
}
