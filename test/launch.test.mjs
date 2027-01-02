import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

// 터미널 없이 켜기: 화면의 "켜기"(dalgrak://), 두 번 켜도 하나만, 화면에서 누른 부탁, 새 버전으로 바꾸기와 되돌리기.
// 뒤쪽 시험은 진짜 연결 앱을 임시 폴더에 깔아 진짜로 켠다(진짜 홈은 건드리지 않는다).

process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-launch-"));
process.env.DALGRAK_KEYCHAIN = "off";
const { registerUrl, unregisterUrl, urlScheme } = await import("../src/launchers.mjs");
const { helperPids, isHelperRun, stopAll } = await import("../src/old-runs.mjs");
const { homeId, homeName, homeOf } = await import("../src/home.mjs");
const { makeWishes } = await import("../src/wishes.mjs");
const { claimRun, clearRun, writeRun } = await import("../src/health.mjs");
const { helloOf, serve } = await import("../src/relay.mjs");
const { nativeAsk } = await import("../src/dialog.mjs");
const { setWebAsk } = await import("../src/web-ask.mjs");

// ── dalgrak:// ───────────────────────────────────────────────────────────────

const win = { platform: "win32", home: "C:\\Users\\가 나", node: "C:\\Users\\가 나\\AppData\\Local\\dalgrak-helper\\node\\node.exe", bin: "C:\\Users\\가 나\\AppData\\Local\\dalgrak-helper\\app\\bin\\dalgrak-helper.mjs", root: "C:\\Users\\가 나\\AppData\\Local\\dalgrak-helper", env: { SystemRoot: "C:\\Windows" } };

test("윈도우: 내 계정(HKCU)에만 등록하고, 주소를 받을 자리가 없다", () => {
  const plan = urlScheme(win);
  assert.ok(plan.on.every((c) => c[0] === "reg" && c[1] === "add" && c[2].startsWith("HKCU\\Software\\Classes\\dalgrak")));
  assert.deepEqual(plan.on[1].slice(3), ["/v", "URL Protocol", "/d", "", "/f"]);
  const command = plan.on[2][5];
  assert.equal(command, `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${win.root}\\start.ps1"`);
  assert.doesNotMatch(command, /%/); // %1이 없다
  // 부르는 파일은 받은 인자를 쓰지 않는다. 한글 경로를 5.1이 읽게 BOM으로 시작한다
  const script = plan.files[0].content;
  assert.ok(script.startsWith("\ufeff"));
  assert.doesNotMatch(script, /\$args|param\s*\(|\$input|Invoke-Expression|iex/i);
  assert.match(script, /Start-Process -WindowStyle Hidden -FilePath 'C:\\Users\\가 나\\[^']+node\.exe' -ArgumentList '"C:\\Users\\가 나\\[^']+dalgrak-helper\.mjs" start'/);
  assert.deepEqual(plan.off, [["reg", "delete", "HKCU\\Software\\Classes\\dalgrak", "/f"]]);
});

test("맥: 주소를 받기만 하고 쓰지 않는 작은 앱", () => {
  const plan = urlScheme({ platform: "darwin", home: "/Users/o'x", node: "/n/node", bin: "/r/app/bin/dalgrak-helper.mjs", env: {} });
  const compile = plan.on.find((c) => c[0] === "osacompile");
  const lines = compile.filter((_, i) => compile[i - 1] === "-e");
  assert.deepEqual([lines[0], lines[2], lines[3], lines[5]], ["on run", "end run", "on open location theURL", "end open location"]);
  assert.equal(lines[1], lines[4]); // 주소가 있든 없든 하는 일이 같다
  assert.equal(lines.filter((line) => line.includes("theURL")).length, 1); // 이름만 있고 쓰지 않는다
  assert.match(lines[1], /DALGRAK_BACKGROUND=1 .*nohup '\/n\/node' '\/r\/app\/bin\/dalgrak-helper\.mjs' start/);
  const types = plan.on.find((c) => c.includes("CFBundleURLTypes"));
  assert.deepEqual(JSON.parse(types[types.indexOf("-json") + 1])[0].CFBundleURLSchemes, ["dalgrak"]);
  assert.ok(plan.on.every((c) => !c.join(" ").includes("sudo")));
  assert.ok(plan.remove[0].startsWith("/Users/o'x/Applications/"));
});

test("리눅스: .desktop에 주소 자리(%u)가 없다. 등록하고 지운다", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "dalgrak-url-"));
  const plan = urlScheme({ platform: "linux", home, node: "/usr/bin/node", bin: "/r/app/bin/dalgrak-helper.mjs", env: {} });
  assert.doesNotMatch(plan.files[0].content, /%[a-zA-Z]/);
  assert.match(plan.files[0].content, /MimeType=x-scheme-handler\/dalgrak;/);
  assert.match(plan.files[0].content, /Exec=env DALGRAK_BACKGROUND=1 "\/usr\/bin\/node" "\/r\/app\/bin\/dalgrak-helper\.mjs" start\n/);
  const ran = [];
  assert.equal(registerUrl({ plan, run: (command, args) => { ran.push([command, ...args]); return { status: 0 }; } }), true);
  assert.deepEqual(ran, [["xdg-mime", "default", "dalgrak-helper-start.desktop", "x-scheme-handler/dalgrak"]]);
  assert.equal(existsSync(plan.check), true);
  assert.equal(registerUrl({ plan, run: () => ({ status: 1 }) }), false);
  unregisterUrl({ plan, run: () => ({ status: 0 }) });
  assert.equal(existsSync(plan.check), false);
});

