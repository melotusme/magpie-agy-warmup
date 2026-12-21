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
const cards = {};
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
  document.querySelectorAll("input,button").forEach((el) => (el.disabled = v));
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
    ? "已开启 · 按分池开关检查空闲窗口"
    : "已暂停 · 仍可手动预热";
  $("#stamp").textContent = state.changed
    ? "账号状态已变化，请刷新"
    : "额度更新于 " + date(state.checked);
  for (const k in names) {
    const c = cards[k],
      q = state.changed ? {} : state.rows[k] || {};
    c("input").checked = state.config[k + "Auto"];
    c(".desc").textContent = state.config[k];
    c("strong").textContent = percent(q.left);
    c("progress").value = q.left || 0;
    c(".status").textContent = q.status || "等待查询";
    c(".reset").textContent = date(q.reset);
    c(".week").textContent = percent(q.week?.left);
    c(".last").textContent = date(q.at);
    c(".result").textContent = q.at
      ? [q.mode, q.model, q.result].join(" · ")
      : "当前账号暂无预热记录";
  }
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
  const node = $("#card").content.firstElementChild.cloneNode(true);
  $(".grid").append(node);
  const c = (cards[k] = (s) => node.querySelector(s));
  c("h2").textContent = k === "gemini" ? "Gemini" : "Claude / GPT";
  c("h2").tabIndex = 0;
  c("h2").dataset.tip =
    k === "gemini"
      ? "Gemini 系列共享这一额度池。"
      : "Claude 与 GPT 共用额度。预热请求发给 Claude。";
  c("strong").tabIndex = 0;
  c("strong").dataset.tip =
    "五小时剩余额度百分比，来自 agy usage。100% 时才会尝试自动预热。";
  c("progress").setAttribute("aria-label", names[k] + " 五小时剩余");
  c("input").setAttribute("aria-label", names[k] + " 自动预热");
  c("input").onchange = (e) =>
    settings({ ...state.config, [k + "Auto"]: e.target.checked });
  c(".manual").textContent = "手动预热 " + names[k];
  c(".manual").onclick = () => ask(k);
}
$("#auto").onchange = (e) => settings(state.config, e.target.checked);
$("#both").onclick = () => ask("both");
$("#cancel").onclick = () => $("dialog").close();
$("#confirm").onclick = () => {
  $("dialog").close();
  action(pending);
};
$("#refresh").onclick = () => action("refresh");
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
for (const el of document.querySelectorAll("[data-tip]")) {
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
    if (state.busy) message("正在检查额度或预热…");
    else if (state.error) message(state.error, true);
    else if (first) await action("refresh");
    else if ($("#message").textContent === "正在检查额度或预热…")
      message("检查完成");
  } catch {
    message("连接失败，请从本机 Magpie 重新打开插件。", true);
  }
}
lock(true);
update();
setInterval(update, 5000);
