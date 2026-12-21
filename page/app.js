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

let state,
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
        .map((k) => names[k] + (config[k + "Auto"] ? " 自动开" : " 自动关"))
        .join(" / ")
    : "";
}
function render() {
  $("#auto").checked = state.enabled;
  $("#summary").textContent = state.enabled
    ? "仅预热当前 AGY 账号 · 五小时窗口空闲时触发"
    : "已暂停 · 仍可手动预热当前账号";
  for (const k in names) {
    const q = state.rows[k],
      box = $("#controls-" + k);
    box.querySelector("input").checked = state.config[k + "Auto"];
    box.querySelector("small").textContent =
      state.config[k] +
      (q?.at ? " · " + date(q.at) + " " + q.mode + " " + q.result : "");
  }
  accounts.update(state.accounts);
  lock(working || state.busy);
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
function ask(k) {
  pending = k;
  $("#confirmText").textContent =
    "向当前账号的 " +
    (names[k] || "Gemini 和 Claude") +
    " 各发送一条短请求，消耗真实额度。额度用尽的池会跳过。";
  $("dialog").showModal();
}
for (const k in names) {
  const box = document.createElement("div");
  box.id = "controls-" + k;
  box.innerHTML =
    '<label class="switch"><input type="checkbox" role="switch"><i></i>' +
    names[k] +
    " 自动</label><small></small><button>手动预热 " +
    names[k] +
    "</button>";
  $(".poolControls").append(box);
  box.querySelector("input").onchange = (e) =>
    settings({ ...state.config, [k + "Auto"]: e.target.checked });
  box.querySelector("button").onclick = () => ask(k);
}
$("#auto").onchange = (e) => settings(state.config, e.target.checked);
$("#both").onclick = () => ask("both");
$("#cancel").onclick = () => $("dialog").close();
$("#confirm").onclick = () => {
  $("dialog").close();
  action(pending);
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
    message("连接失败，请从本机 Magpie 重新打开插件。", true);
  }
}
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
function cardList(key, refresh) {
  let items = [],
    page = 1,
    previous = "",
    settings = {};
  try {
    settings = JSON.parse(localStorage.getItem(key) || "{}");
  } catch {}
  const size = $("#size"),
    sort = $("#sort"),
    dir = $("#dir"),
    plan = $("#plan"),
    filter = $("#filter"),
    search = $("#search");
  size.value = settings.size || 20;
  sort.value = settings.sort || "current";
  let asc = !!settings.asc;
  function value(a, k) {
    if (k === "current") return +a.current;
    if (["user", "plan", "checked"].includes(k)) return a[k];
    const q = a.rows?.[k.replace("Week", "")];
    return k.endsWith("Week") ? q?.week?.left : q?.left;
  }
  function draw() {
    tip.hidden = true;
    dir.textContent = asc ? "↑ 正序" : "↓ 逆序";
    const term = search.value.toLowerCase().trim();
    const show = items
      .filter((a) => {
        const match = {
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
    const root = $(".grid");
    root.replaceChildren();
    for (const a of show.slice(start, start + limit)) card(root, a, refresh);
    if (!n)
      add(
        root,
        "p",
        "none",
        items.length
          ? "没有符合筛选条件的账号"
          : "没有找到 AGY Google 账号，请检查 Magpie 的 agy-cli 登录。",
      );
    $("#range").textContent =
      "第 " +
      (n ? start + 1 : 0) +
      "–" +
      Math.min(start + limit, n) +
      " 条，共 " +
      n +
      " 条";
    $("#pages").textContent = page + " / " + total;
    $("#first").disabled = $("#prev").disabled = page === 1;
    $("#last").disabled = $("#next").disabled = page === total;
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
    $("#" + id).onclick = () => {
      page = to();
      draw();
    };
  }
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
      plan.replaceChildren(new Option("所有套餐", ""));
      for (const name of new Set(items.map((a) => a.plan).filter(Boolean)))
        plan.add(new Option(name, name));
      if (items.some((a) => a.plan === selected)) plan.value = selected;
      draw();
    },
  };
}
