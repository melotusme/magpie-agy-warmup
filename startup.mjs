// Let the previous Magpie host drain without blocking unrelated plugins.
export function startWithRetry(start, schedule = setTimeout) {
  let delay = 150,
    stopped = false,
    handle;
  function attempt() {
    if (stopped) return;
    try {
      handle = start();
    } catch (err) {
      if (err.code !== "EADDRINUSE" && !/port .*in use/i.test(err.message))
        throw err;
      schedule(attempt, delay);
      delay = Math.min(delay * 2, 15000);
    }
  }
  attempt();
  return {
    stop() {
      stopped = true;
      handle?.stop();
    },
  };
}
