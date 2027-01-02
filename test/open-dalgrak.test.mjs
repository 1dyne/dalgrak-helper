import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// 바탕화면의 '달그락'(launch --open)이 여는 곳과 쪽지. 진짜 연결 앱으로 보는 것은 launch.test.mjs에 있다.
const home = mkdtempSync(join(tmpdir(), "dalgrak-open-"));
process.env.DALGRAK_HELPER_HOME = join(home, "unit");
const { askOpenLogin, onOpenLogin, untilOpenLogin } = await import("../src/login-nudge.mjs");
const { homeUrl } = await import("../src/dalgrak.mjs");

test("쪽지: 보고 있는 쪽이 있으면 듣고, 없으면 못 들었다고 한다. 묵은 쪽지는 버린다", async () => {
  assert.equal(await askOpenLogin({ waitMs: 200 }), false); assert.equal(existsSync(join(home, "unit", "login-open")), false, "듣지 않은 쪽지를 남기지 않는다");
  writeFileSync(join(home, "unit", "login-open"), ""); let heard = 0; const stop = onOpenLogin(() => heard++, { everyMs: 20 });
  await new Promise((r) => setTimeout(r, 100)); assert.equal(heard, 0);
  assert.equal(await askOpenLogin({ waitMs: 2000 }), true); assert.equal(heard, 1); stop();
  const waiting = untilOpenLogin((signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve("끝"), { once: true })));
  assert.equal(await askOpenLogin({ waitMs: 2000 }), true); assert.equal(await waiting, "끝");
});

test("여는 주소는 남은 일이 있을 때만 마법사를 여는 /?setup=auto다", () => {
  process.env.DALGRAK_SERVER = "https://dalgrak.app/"; assert.equal(homeUrl(), "https://dalgrak.app/?setup=auto"); delete process.env.DALGRAK_SERVER;
});
