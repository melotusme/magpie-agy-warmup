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
  const base = "http://127.0.0.1:" + Number(o.port || 3517) + "/";
  const msg = document.querySelector("#msg");
  for (let i = 0; ; i++) {
    if (i === 4) {
      msg.textContent =
        "等待本机服务启动，请检查端口 " +
        Number(o.port || 3517) +
        " 是否被占用。";
      const retry = document.createElement("button");
      retry.textContent = "重新连接";
      retry.onclick = () => location.reload();
      msg.after(retry);
    }
    try {
      const res = await fetch(base + "health", {
        cache: "no-store",
        signal: AbortSignal.timeout(600),
      });
      if (res.ok && (await res.json()).service === "agy-warmup") break;
      throw Error();
    } catch {
      await new Promise((r) => setTimeout(r, Math.min(150 * 2 ** i, 3000)));
    }
  }
  location.replace(
    base + "?theme=" + (theme?.dark ? "dark" : "light") + "#" + o.token,
  );
})().catch(
  () =>
    (document.querySelector("#msg").textContent =
      "初始化失败，请在本机 Magpie 重新打开插件。"),
);
