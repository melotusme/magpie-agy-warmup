const $ = (s) => document.querySelector(s);
let key = location.hash.slice(1);
try {
  key = key || sessionStorage.getItem("agy");
  if (key) sessionStorage.setItem("agy", key);
  history.replaceState(null, "", location.pathname + location.search);
} catch {}
document.documentElement.classList.toggle(
  "dark",
  location.search.includes("dark"),
);
const names = { gemini: "Gemini", claude: "Claude" };

let target,
  state,
  working = false,
  pending,
  preview;
const percent = (x) => (Number.isFinite(x) ? (x * 100).toFixed(2) + "%" : "—");
const date = (v) =>
  v
    ? new Date(v).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "—";
function message(v, error = false) {
  $("#message").textContent = v;
  $("#message").classList.toggle("error", error);
}
function lock(v) {
  document
    .querySelectorAll(
      ".hero button,.hero input,.poolControls input,.poolControls button,form button",
    )
    .forEach((el) => (el.disabled = v));
}
async function api(cmd, data = {}) {
  const r = await fetch("/" + cmd, {
    method: "POST",
    headers: { "x-agy-key": key, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "连接失效，请从本机 Magpie 重新打开。");
  return d;
}
function edit(config) {
  for (const k in names) $("#" + k).value = config[k];
  preview = config === state.config ? null : config;
  $("#preview").textContent = preview
    ? "预设待保存 · " +
      Object.keys(names)
        .map((k) => names[k] + " " + describeRule(template(config)[k]))
        .join(" / ")
    : "";
}
function plansFor(a) {
  return Object.keys(names).flatMap((k) =>
    ["five", "week"].map((type) => {
      const base = a.schedule[k],
        rule = type === "five" ? base : base.weekly;
      const time = a.windows?.[k]?.[type] || 0;
      const configured = !!rule && rule.mode !== "off";
      return {
        k,
        type,
        rule,
        time,
        configured,
        active: configured && !a.paused && time > 0,
        label: names[k] + (type === "five" ? " 5H" : " 周"),
      };
    }),
  );
}
function planStatus(a) {
  const plans = plansFor(a);
  return plans.some((p) => p.active)
    ? "scheduled"
    : plans.some((p) => p.configured)
      ? "paused"
      : "unplanned";
}
function overview() {
  const { enabled, accounts } = state;
  $("#auto").checked = enabled;
  $("#autoState").textContent = "自动预热 · " + (enabled ? "已开启" : "已关闭");
  $(".hero").classList.toggle("disabled", !enabled);
  const plans = accounts.flatMap(plansFor),
    active = plans.filter((p) => p.active);
  const paused = plans.filter((p) => p.configured && !p.active).length;
  const count = accounts.filter((a) => planStatus(a) === "scheduled").length;
  $("#summary").textContent = enabled
    ? count +
      " 个账号参与 · " +
      active.length +
      " 项计划生效" +
      (paused ? " · " + paused + " 项暂停" : "")
    : "已停止自动检查 · 保留 " + paused + " 项计划";
  const box = $("#overview");
  const signature = JSON.stringify(plans.map((p) => [p.configured, p.active]));
  if (box.dataset.signature === signature) return;
  box.dataset.signature = signature;
  box.replaceChildren();
  for (const k in names)
    for (const type of ["five", "week"]) {
      const group = plans.filter((p) => p.k === k && p.type === type);
      const n = group.filter((p) => p.active).length,
        held = group.filter((p) => p.configured && !p.active).length;
      const badge = add(
        box,
        "span",
        "signal " + (n ? "live" : held ? "held" : ""),
      );
      add(badge, "strong", "", names[k] + (type === "five" ? " 5H" : " 周"));
      add(badge, "span", "", n ? "已开 " + n : held ? "暂停 " + held : "未开");
      bindTip(
        badge,
        "全部 Google 账号中，" +
          n +
          " 个账号已开启此计划，" +
          held +
          " 个暂停。到点检查额度，实际发送结果见预热历史。",
      );
    }
}
function render() {
  overview();
  for (const k in names) {
    const q = state.rows[k],
      box = $("#controls-" + k);
    const current = state.accounts.find((a) => a.current);
    box.querySelector("b").textContent = "当前 " + names[k];
    box.querySelector("button").disabled = !current?.on;
    box.querySelector("small").textContent =
      state.config[k] +
      " · " +
      (current ? describeRule(current.schedule[k]) : "未识别账号") +
      (q?.at ? " · " + date(q.at) + " " + q.mode + " " + q.result : "");
  }
  accounts.update(state.accounts);
  eventsList.update(
    state.history.map((x) => ({
      ...x,
      checked: x.at,
      plan: names[x.pool],
      user: state.accounts.find((a) => a.id === x.id)?.user || "已移除账号",
    })),
  );
  $("#shared").textContent =
    "本机模板 · " +
    Object.keys(names)
      .map((k) => names[k] + " " + describeRule(template(state.config)[k]))
      .join(" / ");
  lock(working || state.busy);
  if (!state.accounts.some((a) => a.current && a.on && a.valid))
    document
      .querySelectorAll(".poolControls button,#both")
      .forEach((b) => (b.disabled = true));
}
async function action(cmd, data) {
  if (working) return;
  working = true;
  lock(true);
  message(
    cmd === "refresh"
      ? "正在读取额度…"
      : cmd === "settings"
        ? "保存中…"
        : "正在处理，请稍候…",
  );
  try {
    const { result } = await api(cmd, data);
    state = await api("status");
    if (cmd === "pull") edit(result);
    if (cmd === "settings" && data.saveModels) edit(state.config);
    message(cmd === "pull" ? "已拉取，保存后生效" : result);
  } catch (e) {
    message(e.message, true);
  } finally {
    working = false;
    render();
  }
}
function settings(config, enabled = state.enabled, saveModels = false) {
  return action("settings", { config, enabled, saveModels });
}
function ask(k, id) {
  target = state.accounts.find(
    (a) => a.id === (id || state.accounts.find((a) => a.current)?.id),
  );
  if (!target) return message("找不到当前账号", true);
  pending = k;
  $("#confirmText").textContent =
    "向 " +
    target.user +
    " 的 " +
    (k.endsWith("-week")
      ? names[k.split("-")[0]] + " 周预热（仅周满额）"
      : (names[k] || "Gemini 和 Claude") + " 5H 预热") +
    " 各发送一条短请求，消耗真实额度。额度用尽或周剩余低于保护线的池会跳过。";
  $("dialog").showModal();
}
for (const k in names) {
  const box = document.createElement("div");
  box.id = "controls-" + k;
  box.innerHTML =
    "<b></b><small></small><button>手动 5H 预热</button><button>手动周预热</button>";
  $(".poolControls").append(box);
  box.lastElementChild.onclick = () => ask(k + "-week");
  box.querySelector("button").onclick = () => ask(k);
}
$("#auto").onchange = (e) => settings(state.config, e.target.checked);
$("#both").onclick = () => ask("both");
$("#cancel").onclick = () => $("dialog").close();
$("#confirm").onclick = () => {
  $("dialog").close();
  action(pending, pending === "publish" ? {} : { id: target.id });
};
$("#refresh").onclick = () => refreshAccounts();
$("#publish").onclick = () => {
  pending = "publish";
  const cfg = state.config;
  $("#confirmText").textContent =
    "将以下已保存配置公开提交到 melotusme/magpie-agy-warmup 的 main 分支，替换共享预设。需要本机 gh 登录仓库所有者。" +
    Object.keys(names)
      .map((k) => cfg[k] + (cfg[k + "Auto"] ? " · 自动开" : " · 自动关"))
      .join(" / ");
  $("dialog").showModal();
};
$("#pull").onclick = () => action("pull");
$("#restore").onclick = () => edit(state.config);
$("form").onsubmit = (e) => {
  e.preventDefault();
  settings(
    {
      ...(preview || state.config),
      gemini: $("#gemini").value,
      claude: $("#claude").value,
    },
    state.enabled,
    true,
  );
};
const tip = $("#tip");
function bindTip(el, info) {
  el.tabIndex = 0;
  el.dataset.tip = info;
  el.onfocus = el.onmouseenter = () => {
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    tip.style.left =
      Math.max(6, Math.min(r.left, innerWidth - tip.offsetWidth - 8)) + "px";
    tip.style.top =
      (r.top > tip.offsetHeight + 12
        ? r.top - tip.offsetHeight - 7
        : r.bottom + 6) + "px";
  };
  el.onblur = el.onmouseleave = () => (tip.hidden = true);
}
async function update() {
  if (working) return;
  try {
    const next = await api("status");
    if (working) return;
    const first = !state;
    state = next;
    render();
    if (first) edit(state.config);
    if (first) refreshAccounts(null, true);
    if (state.busy) message("正在检查额度或预热…");
    else if (state.error) message(state.error, true);
    else if ($("#message").textContent === "正在检查额度或预热…")
      message("检查完成");
  } catch {
    $("#autoState").textContent = "自动预热 · 连接中断";
    $("#summary").textContent = "下方为上次读取的状态";
    $("#auto").disabled = true;
    message("连接失败，请从本机 Magpie 重新打开插件。", true);
  }
}
const nav = $("#accounts nav").cloneNode(true);
for (const el of nav.querySelectorAll("[id]")) el.id = "h" + el.id;
$("#events").append(nav);
const eventsList = cardList("agy.history.v1", null, true);
const accounts = cardList("agy.accounts.v1", refreshAccounts);
lock(true);
update();
setInterval(update, 5000);

async function refreshAccounts(id = null, staleOnly = false) {
  const button = $("#refresh");
  if (!id) {
    button.disabled = true;
    button.textContent = "刷新中…";
  }
  const timer = setInterval(update, 1200);
  try {
    if (!staleOnly)
      message(id ? "正在刷新该账号的额度和套餐…" : "正在刷新全部 Google 账号…");
    const { result, failed } = await api("accounts", { id, staleOnly });
    if (result) message(result, !!failed);
  } catch (e) {
    message(e.message, true);
  } finally {
    clearInterval(timer);
    if (!id) {
      button.disabled = false;
      button.textContent = "刷新全部";
    }
    update();
  }
}
function stamp(v) {
  return v
    ? new Date(v).toLocaleString("zh-CN", { hour12: false })
    : "尚未获取";
}
function timeLeft(v) {
  if (!v) return "重置时间未知";
  const n = Math.ceil((v - Date.now()) / 60000);
  if (n <= 0) return "已到期，待刷新";
  return (
    (n >= 1440 ? Math.floor(n / 1440) + "天 " : "") +
    (n >= 60 ? (Math.floor(n / 60) % 24) + "时 " : "") +
    (n % 60) +
    "分后重置"
  );
}
function add(parent, tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text != null) e.textContent = text;
  parent.append(e);
  return e;
}
function quotaCell(row, q, label, pool) {
  const cell = add(row, "div", "meter");
  const head = add(cell, "div", "line");
  add(head, "small", "", label);
  const v = q.left;
  const value = add(
    head,
    "b",
    "",
    v > 0 && v < 0.0001 ? "<0.01%" : percent(v).replace(".00%", "%"),
  );
  const color =
    v === 0 ? "var(--red)" : v < 0.2 ? "var(--amber)" : "var(--green)";
  cell.style.setProperty("--fill", color);
  if (v < 0.2) value.style.color = color;
  const progress = add(cell, "progress", "");
  progress.max = 1;
  progress.value = v;
  progress.setAttribute("aria-label", pool + label + "剩余");
  const reset = add(cell, "small", "countdown", timeLeft(q.reset));
  if (q.reset) reset.dataset.reset = q.reset;
  bindTip(
    cell,
    pool +
      " · " +
      label +
      "剩余比例来自 AGY，按剩余份额 × 100 计算。" +
      (q.reset ? "本地重置时间 " + stamp(q.reset) : "服务端未给出重置时间。") +
      " 空闲窗口的重置点可能变化。",
  );
}
function card(root, a, refresh) {
  const box = add(root, "article", a.current ? "current" : "");
  const title = add(box, "div", "title");
  const email = add(title, "h2", "", a.user);
  bindTip(email, a.user);
  if (a.current) add(title, "span", "badge now", "当前");
  if (!a.on) add(title, "span", "badge", "已停用");
  const status = planStatus(a);
  const enabled = plansFor(a).filter((p) => p.configured);
  const badge = add(
    title,
    "span",
    "badge " + (status === "scheduled" ? "live" : enabled.length ? "held" : ""),
    status === "scheduled"
      ? "预热已开 · " + enabled.length
      : enabled.length
        ? "预热暂停"
        : "未开预热",
  );
  bindTip(
    badge,
    enabled.length
      ? enabled.map((p) => p.label + " · " + ruleTime(p.rule)).join("；") +
          (a.paused ? "。" + a.paused : "")
      : "该账号未设置自动预热计划。",
  );
  const meta = add(box, "div", "meta");
  const plan = add(meta, "span", "badge tier", a.plan || "套餐未知");
  bindTip(
    plan,
    (a.planAt
      ? "AGY 套餐信息获取于 " + stamp(a.planAt)
      : "来自 Magpie 的套餐缓存，尚未由 AGY 核实。") +
      " · Trial 表示试用或赠送计划。额度以实际返回的窗口为准。",
  );
  if (/trial|试用/i.test(a.plan)) plan.classList.add("trial");
  add(meta, "small", "", a.planAt ? "核实于 " + date(a.planAt) : "未核实");
  const ts = add(box, "small", "stamp", "额度获取于 " + stamp(a.checked));
  bindTip(
    ts,
    "上一次成功获取额度的本地时间。读取缓存或刷新失败不会更改此时间。",
  );
  let count = 0;
  for (const k in names) {
    const q = a.rows?.[k];
    if (!q || (q.left == null && !q.week)) continue;
    count++;
    const row = add(box, "div", "quota");
    const head = add(row, "div", "model " + k);
    add(head, "span", "mark", k === "gemini" ? "✦" : "✳");
    add(head, "b", "", names[k]);
    bindTip(
      head,
      k === "claude"
        ? "Claude 与 GPT 共用 AGY 的第三方额度池。"
        : "Gemini 系列使用该池的额度。",
    );
    if (q.left != null) quotaCell(row, q, "5 小时", names[k]);
    if (q.week) quotaCell(row, q.week, "每周", names[k]);
    if (q.left == null || !q.week) row.classList.add("single");
  }
  if (!count)
    add(box, "p", "none", a.refreshing ? "正在读取额度…" : "暂无额度数据");
  const plans = add(box, "div", "planlines");
  for (const p of enabled) {
    const { k, type, time, rule, active } = p;
    const limit = a.schedule[k].minWeek ?? 10,
      left = a.rows?.[k]?.week?.left;
    const low = type === "five" && (left === 0 || left < limit / 100);
    const row = add(
      plans,
      "div",
      "window " + (active && !low ? "live" : "held"),
    );
    const heading = add(row, "div", "line");
    add(heading, "strong", "", p.label);
    add(
      heading,
      "strong",
      "",
      !active
        ? "暂停 · " + (a.paused || "等待调度")
        : low
          ? "周额度保护中"
          : "已开启",
    );
    add(
      row,
      "small",
      "",
      ruleTime(rule) +
        (active
          ? " · " + (time > Date.now() ? "下次检查 " + date(time) : "等待检查")
          : ""),
    );
    bindTip(
      row,
      (type === "five"
        ? "周剩余为零或低于 " +
          limit +
          "% 时跳过，达到非零保护线且 5H 满额才自动发送。"
        : "周剩余 100% 时才尝试，每个周窗口最多一次。") +
        (active ? "本机下次检查时间 " + stamp(time) : "计划已保留，当前暂停。"),
    );
  }
  const off = plansFor(a).filter((p) => !p.configured);
  if (off.length)
    add(
      plans,
      "small",
      "planhead",
      enabled.length
        ? "已关闭 · " + off.map((p) => p.label).join("、")
        : "未开启自动预热 · 可在预热计划中设置",
    );
  const bottom = add(box, "div", "bottom");
  const note = add(
    bottom,
    "small",
    a.failed ? "warn" : "",
    !a.valid
      ? "账号映射异常"
      : a.failed
        ? "刷新失败 · " + date(a.failed) + (a.checked ? "，保留旧值" : "")
        : a.refreshing
          ? "正在核对额度及套餐…"
          : a.checked && Date.now() - a.checked > 300000
            ? "缓存超过 5 分钟"
            : count
              ? "仅显示已返回的窗口"
              : "等待查询",
  );
  bindTip(
    note,
    a.failed
      ? "请检查该账号在 Magpie 中的登录和验证状态，然后单独刷新。"
      : "未返回的窗口不会被记作零额度。刷新只查询 AGY，不切换账号，不发送模型提示词。",
  );
  const planBtn = add(bottom, "button", "schedule", "预热计划");
  planBtn.onclick = () => openPlan(a);
  const manual = add(bottom, "button", "warm", "双池 5H");
  manual.disabled = !a.valid || !a.on;
  manual.onclick = () => ask("both", a.id);
  const btn = add(
    bottom,
    "button",
    "reload",
    a.refreshing ? "刷新中…" : "↻  刷新",
  );
  btn.disabled = a.refreshing;
  btn.onclick = () => {
    btn.disabled = true;
    refresh(a.id);
  };
}
function cardList(key, refresh, history = false) {
  const find = (id) => document.getElementById((history ? "h" : "") + id);
  const mode = history ? find("mode") : null;
  let items = [],
    page = 1,
    previous = "",
    settings = {};
  try {
    settings = JSON.parse(localStorage.getItem(key) || "{}");
  } catch {}
  const size = find("size"),
    sort = find("sort"),
    dir = find("dir"),
    plan = find("plan"),
    filter = find("filter"),
    search = find("search");
  size.value = settings.size || 20;
  sort.value = settings.sort || "current";
  let asc = !!settings.asc;
  function value(a, k) {
    if (k === "current") return +a.current;
    if (["user", "plan", "checked", "status"].includes(k)) return a[k];
    const q = a.rows?.[k.replace("Week", "")];
    return k.endsWith("Week") ? q?.week?.left : q?.left;
  }
  function draw() {
    tip.hidden = true;
    dir.textContent = asc ? "↑ 正序" : "↓ 逆序";
    const term = search.value.toLowerCase().trim();
    const show = items
      .filter((a) => {
        if (history)
          return (
            (!term ||
              [a.user, a.model, a.reason]
                .join(" ")
                .toLowerCase()
                .includes(term)) &&
            (!plan.value || a.plan === plan.value) &&
            (!filter.value || a.status === filter.value) &&
            (!mode.value || a.mode === mode.value)
          );
        const match = {
          [planStatus(a)]: true,
          current: a.current,
          on: a.on,
          off: !a.on,
          failed: !!a.failed,
          low: ["gemini", "geminiWeek", "claude", "claudeWeek"].some(
            (k) => value(a, k) === 0,
          ),
        };
        return (
          (!term || (a.user + " " + a.plan).toLowerCase().includes(term)) &&
          (!plan.value || a.plan === plan.value) &&
          (!filter.value || match[filter.value])
        );
      })
      .sort((a, b) => {
        const x = value(a, sort.value),
          y = value(b, sort.value);
        if (x == null || y == null) return (x == null) - (y == null);
        return (
          (asc ? 1 : -1) *
          (typeof x === "number" ? x - y : String(x).localeCompare(y))
        );
      });
    const n = show.length,
      limit = Number(size.value) || 20,
      total = Math.max(1, Math.ceil(n / limit));
    page = Math.max(1, Math.min(page, total));
    const start = (page - 1) * limit;
    const root = $(history ? ".records" : ".grid");
    root.replaceChildren();
    for (const a of show.slice(start, start + limit))
      history ? historyRow(root, a) : card(root, a, refresh);
    if (!n)
      add(
        root,
        "p",
        "none",
        history
          ? items.length
            ? "没有符合条件的记录"
            : "还没有执行记录"
          : items.length
            ? "没有符合筛选条件的账号"
            : "没有找到 AGY Google 账号，请检查 Magpie 的 agy-cli 登录。",
      );
    find("range").textContent =
      "第 " +
      (n ? start + 1 : 0) +
      "–" +
      Math.min(start + limit, n) +
      " 条，共 " +
      n +
      " 条";
    find("pages").textContent = page + " / " + total;
    find("first").disabled = find("prev").disabled = page === 1;
    find("last").disabled = find("next").disabled = page === total;
  }
  function change() {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ size: size.value, sort: sort.value, asc }),
      );
    } catch {}
    page = 1;
    draw();
  }
  for (const el of [size, sort, filter, plan]) el.onchange = change;
  if (mode) mode.onchange = change;
  search.oninput = change;
  dir.onclick = () => {
    asc = !asc;
    change();
  };
  for (const [id, to] of Object.entries({
    first: () => 1,
    prev: () => page - 1,
    next: () => page + 1,
    last: () => Infinity,
  })) {
    find(id).onclick = () => {
      page = to();
      draw();
    };
  }
  if (!history)
    setInterval(
      () =>
        document
          .querySelectorAll("[data-reset]")
          .forEach((e) => (e.textContent = timeLeft(+e.dataset.reset))),
      15000,
    );
  return {
    update(rows) {
      const sig = Math.floor(Date.now() / 60000) + JSON.stringify(rows);
      if (sig === previous) return;
      previous = sig;
      items = rows;
      const selected = plan.value;
      plan.replaceChildren(new Option(history ? "全部池" : "所有套餐", ""));
      for (const name of new Set(items.map((a) => a.plan).filter(Boolean)))
        plan.add(new Option(name, name));
      if (items.some((a) => a.plan === selected)) plan.value = selected;
      draw();
    },
  };
}
function historyRow(root, a) {
  const row = add(root, "div", "record");
  add(row, "small", "", stamp(a.at));
  add(row, "b", "", a.user);
  const label = add(row, "span", "badge", a.plan + " · " + a.mode);
  bindTip(label, a.model);
  const result = add(
    row,
    "span",
    a.status === "成功" ? "ok" : "",
    a.status + " · " + a.reason,
  );
  bindTip(result, "记录的是本机请求结果，额度是否重置以 AGY 返回的窗口为准。");
}
function template(cfg) {
  return (
    cfg.schedule ||
    Object.fromEntries(
      Object.keys(names).map((k) => [
        k,
        { mode: cfg[k + "Auto"] ? "reset" : "off" },
      ]),
    )
  );
}
function describeRule(r) {
  return (
    "周 " +
    ruleTime(r?.weekly) +
    " · 5H " +
    ruleTime(r) +
    " · 周保护 " +
    (r?.minWeek ?? 10) +
    "%"
  );
}
function ruleTime(r) {
  if (!r || r.mode === "off") return "关闭";
  const days = r.weekdays ? "工作日 " : "每天 ";
  if (r.mode === "reset")
    return days + (r.start ? r.start + "–" + r.end + " " : "") + "重置后";
  return (
    days +
    r.times.join("、") +
    (r.mode === "lead" ? " 使用前 " + r.lead + " 分钟" : " 定时")
  );
}
const editor = $("#planner"),
  forms = {};