// ── 이미 켜져 있는 것 찾기 ───────────────────────────────────────────────────

test("명령 줄에서 켜져 있는 연결 앱만 고른다", () => {
  for (const line of [
    `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\가 나\\AppData\\Local\\dalgrak-helper\\app\\bin\\dalgrak-helper.mjs"`,
    `"C:\\a\\node.exe" C:\\a\\dalgrak-helper\\app\\bin\\dalgrak-helper.mjs start --child`,
    "/usr/bin/node /home/da/.npm/_npx/ab12/node_modules/.bin/dalgrak-helper",
    "node /home/da/.dalgrak-helper/app/bin/dalgrak-helper.mjs --no-compile"
  ]) assert.equal(isHelperRun(line), true, line);
  for (const line of [
    "node /home/da/.dalgrak-helper/app/bin/dalgrak-helper.mjs status",
    "node /home/da/.dalgrak-helper/app/bin/dalgrak-helper.mjs bench-mcp",
    "node /home/da/work/server.js", "vim /home/da/dalgrak-helper", "node /home/da/dalgrak-helper/test/run.mjs"
  ]) assert.equal(isHelperRun(line), false, line);
  const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
  assert.deepEqual(helperPids(`12 ${b64('"C:\\n\\node.exe" "C:\\가\\bin\\dalgrak-helper.mjs"')}\r\n13 ${b64("node server.js")}\r\n14 ${b64("node dalgrak-helper.mjs start")}\r\n`, { base64: true, skip: [14] }), [12]);
});

test("다시 설치할 때: 끄라고 하고, 안 꺼지면 강제로 끈다", async () => {
  const sent = []; const left = new Set([5, 6]);
  const n = await stopAll({ find: () => [5, 6], isAlive: (pid) => left.has(pid), kill: (pid, signal) => { sent.push([pid, signal]); if (pid === 5 || signal === "SIGKILL") left.delete(pid); }, waitMs: 300 });
  assert.equal(n, 2);
  assert.deepEqual(sent, [[5, "SIGTERM"], [6, "SIGTERM"], [6, "SIGKILL"]]);
});

// ── 이 컴퓨터 ────────────────────────────────────────────────────────────────

test("컴퓨터의 번호는 다시 켜도 같고, 이름은 다듬어 보낸다", () => {
  assert.equal(homeId(), homeId());
  assert.equal(homeName({ env: {}, host: () => "작업실-PC.local" }), "작업실-PC");
  assert.equal(homeName({ env: { DALGRAK_DEVICE_NAME: "  노트북\u202e\n " }, host: () => "숨길-이름" }), "노트북");
  assert.equal(homeName({ env: {}, host: () => "" }), "이름 없는 컴퓨터");
  assert.equal(homeName({ env: {}, host: () => "x".repeat(99) }).length, 40);
  assert.equal(homeOf({ state: "login", what: "missing" }).ai, "missing");
  assert.equal(homeOf({ state: "login", what: "claude" }).ai, "login");
});

