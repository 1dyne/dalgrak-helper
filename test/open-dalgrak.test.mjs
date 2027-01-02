import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// 바탕화면의 '달그락'(launch --open)이 여는 곳. 진짜 연결 앱을 뒤에서 켜고, 브라우저 자리에는 주소를 적기만 하는 가짜를 둔다.
const home = mkdtempSync(join(tmpdir(), "dalgrak-open-"));
process.env.DALGRAK_HELPER_HOME = join(home, "unit");
const { askOpenLogin, onOpenLogin, untilOpenLogin } = await import("../src/login-nudge.mjs");
const { homeUrl } = await import("../src/dalgrak.mjs");
const BIN = fileURLToPath(new URL("../bin/dalgrak-helper.mjs", import.meta.url));
const until = async (look, what) => { const end = Date.now() + 20_000; while (Date.now() < end) { const v = look(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`기다렸지만 오지 않았다: ${what}`); };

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

test("바탕화면의 달그락: 허용 전에는 허용 화면을 다시 열고, 허용한 뒤에는 달그락 화면을 연다", { skip: process.platform !== "linux", timeout: 90_000 }, async () => {
  const base = mkdtempSync(join(tmpdir(), "dalgrak-open-real-")), tools = join(base, "tools"), config = join(base, "config"), opened = join(base, "opened");
  mkdirSync(tools); const tool = (name, body) => { writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`); chmodSync(join(tools, name), 0o755); };
  tool("xdg-open", `echo "$1" >> "${opened}"`); tool("claude", "exit 1");
  const urls = () => { try { return readFileSync(opened, "utf8").trim().split("\n"); } catch { return []; } };
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk; const at = `http://127.0.0.1:${server.address().port}`;
    const reply = (body) => { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
    if (request.url.startsWith("/.well-known/")) return reply({ registration_endpoint: `${at}/register`, authorization_endpoint: `${at}/authorize`, token_endpoint: `${at}/token` });
    if (request.url === "/register") return reply({ client_id: "c" });
    if (request.url === "/token") return reply({ access_token: "t", refresh_token: "r", expires_in: 86400 });
    if (request.url === "/api/mcp") { const body = JSON.parse(text); return reply({ jsonrpc: "2.0", id: body.id, result: body.method === "tools/list" ? { tools: [] } : { instructions: "" } }); }
    await new Promise((r) => setTimeout(r, 100)); return reply({ job: null, features: [] });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); const site = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, PATH: `${tools}:${process.env.PATH}`, HOME: base, DALGRAK_HELPER_HOME: config, DALGRAK_SERVER: site, DALGRAK_KEYCHAIN: "off", DALGRAK_CLAUDE_BIN: join(tools, "claude"), DALGRAK_AUTOSTART: "0", DALGRAK_UPDATE: "off", DALGRAK_COMPILE: "off" };
  const run = (...args) => new Promise((resolve) => { let out = ""; const child = spawn(process.execPath, [BIN, ...args], { env, stdio: ["ignore", "pipe", "pipe"] }); child.stdout.on("data", (c) => { out += c; }); child.on("close", (code) => resolve({ code, out })); });
  const answer = async (url, query) => { const q = new URL(url).searchParams; await fetch(`${q.get("redirect_uri")}?${new URLSearchParams({ state: q.get("state"), ...query })}`); };
  try {
    assert.equal((await run("launch", "--open")).code, 0);
    await until(() => urls().length === 1, "처음 켜면 허용 화면"); assert.match(urls()[0], /\/authorize\?/);
    const again = await run("launch", "--open"); assert.match(again.out, /'허용'을 눌러/);
    await until(() => urls().length === 2, "다시 누르면 허용 화면"); assert.equal(urls()[1], urls()[0], "기다리던 것과 같은 화면이라 허용하면 이어진다");
    // 거부했거나 시간이 지나 연결 앱이 쉬고 있을 때: 새 허용 화면을 연다
    await answer(urls()[1], { error: "access_denied" });
    await until(() => /허용하지 않았어요/.test(readFileSync(join(config, "helper.log"), "utf8")), "거부를 알아챈다");
    await run("launch", "--open"); await until(() => urls().length === 3, "쉬던 것이 깨어나 새로 연다"); assert.match(urls()[2], /\/authorize\?/); assert.notEqual(urls()[2], urls()[0]);
    await answer(urls()[2], { code: "ok" });
    await until(() => { try { return JSON.parse(readFileSync(join(config, "dalgrak.json"), "utf8")).access_token; } catch { return null; } }, "로그인이 저장된다");
    await run("launch", "--open"); await until(() => urls().length === 4, "달그락 화면"); assert.equal(urls()[3], `${site}/?setup=auto`);
    await run("stop"); await run("launch", "--open"); await until(() => urls().length === 5, "꺼져 있어도 켜고 연다"); assert.equal(urls()[4], `${site}/?setup=auto`);
  } finally { await run("stop"); server.closeAllConnections(); server.close(); }
});
