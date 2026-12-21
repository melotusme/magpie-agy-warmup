(async () => {
  const theme = await window.magpie.ready;
  const o = (await window.magpie.options.get()) || {};
  if (!/^[a-f0-9]{64}$/.test(o.token)) {
    o.token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("");
    o.port = Number(o.port) || 3517;
    await window.magpie.options.set(o);
    location.reload();
    return;
  }
  const port = Number(o.port || 3517);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid local service port");

  // Magpie restricts the bootstrap document to connect-src 'self'.
  // Navigate first. Only the local service page can fetch its own API.
  const target = new URL("http://127.0.0.1:" + port + "/");
  target.searchParams.set("theme", theme?.dark ? "dark" : "light");
  target.hash = o.token;
  const msg = document.querySelector("#msg");
  const retry = document.createElement("button");
  retry.textContent = "重新连接";
  retry.hidden = true;
  msg.after(retry);

  const delays = [1500, 2500, 4000, 8000, 16000, 16000, 16000];
  let timer;
  function connect(attempt = 0) {
    clearTimeout(timer);
    retry.hidden = attempt === 0;
    if (attempt > delays.length) {
      msg.textContent = "未能打开 AGY 双池预热，请检查插件是否已启用及本机服务端口 " + port + "。";
      return;
    }
    msg.textContent = attempt
      ? "正在重试本机服务连接（" + attempt + "/" + delays.length + "）…"
      : "正在打开 AGY 双池预热…";
    // A successful navigation unloads this document and cancels its retries.
    timer = setTimeout(() => connect(attempt + 1), delays[attempt] ?? 4000);
    location.replace(target.href);
  }
  retry.onclick = () => connect();
  window.addEventListener("pagehide", () => clearTimeout(timer), { once: true });
  connect();
})().catch(
  () =>
    (document.querySelector("#msg").textContent =
      "初始化失败，请在本机 Magpie 重新打开插件。"),
);