const context = { model: "claude:sonnet", models: [{ slug: "claude:sonnet", name: "Claude Sonnet" }], tools: [], serverInstructions: "", guide: "" };
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test("컴퓨터 이름은 서버가 받는다고 알려 준 뒤부터만 싣는다", () => {
  const home = homeOf();
  assert.equal("home" in helloOf({ context, version: "1.0.0", features: ["device"], home }), false);
  assert.deepEqual(helloOf({ context, version: "1.0.0", features: ["home"], home }).home, home);
});

test("한 대만 켠다: 먼저 적은 쪽이 맡고, 나중 것은 그것을 돌려받는다", () => {
  clearRun(); writeRun({ pid: 999999999 }); // 죽은 것의 표시는 무시한다
  assert.equal(claimRun({ background: true }), null);
  assert.equal(JSON.parse(readFileSync(join(process.env.DALGRAK_HELPER_HOME, "run.json"), "utf8")).pid, process.pid);
  assert.equal(existsSync(join(process.env.DALGRAK_HELPER_HOME, "run.lock")), false);
  writeRun({ pid: process.ppid });
  assert.equal(claimRun()?.pid, process.ppid);
  writeRun({ pid: process.pid }); clearRun();
});

// ── 화면에서 누른 부탁 ───────────────────────────────────────────────────────

const wishes = (over = {}) => {
  const did = []; let coding = "off";
  const act = makeWishes({ root: "/tmp/x", web: () => true, coding: () => coding, putCoding: (v) => { coding = v; did.push(`coding:${v}`); }, ask: async (_q, what) => { did.push(`ask:${what.kind}`); return true; }, autostart: (on) => did.push(`autostart:${on}`), loginClaude: async () => did.push("claude"), loginChatgpt: async () => did.push("chatgpt"), stop: async () => did.push("stop"), ...over });
  return { act: (kind) => act({ id: "w", kind }), did, get coding() { return coding; } };
};

test("코딩 권한은 부탁만으로 켜지지 않는다: 같은 확인을 거친다. 끄는 것은 바로 한다", async () => {
  const yes = wishes(); await yes.act("coding_on");
  assert.deepEqual(yes.did, ["ask:coding", "coding:on"]);
  await yes.act("coding_on"); assert.equal(yes.did.length, 2); // 이미 켜져 있으면 묻지 않는다
  await yes.act("coding_off"); assert.equal(yes.coding, "off");
  for (const answer of [false, null]) { const no = wishes({ ask: async () => answer }); assert.equal(await no.act("coding_on"), "refused"); assert.equal(no.coding, "off"); }
});

test("DALGRAK_WEB_APPROVAL=off면 함께 켜기도 이 컴퓨터의 창에서 묻는다", async () => {
  const web = wishes(); await web.act("autostart_on"); assert.deepEqual(web.did, ["autostart:true"]);
  const local = wishes({ web: () => false, ask: async () => null }); assert.equal(await local.act("autostart_on"), "refused"); assert.deepEqual(local.did, []);
});

test("모르는 부탁은 하지 않고, 같은 부탁은 겹쳐 묻지 않는다", async () => {
  const w = wishes(); assert.equal(await w.act("run_command"), "unknown"); assert.equal(await w.act("__proto__"), "unknown"); assert.deepEqual(w.did, []);
  let open; const slow = wishes({ ask: () => new Promise((resolve) => { open = resolve; }) });
  const first = slow.act("coding_on"); assert.equal(await slow.act("coding_on"), "busy"); open(true); assert.equal(await first, "on");
});

