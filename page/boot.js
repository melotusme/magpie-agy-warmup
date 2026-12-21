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
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(base + "health", {
        mode: "no-cors",
        signal: AbortSignal.timeout(600),
      });
      if (res) break;
    } catch {
      await new Promise((r) => setTimeout(r, 350));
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