let editing;
function openPlan(a) {
  editing = a.id;
  $("#scope").value = "five";
  $("#who").textContent = a.user + " · " + (a.plan || "套餐未知");
  $("#all").checked = $("#share").checked = false;
  $("#feedback").textContent = "";
  for (const k in names) forms[k].set(a.schedule[k]);
  editor.showModal();
}
for (const weekly of [true, false])
  for (const k in names) {
    const box = $("#poolForm").content.firstElementChild.cloneNode(true);
    $("#fields").append(box);
    const el = (cls) => box.querySelector("." + cls);
    box.querySelector("legend").textContent =
      names[k] + (weekly ? " · 周预热" : " · 5H 预热");
    box.dataset.pool = k;
    box.dataset.window = weekly ? "week" : "five";
    el("threshold").hidden = el("levels").hidden = weekly;
    const show = () => {
      const mode = el("mode").value;
      el("days").hidden = mode === "off";
      el("range").hidden = mode !== "reset";
      el("bounds").hidden = !el("limited").checked;
      el("fixed").hidden = !["daily", "lead"].includes(mode);
      el("early").hidden = mode !== "lead";
      el("fixed").querySelector("span").textContent =
        mode === "lead" ? "预计使用时间（逗号分隔）" : "预热时间（逗号分隔）";
      el("hint").textContent =
        mode === "reset"
          ? "可跨午夜，结束时刻不执行。"
          : mode === "lead"
            ? "按使用日判断工作日，可提前到前一天。"
            : mode === "daily"
              ? "时间使用 24 小时制。"
              : "仅保留手动预热。";
    };
    for (const b of box.querySelectorAll("[data-level]"))
      b.onclick = () => {
        el("minWeek").value = b.dataset.level;
      };
    el("mode").onchange = el("limited").onchange = show;
    forms[k] ??= {};
    forms[k][weekly ? "week" : "five"] = {
      set(r, keepLimit = false) {
        if (!keepLimit) el("minWeek").value = r.minWeek ?? 10;
        el("mode").value = r.mode;
        el("weekdays").checked = !!r.weekdays;
        el("limited").checked = !!r.start;
        el("start").value = r.start || "06:00";
        el("end").value = r.end || "23:00";
        el("times").value = r.times?.join(", ") || "06:00, 11:00, 16:00";
        el("lead").value = r.lead || 60;
        show();
      },
      get() {
        const mode = el("mode").value;
        const minWeek = el("minWeek").valueAsNumber;
        if (!Number.isInteger(minWeek) || minWeek < 0 || minWeek > 100)
          throw Error("周保护线须为 0 到 100 的整数");
        const r = { mode, weekdays: el("weekdays").checked };
        if (!weekly) r.minWeek = minWeek;
        if (mode === "reset" && el("limited").checked) {
          r.start = el("start").value;
          r.end = el("end").value;
          if (!r.start || !r.end || r.start === r.end)
            throw Error("请设置不同的起止时间");
        }
        if (["daily", "lead"].includes(mode))
          r.times = el("times")
            .value.trim()
            .split(/[,，\s]+/);
        if (mode === "lead") r.lead = Number(el("lead").value);
        return r;
      },
    };
  }