test("화면에서 온 부탁은 한 번만 하고, 묻는 동안에도 인사를 이어 간다", async () => {
  const controller = new AbortController(); const seen = []; let n = 0; let release;
  const call = async () => { n++; if (n === 5) { release(); controller.abort(); } return json({ job: null, features: ["home"], ...(n >= 2 ? { wish: { id: "w1", kind: "login_claude" } } : {}) }); };
  await serve({ version: "1.0.0", log: () => {}, signal: controller.signal, call, prepareImpl: async () => context, healthImpl: () => ({ state: "ok" }), homeImpl: homeOf, onWish: (wish) => { seen.push(wish.kind); return new Promise((resolve) => { release = resolve; }); }, closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.deepEqual(seen, ["login_claude"]); assert.ok(n >= 5);
});

test("끄면 붙들린 인사를 기다리지 않고 '꺼져요'를 남긴다", async () => {
  const controller = new AbortController(); const hellos = [];
  const call = (_path, body) => { hellos.push(body); if (hellos.length === 2) { setTimeout(() => controller.abort(), 20); return new Promise(() => {}); } return Promise.resolve(json({ job: null, features: ["home", "device"] })); };
  const started = Date.now();
  await serve({ version: "1.0.0", log: () => {}, signal: controller.signal, call, prepareImpl: async () => context, healthImpl: () => ({ state: "ok" }), homeImpl: homeOf, closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.ok(Date.now() - started < 2000);
  assert.equal(hellos.at(-1).home.bye, true); assert.equal(hellos.at(-1).wait, false);
});

test("일하는 중이거나 펌웨어를 만드는 중에는 새 버전을 보지 않는다", async () => {
  const controller = new AbortController(); let looked = 0; let n = 0; let busy = true; let finish;
  const call = async () => { n++; if (n === 4) busy = false; if (n === 6) finish(); if (n > 9) controller.abort(); await new Promise((r) => setTimeout(r, 5)); return json({ job: n === 2 ? { id: "j1", text: "x" } : null, features: ["lanes"] }); };
  const at = [];
  await serve({ version: "1.0.0", log: () => {}, signal: controller.signal, call, prepareImpl: async () => context, handleImpl: () => new Promise((resolve) => { finish = () => resolve({ ok: true }); }), healthImpl: () => ({ state: "ok" }), busyImpl: () => busy, updater: async () => { looked++; at.push(n); return null; }, closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.ok(looked > 0); assert.ok(at.every((k) => k >= 6), at.join());
});

test("달그락 화면에서 먼저 답하면 이 컴퓨터의 알림 창은 닫힌다", async () => {
  const controller = new AbortController(); let killed = false;
  const child = { stdout: { on() {} }, handlers: {}, on(name, fn) { this.handlers[name] = fn; }, kill() { killed = true; this.handlers.close(null); } };
  const asked = nativeAsk({ text: "x", buttons: ["아니요", "예"], platform: "darwin", spawnImpl: () => child, signal: controller.signal });
  controller.abort();
  assert.equal(await asked, null); assert.equal(killed, true);
  setWebAsk(false);
});

// ── 진짜로 켜 보기 ───────────────────────────────────────────────────────────

const REPO = fileURLToPath(new URL("..", import.meta.url));
const until = async (check, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw new Error("기다리다 시간이 지났어요"); await new Promise((r) => setTimeout(r, 100)); } };

/** 진짜 연결 앱을 임시 폴더에 깔고, 달그락 서버와 GitHub 흉내를 내는 작은 서버를 띄운다 */
async function realInstall({ next = null, nextBin = null } = {}) {
  const base = mkdtempSync(join(tmpdir(), "dalgrak-real-"));
  const root = join(base, "root"); const home = join(base, "home"); const config = join(base, "config"); const tools = join(base, "tools");
  for (const dir of [root, home, config, tools]) mkdirSync(dir, { recursive: true });
  const put = (dir, version, bin) => { mkdirSync(dir, { recursive: true }); for (const part of ["bin", "src"]) cpSync(join(REPO, part), join(dir, part), { recursive: true }); writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "dalgrak-helper", version, type: "module" })); if (bin) writeFileSync(join(dir, "bin", "dalgrak-helper.mjs"), bin); };
  put(join(root, "app"), "0.7.0");
  writeFileSync(join(root, "install.json"), JSON.stringify({ repo: "1dyne/dalgrak-helper", ref: "main" }));
  // 로그인돼 있는 가짜 Claude Code, 아무것도 등록하지 않는 가짜 xdg-mime, 아무것도 열지 않는 가짜 브라우저
  const tool = (name, body) => { writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`); chmodSync(join(tools, name), 0o755); };
  tool("claude", 'case "$1" in --version) echo "9.9.9 (Claude Code)";; auth) echo \'{"loggedIn":true}\';; esac'); tool("xdg-mime", "exit 0"); tool("xdg-open", "exit 0");
  if (next) { put(join(base, "pkg", "r-main"), next, nextBin); execFileSync("tar", ["-czf", join(base, "pkg.tar.gz"), "-C", join(base, "pkg"), "r-main"]); }
  const hellos = []; const wishes = [];
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    const reply = (body, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
    if (request.url === "/1dyne/dalgrak-helper/main/package.json") return reply({ version: next ?? "0.7.0" });
    if (request.url === "/1dyne/dalgrak-helper/tar.gz/main") return response.end(readFileSync(join(base, "pkg.tar.gz")));
    const body = JSON.parse(text || "{}");
    if (request.url === "/api/mcp") return reply({ jsonrpc: "2.0", id: body.id, result: body.method === "tools/list" ? { tools: [] } : { instructions: "" } });
    if (request.url === "/api/helper/poll") { hellos.push(body); if (body.wait !== false) await new Promise((r) => setTimeout(r, 150)); const wish = body.home && !body.home.bye ? wishes.shift() : null; return reply({ job: null, features: ["device", "state", "home", "lanes", "approval_web"], ...(wish ? { wish } : {}) }); }
    return reply({}, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(config, "dalgrak.json"), JSON.stringify({ server: url, client_id: "c", token_endpoint: `${url}/token`, access_token: "t", refresh_token: "r", expires_in: 86400, saved_at: new Date().toISOString() }));
  const env = { PATH: `${tools}:${process.env.PATH}`, HOME: home, DALGRAK_HELPER_HOME: config, DALGRAK_KEYCHAIN: "off", DALGRAK_DEVICE_NAME: "시험 컴퓨터", DALGRAK_UPDATE_RAW: url, DALGRAK_UPDATE_CODELOAD: url };
  const bin = join(root, "app", "bin", "dalgrak-helper.mjs");
  const run = (args, more = {}, from = bin) => new Promise((resolve) => { let out = ""; const child = spawn(process.execPath, [from, ...args], { env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"] }); child.stdout.on("data", (c) => { out += c; }); child.stderr.on("data", (c) => { out += c; }); child.on("close", (code) => resolve({ code, out })); });
  const state = (name) => { try { return JSON.parse(readFileSync(join(config, name), "utf8")); } catch { return null; } };
  const log = () => { try { return readFileSync(join(config, "helper.log"), "utf8"); } catch { return ""; } };
  return { root, home, run, state, log, hellos, wishes, version: () => JSON.parse(readFileSync(join(root, "app", "package.json"), "utf8")).version, close: async () => { await run(["stop"]); await new Promise((r) => setTimeout(r, 300)); server.closeAllConnections(); server.close(); } };
}
const real = { skip: process.platform === "win32", timeout: 90_000 };

test("바로가기로 켜면 창 없이 켜져 이어지고, 또 켜도 하나만 돈다. 화면에서 끌 수 있다", real, async () => {
  const pc = await realInstall();
  try {
    const first = await pc.run(["launch"]);
    assert.equal(first.code, 0, first.out); assert.match(first.out, /켰어요\. 이 창은 닫아도 돼요/);
    const hello = await until(() => pc.hellos.find((h) => h.home));
    assert.equal(hello.home.name, "시험 컴퓨터"); assert.equal(hello.home.installed, true); assert.equal(hello.home.autostart, true); assert.equal(hello.home.ai, "ok");
    const pid = pc.state("run.json").pid;
    // dalgrak:// 가 하는 일과 바로가기를 한꺼번에 여러 번: 모두 조용히 끝난다
    const again = await Promise.all([pc.run(["start"], { DALGRAK_BACKGROUND: "1" }), pc.run(["start"], { DALGRAK_BACKGROUND: "1" }), pc.run(["launch", "--quiet"])]);
    assert.deepEqual(again.map((r) => r.code), [0, 0, 0]);
    assert.equal(pc.state("run.json").pid, pid);
    assert.equal(new Set(pc.hellos.filter((h) => h.device).map((h) => h.device.id)).size, 1);
    // 함께 켜기: 바로가기로 켜면 저절로 켜져 있고, 화면에서 끄면 바로가기로 다시 켜도 생기지 않는다
    const auto = join(pc.home, ".config", "autostart", "dalgrak-helper.desktop");
    if (process.platform === "linux") {
      assert.equal(existsSync(auto), true);
      pc.wishes.push({ id: "w0", kind: "autostart_off" }); await until(() => pc.hellos.at(-1).home?.autostart === false);
      await pc.run(["launch", "--quiet"]); assert.equal(existsSync(auto), false);
      pc.wishes.push({ id: "w1", kind: "autostart_on" }); await until(() => pc.hellos.at(-1).home?.autostart === true);
      assert.match(readFileSync(auto, "utf8"), /DALGRAK_BACKGROUND=1 .*dalgrak-helper\.mjs" start/);
      pc.wishes.push({ id: "w1b", kind: "autostart_off" }); await until(() => pc.hellos.at(-1).home?.autostart === false);
      assert.equal(existsSync(auto), false);
    }
    pc.wishes.push({ id: "w2", kind: "stop" });
    await until(() => pc.hellos.at(-1).home?.bye === true);
    await until(() => !pc.state("run.json")?.pid);
  } finally { await pc.close(); }
});

test("화면의 '켜기'(dalgrak://)로는 함께 켜기가 생기지 않는다", { ...real, skip: process.platform !== "linux" }, async () => {
  const pc = await realInstall();
  try { void pc.run(["start"], { DALGRAK_BACKGROUND: "1" }); const hello = await until(() => pc.hellos.find((h) => h.home)); assert.equal(hello.home.autostart, false); assert.equal(existsSync(join(pc.home, ".config", "autostart", "dalgrak-helper.desktop")), false); } finally { await pc.close(); }
});

test("npx로 한 번 켜면 설치 폴더로 옮겨 뒤에서 켜지고, 다음부터 함께 켜진다", { ...real, skip: process.platform !== "linux" }, async () => {
  const pc = await realInstall(); const npx = join(pc.home, ".npm", "_npx", "a1", "node_modules", "dalgrak-helper"); const root = join(pc.home, ".dalgrak-helper");
  try {
    for (const part of ["bin", "src", "assets", "package.json"]) cpSync(join(REPO, part), join(npx, part), { recursive: true });
    const first = await pc.run([], {}, join(npx, "bin", "dalgrak-helper.mjs"));
    assert.equal(first.code, 0, first.out); assert.match(first.out, /켰어요\. 이 창은 닫아도 돼요/);
    const hello = await until(() => pc.hellos.find((h) => h.home)); assert.equal(hello.home.installed, true); assert.equal(hello.home.autostart, true);
    assert.ok(existsSync(join(root, "install.json"))); assert.ok(!existsSync(join(root, "app.old")));
    assert.match(readFileSync(join(pc.home, ".config", "autostart", "dalgrak-helper.desktop"), "utf8"), /\.dalgrak-helper\/app\/bin/);
    const again = await pc.run([], {}, join(npx, "bin", "dalgrak-helper.mjs")); assert.equal(again.code, 0, again.out);
  } finally { await pc.close(); }
});

// 설치한 윈도우에서 로그인한 뒤의 길. 0.8.1에서 여기서만 죽었는데 검사가 로그인 앞에서 멈춰 못 봤다. 윈도우가 아니면 윈도우인 척한다
const installedWindows = async ({ spoil = false } = {}) => {
  const base = mkdtempSync(join(tmpdir(), "dalgrak-win-")); const root = join(base, "root"); const config = join(base, "config"); const win = process.platform === "win32";
  for (const part of ["bin", "src", "assets", "package.json"]) cpSync(join(REPO, part), join(root, "app", part), { recursive: true });
  mkdirSync(config, { recursive: true });
  writeFileSync(join(root, "install.json"), JSON.stringify({ repo: "1dyne/dalgrak-helper", ref: "main" }));
  writeFileSync(join(root, "start.ps1"), ""); writeFileSync(join(config, "dalgrak-launch.bat"), ""); // 이미 등록·바로가기가 있는 것으로: 이 컴퓨터를 건드리지 않는다
  const claude = join(base, win ? "claude.cmd" : "claude"); writeFileSync(claude, win ? "@echo 2.1.0 (Claude Code)\r\n" : "#!/bin/sh\necho '2.1.0 (Claude Code)'\n", { mode: 0o755 });
  const fake = join(base, "win.mjs"); writeFileSync(fake, 'Object.defineProperty(process, "platform", { value: "win32" });');
  let greeted; const hello = new Promise((resolve) => { greeted = resolve; });
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk; const body = JSON.parse(text || "{}");
    if (request.url === "/api/helper/poll") greeted(body);
    const mcp = request.url === "/api/mcp"; if (!mcp) await new Promise((r) => setTimeout(r, 200));
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(mcp ? { jsonrpc: "2.0", id: body.id, ...(spoil ? { result: null } : { result: body.method === "tools/list" ? { tools: [] } : { instructions: "" } }) } : { job: null, features: [] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); const url = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(config, "dalgrak.json"), JSON.stringify({ server: url, client_id: "c", token_endpoint: `${url}/token`, access_token: "t", refresh_token: "r", expires_in: 86400, saved_at: new Date().toISOString() }));
  const child = spawn(process.execPath, [...(win ? [] : ["--import", pathToFileURL(fake).href]), join(root, "app", "bin", "dalgrak-helper.mjs"), "start", "--child"], { cwd: base, stdio: "ignore", env: { ...process.env, ...(win ? {} : { comspec: claude }), DALGRAK_HELPER_HOME: config, DALGRAK_SERVER: url, DALGRAK_KEYCHAIN: "off", DALGRAK_CLAUDE_BIN: claude, DALGRAK_BACKGROUND: "1", DALGRAK_DIALOG: "off", DALGRAK_UPDATE: "off" } });
  const exit = new Promise((resolve) => child.on("exit", (code) => resolve({ code })));
  const log = () => { try { return readFileSync(join(config, "helper.log"), "utf8"); } catch { return ""; } };
  const ended = await Promise.race([hello.then((body) => ({ body })), exit]);
  child.kill("SIGKILL"); await exit; server.closeAllConnections(); server.close();
  return { ...ended, log: log() };
};
test("설치한 윈도우: 로그인한 뒤 달그락에 인사까지 간다", { timeout: 90_000 }, async () => {
  const r = await installedWindows(); assert.ok(r.body?.version, `인사 전에 멈췄다(코드 ${r.code}): ${r.log}`);
});
test("뒤에서 돌다 오류로 멈추면 까닭을 기록에 남긴다", { timeout: 90_000 }, async () => {
  const r = await installedWindows({ spoil: true }); assert.equal(r.code, 1); assert.match(r.log, /오류: .+/);
});

test("거의 함께 켠 둘 가운데 하나만 남는다", real, async () => {
  const pc = await realInstall();
  try {
    const both = Array.from({ length: 5 }, () => pc.run(["start"], { DALGRAK_BACKGROUND: "1" }));
    await until(() => pc.hellos.some((h) => h.device));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(new Set(pc.hellos.filter((h) => h.device).map((h) => h.device.id)).size, 1);
    await pc.run(["stop"]);
    assert.ok((await Promise.all(both)).every((r) => r.code === 0));
  } finally { await pc.close(); }
});

const HOLD = { DALGRAK_UPDATE_FIRST_MS: "0" };
test("한가할 때 새 버전으로 스스로 바꾸고, 이어지면 옛것을 지운다", real, async () => {
  const pc = await realInstall({ next: "0.7.1" });
  try {
    await pc.run(["launch"], HOLD);
    await until(() => pc.hellos.some((h) => h.version === "0.7.1" && h.home));
    assert.ok(pc.hellos.some((h) => h.state === "updating"));
    assert.equal(new Set(pc.hellos.filter((h) => h.home).map((h) => h.home.id)).size, 1); // 같은 컴퓨터로 보인다
    await until(() => !existsSync(join(pc.root, "app.old")));
    assert.match(pc.log(), /0\.7\.0에서 0\.7\.1로 바뀌었어요/);
  } finally { await pc.close(); }
});

test("새 버전이 켜지다 죽으면 쓰던 버전으로 되돌려 다시 이어진다", real, async () => {
  // 도움말은 되지만(바꾸기 전 확인을 지난다) 켜면 죽는 새 버전
  const pc = await realInstall({ next: "0.7.1", nextBin: 'if (process.argv[2] === "help") process.exit(0);\nprocess.exit(1);\n' });
  try {
    await pc.run(["launch"], HOLD);
    await until(() => /쓰던 버전으로 되돌렸어요/.test(pc.log()));
    const at = pc.hellos.length;
    await until(() => pc.hellos.slice(at).some((h) => h.version === "0.7.0" && h.home));
    assert.equal(pc.version(), "0.7.0");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(pc.version(), "0.7.0"); // 같은 새 버전을 또 받지 않는다
    assert.equal(JSON.parse(readFileSync(join(pc.root, "update.json"), "utf8")).bad, "0.7.1");
  } finally { await pc.close(); }
});

// 바탕화면의 '달그락'(launch --open)이 여는 곳. 브라우저 자리에는 주소를 적기만 하는 가짜를 둔다.
// 이 파일에 두는 까닭: npx 시험이 '모두 끄기'를 부른다. 다른 파일에서 나란히 돌면 그때 켜 둔 연결 앱이 꺼진다.
const opens = async (look, what) => { const end = Date.now() + 20_000; while (Date.now() < end) { const v = look(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`기다렸지만 오지 않았다: ${what}`); };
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
  const run = (...args) => new Promise((resolve) => { let out = ""; const child = spawn(process.execPath, [join(REPO, "bin", "dalgrak-helper.mjs"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] }); child.stdout.on("data", (c) => { out += c; }); child.on("close", (code) => resolve({ code, out })); });
  const answer = async (url, query) => { const q = new URL(url).searchParams; await fetch(`${q.get("redirect_uri")}?${new URLSearchParams({ state: q.get("state"), ...query })}`); };
  try {
    assert.equal((await run("launch", "--open")).code, 0);
    await opens(() => urls().length === 1, "처음 켜면 허용 화면"); assert.match(urls()[0], /\/authorize\?/);
    const again = await run("launch", "--open"); assert.match(again.out, /'허용'을 눌러/);
    await opens(() => urls().length === 2, "다시 누르면 허용 화면"); assert.equal(urls()[1], urls()[0], "기다리던 것과 같은 화면이라 허용하면 이어진다");
    // 거부했거나 시간이 지나 연결 앱이 쉬고 있을 때: 새 허용 화면을 연다
    await answer(urls()[1], { error: "access_denied" });
    await opens(() => /허용하지 않았어요/.test(readFileSync(join(config, "helper.log"), "utf8")), "거부를 알아챈다");
    await run("launch", "--open"); await opens(() => urls().length === 3, "쉬던 것이 깨어나 새로 연다"); assert.match(urls()[2], /\/authorize\?/); assert.notEqual(urls()[2], urls()[0]);
    await answer(urls()[2], { code: "ok" });
    await opens(() => { try { return JSON.parse(readFileSync(join(config, "dalgrak.json"), "utf8")).access_token; } catch { return null; } }, "로그인이 저장된다");
    await run("launch", "--open"); await opens(() => urls().length === 4, "달그락 화면"); assert.equal(urls()[3], `${site}/?setup=auto`);
    await run("stop"); await run("launch", "--open"); await opens(() => urls().length === 5, "꺼져 있어도 켜고 연다"); assert.equal(urls()[4], `${site}/?setup=auto`);
  } finally { await run("stop"); server.closeAllConnections(); server.close(); }
});
