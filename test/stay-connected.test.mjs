import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-stay-"));
process.env.DALGRAK_KEYCHAIN = "off";
const { accessToken, link } = await import("../src/dalgrak.mjs");
const { write } = await import("../src/store.mjs");
const { calmConsole, shortcutFile, windowsDesktop } = await import("../src/launchers.mjs");

const old = (extra = {}) => write("dalgrak.json", { server: "https://x.test", client_id: "c", token_endpoint: "https://x.test/token", access_token: "a0", refresh_token: "r0", expires_in: 3600, saved_at: new Date(0).toISOString(), ...extra });
const withFetch = async (fake, run) => { const real = globalThis.fetch; globalThis.fetch = fake; try { return await run(); } finally { globalThis.fetch = real; } };

test("갱신하다 인터넷이 끊기면 로그인을 지우지 않고, 다음에 같은 열쇠로 다시 한다", async () => {
  old(); const sent = []; let n = 0;
  const fake = async (_url, init) => { sent.push(init.body.get("refresh_token")); if (n++ === 0) throw new TypeError("fetch failed"); return Response.json({ access_token: "a1", refresh_token: "r1", expires_in: 3600 }); };
  await withFetch(fake, async () => {
    await assert.rejects(accessToken(), TypeError);
    assert.equal(link().refresh_token, "r0");
    assert.equal(await accessToken(), "a1");
  });
  assert.deepEqual(sent, ["r0", "r0"]);
});

test("다른 연결 앱이 먼저 새 열쇠로 바꿨으면 그것을 쓰고 로그인을 지우지 않는다", async () => {
  old();
  const fake = async () => { old({ access_token: "a9", refresh_token: "r9", saved_at: new Date().toISOString() }); return Response.json({ error: "invalid_grant" }, { status: 400 }); };
  assert.equal(await withFetch(fake, () => accessToken()), "a9");
  assert.equal(link().refresh_token, "r9");
});

test("정말 만료됐으면 로그인이 풀렸다고 알린다", async () => {
  old();
  await withFetch(async () => Response.json({ error: "invalid_grant" }, { status: 400 }), () => assert.rejects(accessToken(), { code: "signed_out" }));
  assert.equal(link().access_token, null);
});

test("윈도우 바로가기는 OneDrive로 옮겨진 진짜 바탕화면에 만든다", () => {
  const real = "C:\\Users\\da\\OneDrive\\바탕 화면";
  const found = windowsDesktop(() => ({ status: 0, stdout: `${Buffer.from(real).toString("base64")}\r\n` }));
  assert.equal(found, real);
  assert.equal(windowsDesktop(() => ({ status: 1, stdout: "" })), null);
  const win = { platform: "win32", home: "C:\\Users\\da", node: "n", bin: "b", env: {} };
  assert.equal(shortcutFile({ ...win, desktopDir: found }).path, `${real}\\달그락 연결 앱.bat`);
  assert.equal(shortcutFile(win).path, "C:\\Users\\da\\Desktop\\달그락 연결 앱.bat");
});

test("빠른 편집 끄기는 윈도우의 창에서만 한다", () => {
  const never = () => { throw new Error("부르면 안 된다"); };
  assert.equal(calmConsole({ platform: "darwin", tty: true, spawnSyncImpl: never }), false);
  assert.equal(calmConsole({ platform: "win32", tty: false, spawnSyncImpl: never }), false);
});
