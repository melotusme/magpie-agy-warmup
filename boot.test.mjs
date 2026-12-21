import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("sandboxed bootstrap navigates without fetch and stops retrying on pagehide", async () => {
  const token = "a".repeat(64);
  const options = { get: async () => ({ port: 4087, token }) };
  const retry = {};
  let destination, timer, onHide;
  const context = {
    URL,
    window: {
      magpie: { ready: Promise.resolve({ dark: true }), options },
      addEventListener: (event, fn) => { if (event === "pagehide") onHide = fn; },
    },
    document: {
      querySelector: () => ({ after() {} }),
      createElement: () => retry,
    },
    location: { replace: (url) => { destination = new URL(url); } },
    setTimeout: (fn) => { timer = fn; },
    clearTimeout: () => { timer = undefined; },
  };
  await runInNewContext(readFileSync("page/boot.js", "utf8"), context);
  assert.equal(destination.origin, "http://127.0.0.1:4087");
  assert.equal(destination.search, "?theme=dark");
  assert.equal(destination.hash, "#" + token);
  timer();
  assert.equal(retry.hidden, false);
  onHide();
  assert.equal(timer, undefined);
});
