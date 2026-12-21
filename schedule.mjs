const minute = 60000;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function rules(input) {
  const out = {};
  for (const key of ["gemini", "claude"]) {
    const p = input?.[key];
    const r = timing(p);
    if (p.weekly !== undefined) r.weekly = timing(p.weekly);
    if (p.minWeek !== undefined) {
      if (!Number.isInteger(p.minWeek) || p.minWeek < 0 || p.minWeek > 100)
        throw Error("周额度阈值须为 0 到 100 的整数");
      r.minWeek = p.minWeek;
    }
    out[key] = r;
  }
  return out;
}
function timing(p) {
  if (!["off", "reset", "daily", "lead"].includes(p?.mode))
    throw Error("请选择预热模式");
  const r = { mode: p.mode, weekdays: p.weekdays === true };
  if (r.mode === "reset" && p.start) {
    if (
      typeof p.start !== "string" ||
      typeof p.end !== "string" ||
      !clock.test(p.start) ||
      !clock.test(p.end) ||
      p.start === p.end
    )
      throw Error("请设置不同的起止时间");
    r.start = p.start;
    r.end = p.end;
  }
  if (r.mode === "daily" || r.mode === "lead") {
    if (
      !Array.isArray(p.times) ||
      !p.times.length ||
      p.times.length > 24 ||
      !p.times.every((t) => typeof t === "string" && clock.test(t))
    )
      throw Error("请用 24 小时制填写 1 至 24 个时间，例如 06:00,11:00");
    r.times = [...new Set(p.times)].sort();
    if (r.mode === "lead") {
      if (!Number.isInteger(p.lead) || p.lead < 1 || p.lead > 300)
        throw Error("提前时间应为 1 至 300 分钟");
      r.lead = p.lead;
    }
  }
  return r;
}
export function legacy(config = {}) {
  return rules(
    Object.fromEntries(
      ["gemini", "claude"].map((k) => [
        k,
        { mode: config[k + "Auto"] ? "reset" : "off" },
      ]),
    ),
  );
}
function at(base, day, time) {
  const d = new Date(base);
  d.setDate(d.getDate() + day);
  const [h, m] = time.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}
const weekday = (t) => ![0, 6].includes(new Date(t).getDay());
export function allowed(p, t) {
  if (p.weekdays && !weekday(t)) return false;
  if (!p.start) return true;
  const start = at(t, 0, p.start),
    end = at(t, 0, p.end);
  return start < end ? t >= start && t < end : t >= start || t < end;
}
// Fixed slots can catch up for five minutes. The local calendar, not UTC, determines weekdays.
export function due(p, row = {}, now = Date.now()) {
  if (!p || p.mode === "off") return 0;
  if (p.mode === "reset") {
    const base = Math.max(now, row.next || 0, row.guard || 0);
    if (allowed(p, base)) return base;
    for (let day = 0; day <= 8; day++) {
      for (const time of ["00:00", p.start].filter(Boolean)) {
        const t = at(base, day, time);
        if (t > base && allowed(p, t)) return t;
      }
    }
  } else {
    for (let day = -1; day <= 10; day++) {
      for (const time of p.times) {
        const use = at(now, day, time);
        const t = use - (p.lead || 0) * minute;
        if (
          t <= row.slot ||
          t < now - 5 * minute ||
          (p.weekdays && !weekday(use))
        )
          continue;
        return row.guard > t && row.guard <= t + 5 * minute ? row.guard : t;
      }
    }
  }
  return 0;
}
export function migrate(s, current) {
  if (s.schedules) return;
  s.schedules = {};
  s.jobs = {};
  s.history = [];
  if (current) {
    s.schedules[current] = legacy(s.config);
    if (s.owner === current)
      s.jobs[current] = { rows: s.rows, checked: s.checked };
  }
}
export function install(s, accounts, id, plan, all, share) {
  const selected = accounts.find((a) => a.id === id);
  if (!selected) throw Error("账号已变化，请重开计划");
  const clean = rules(plan);
  const targets = all ? accounts : [selected];
  for (const a of targets) {
    s.schedules[a.id] = clean;
    const job = s.jobs[a.id];
    if (job) {
      job.retry = 0;
      for (const r of Object.values(job.rows)) {
        r.next = 0;
        if (r.weekJob) r.weekJob.next = 0;
      }
    }
  }
  if (share) {
    s.config.schedule = clean;
    for (const k in clean)
      s.config[k + "Auto"] =
        clean[k].mode !== "off" ||
        !!(clean[k].weekly && clean[k].weekly.mode !== "off");
  }
  return targets.length;
}

export function checks(plan, row = {}, now = Date.now()) {
  const five = due(plan, row, now);
  const week = due(plan.weekly, row.weekJob, now);
  return { five, week };
}