for (const f of Object.values(forms)) {
  f.set = (r) => {
    f.five.set(r);
    f.week.set(r.weekly ?? { mode: "off" });
  };
  f.get = () => ({ ...f.five.get(), weekly: f.week.get() });
}
for (const btn of document.querySelectorAll("[data-quick]"))
  btn.onclick = () => {
    const mode = btn.dataset.quick;
    const rule =
      mode === "morning"
        ? { mode: "daily", weekdays: true, times: ["06:30"] }
        : mode === "three"
          ? {
              mode: "daily",
              weekdays: true,
              times: ["06:30", "11:30", "16:30"],
            }
          : mode === "work"
            ? { mode: "reset", weekdays: true, start: "06:30", end: "23:00" }
            : mode === "lead"
              ? { mode, times: ["09:00"], lead: 60 }
              : { mode };
    if (mode === "split") {
      const morning = { mode: "daily", weekdays: true, times: ["06:30"] },
        off = { mode: "off" };
      forms.gemini.five.set(morning, true);
      forms.gemini.week.set(off);
      forms.claude.five.set(off, true);
      forms.claude.week.set(morning);
      return;
    }
    const scope = $("#scope").value;
    for (const f of Object.values(forms)) {
      if (scope !== "weekly") f.five.set(rule, true);
      if (scope !== "five") f.week.set(rule);
    }
  };
$("#copy").onclick = () => {
  try {
    forms.claude.set(forms.gemini.get());
  } catch (e) {
    $("#feedback").textContent = e.message;
  }
};
$("#closePlan").onclick = () => editor.close();
$("#useTemplate").onclick = () => {
  for (const k in names) forms[k].set(template(state.config)[k]);
};
$("#savePlan").onclick = async () => {
  const btn = $("#savePlan");
  btn.disabled = true;
  try {
    const plan = { gemini: forms.gemini.get(), claude: forms.claude.get() };
    const data = {
      id: editing,
      plan,
      all: $("#all").checked,
      share: $("#share").checked,
    };
    const response = await api("schedule", data);
    editor.close();
    message(response.result);
    await update();
  } catch (e) {
    $("#feedback").textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};
