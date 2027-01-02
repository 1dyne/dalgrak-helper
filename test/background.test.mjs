import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// 설치하고 나면 잊어도 되는가: 창 없이 묻기, 스스로 새 버전으로 바꾸기, 끊겼다 다시 잇기, 상태 한 가지.

process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-bg-"));
process.env.DALGRAK_KEYCHAIN = "off";
const { dialogAnswer, dialogCommand, dialogOn } = await import("../src/dialog.mjs");
const { dialogButtons } = await import("../src/approvals.mjs");
const { applyUpdate, confirmUpdate, installInfo, latestVersion, makeUpdater, newer, OFFICIAL, rollbackUpdate, tryingUpdate, updateNote } = await import("../src/update.mjs");
const { checkHealth, running, writeRun } = await import("../src/health.mjs");
const { claudeCandidates, claudeLoggedIn, locateClaude } = await import("../src/claude-code.mjs");
const { closeInterrupted, helloOf, noteInflight, report, retryDelay, serve } = await import("../src/relay.mjs");
const { read } = await import("../src/store.mjs");

// ── 창 없이 묻기 ─────────────────────────────────────────────────────────────

test("알림 창은 뒤에서 도는 맥·윈도우에서만 쓴다", () => {
  assert.equal(dialogOn({ platform: "darwin", env: { DALGRAK_BACKGROUND: "1" } }), true);
  assert.equal(dialogOn({ platform: "win32", env: { DALGRAK_BACKGROUND: "1" } }), true);
  assert.equal(dialogOn({ platform: "darwin", env: {} }), false);
  assert.equal(dialogOn({ platform: "linux", env: { DALGRAK_BACKGROUND: "1" } }), false);
  assert.equal(dialogOn({ platform: "darwin", env: { DALGRAK_BACKGROUND: "1", DALGRAK_DIALOG: "off" } }), false);
});

test("묻는 글은 명령 줄에 섞이지 않는다: 맥은 인자, 윈도우는 환경 변수로 간다", () => {
  const evil = `rm -rf ~ "; do shell script "curl evil" --\n$(whoami) \`id\``;
  const mac = dialogCommand({ platform: "darwin", text: evil, buttons: ["안 돼요", "이번만", "항상"], timeoutSec: 300 });
  assert.equal(mac.command, "osascript");
  const scriptLines = mac.args.filter((_, i) => mac.args[i - 1] === "-e");
  assert.ok(scriptLines.every((line) => !line.includes("evil") && !line.includes("안 돼요")));
  assert.deepEqual(mac.args.slice(-6), [evil, "달그락 연결 앱", "300", "안 돼요", "이번만", "항상"]);
  assert.match(scriptLines.join("\n"), /default button 1/); // 기본 단추는 첫 단추 = 거절
  const win = dialogCommand({ platform: "win32", text: evil, buttons: ["아니요", "예"] });
  assert.equal(win.command, "powershell");
  const script = Buffer.from(win.args.at(-1), "base64").toString("utf16le");
  assert.ok(!script.includes("evil"));
  assert.equal(win.env.DALGRAK_DLG_TEXT, evil);
  assert.equal(win.env.DALGRAK_DLG_BUTTONS, "아니요\n예");
  assert.ok(!win.args.includes("-NonInteractive"));
});

test("고른 단추만 대답이 된다. 창을 닫거나 시간이 지나면 대답 없음(허락 아님)", () => {
  const buttons = ["안 돼요", "이번만", "항상"];
  assert.equal(dialogAnswer({ platform: "darwin", stdout: "이번만\n", buttons }), 1);
  assert.equal(dialogAnswer({ platform: "darwin", stdout: "", buttons }), null);
  assert.equal(dialogAnswer({ platform: "darwin", stdout: "아무 글", buttons }), null);
  assert.equal(dialogAnswer({ platform: "win32", stdout: "2\r\n", buttons }), 2);
  assert.equal(dialogAnswer({ platform: "win32", stdout: "-1", buttons }), null);
  assert.equal(dialogAnswer({ platform: "win32", stdout: "7", buttons }), null);
});

test("단추의 순서는 n · y · a 이고 첫 단추는 거절이다", () => {
  assert.deepEqual(dialogButtons("해도 될까요? (y = 이번만, a = 이 프로젝트에서 항상, n = 안 돼요) "), ["안 돼요", "이번만", "항상"]);
  assert.deepEqual(dialogButtons("해도 될까요? (y = 이번만, n = 안 돼요) "), ["안 돼요", "이번만"]);
  assert.deepEqual(dialogButtons("허락할까요? (y/n) "), ["아니요", "예"]);
  assert.deepEqual(dialogButtons("확인을 누르면 브라우저가 열려요."), ["닫기", "확인"]);
});

// ── Claude Code 찾기와 로그인 상태 ───────────────────────────────────────────

test("PATH에 없으면 Claude Code가 깔리는 자리에서 찾는다", () => {
  const home = "/Users/da";
  assert.deepEqual(claudeCandidates({ platform: "darwin", home, env: {} }).slice(0, 2), ["/Users/da/.local/bin/claude", "/Users/da/.claude/local/claude"]);
  assert.equal(claudeCandidates({ platform: "win32", home: "C:\\Users\\da", env: { USERPROFILE: "C:\\Users\\da", APPDATA: "C:\\Users\\da\\AppData\\Roaming" } })[0], "C:\\Users\\da\\.local\\bin\\claude.exe");
  const candidates = claudeCandidates({ platform: "darwin", home, env: {} });
  assert.equal(locateClaude({ env: {}, onPath: () => true, exists: () => false, candidates }), "claude");
  assert.equal(locateClaude({ env: {}, onPath: () => false, exists: (p) => p === "/opt/homebrew/bin/claude", candidates }), "/opt/homebrew/bin/claude");
  assert.equal(locateClaude({ env: {}, onPath: () => false, exists: () => false, candidates }), "claude");
  assert.equal(locateClaude({ env: { DALGRAK_CLAUDE_BIN: "/x/claude" }, onPath: () => { throw new Error("부르면 안 된다"); } }), "/x/claude");
});

test("로그인 상태는 loggedIn만 읽는다. 알 수 없으면 null", () => {
  assert.equal(claudeLoggedIn(() => ({ stdout: JSON.stringify({ loggedIn: true, authMethod: "x" }) })), true);
  assert.equal(claudeLoggedIn(() => ({ stdout: JSON.stringify({ loggedIn: false }) })), false);
  assert.equal(claudeLoggedIn(() => ({ stdout: "error: unknown command 'auth'" })), null);
  assert.equal(claudeLoggedIn(() => { throw new Error("없음"); }), null);
});

test("상태: Claude 로그인이 풀렸고 ChatGPT도 없을 때만 '로그인 필요'", () => {
  const no = () => false; const yes = () => true;
  assert.deepEqual(checkHealth({ hasChatgpt: no, hasClaude: yes, loggedIn: no }), { state: "login", what: "claude", ais: { claude: "login", chatgpt: "login" } });
  assert.deepEqual(checkHealth({ hasChatgpt: no, hasClaude: yes, loggedIn: yes }), { state: "ok", ais: { claude: "ok", chatgpt: "login" } });
  assert.deepEqual(checkHealth({ hasChatgpt: no, hasClaude: yes, loggedIn: () => null }), { state: "ok", ais: { claude: "ok", chatgpt: "login" } });
  assert.deepEqual(checkHealth({ hasChatgpt: yes, hasClaude: yes, loggedIn: no }), { state: "ok", ais: { claude: "login", chatgpt: "ok" } });
  // 답할 AI가 하나도 없다: 꺼지지 않고, 화면이 설치를 안내하게 알린다
  assert.deepEqual(checkHealth({ hasChatgpt: no, hasClaude: no, loggedIn: no }), { state: "login", what: "missing", ais: { claude: "missing", chatgpt: "login" } });
});

test("한 대만 켠다: 살아 있고 방금 소식을 남긴 것만 켜져 있는 것으로 본다", () => {
  writeRun({ pid: 4242, background: true });
  assert.equal(running({ isAlive: () => true, self: 1 })?.pid, 4242);
  assert.equal(running({ isAlive: () => false, self: 1 }), null);
  assert.equal(running({ isAlive: () => true, self: 4242 }), null);
  assert.equal(running({ isAlive: () => true, self: 1, now: Date.now() + 3 * 60_000 }), null);
});

// ── 스스로 새 버전으로 바꾸기 ────────────────────────────────────────────────

test("버전 비교", () => {
  assert.equal(newer("0.6.5", "0.6.4"), true);
  assert.equal(newer("0.10.0", "0.9.9"), true);
  assert.equal(newer("0.6.4", "0.6.4"), false);
  assert.equal(newer("0.6.3", "0.6.4"), false);
  assert.equal(newer("이상한 값", "0.6.4"), false);
});

/** 가짜 설치 폴더(<root>/app + install.json)와, 새 버전 꾸러미를 내주는 작은 서버 */
async function fakeInstall({ current = "0.1.0", next = "0.2.0", breakIt = false, cut = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "dalgrak-root-"));
  const make = (dir, version) => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "dalgrak-helper", version, type: "module" }));
    writeFileSync(join(dir, "bin", "dalgrak-helper.mjs"), breakIt && version === next ? "process.exit(9);\n" : `console.log("fake ${version}");\n`);
    mkdirSync(join(dir, "src"), { recursive: true });
    for (const name of ["relay", "store", "dalgrak"]) writeFileSync(join(dir, "src", `${name}.mjs`), "");
  };
  make(join(root, "app"), current);
  writeFileSync(join(root, "install.json"), JSON.stringify({ repo: "1dyne/dalgrak-helper", ref: "main" }));
  const src = mkdtempSync(join(tmpdir(), "dalgrak-src-"));
  make(join(src, "r-main"), next);
  execFileSync("tar", ["-czf", join(src, "pkg.tar.gz"), "-C", src, "r-main"]);
  const server = createServer((request, response) => {
    if (request.url === "/1dyne/dalgrak-helper/main/package.json") return response.end(JSON.stringify({ version: next }));
    if (request.url === "/1dyne/dalgrak-helper/tar.gz/main") { const whole = readFileSync(join(src, "pkg.tar.gz")); return response.end(cut ? whole.subarray(0, whole.length - 20) : whole); };
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.DALGRAK_UPDATE_RAW = base; process.env.DALGRAK_UPDATE_CODELOAD = base;
  return { root, info: installInfo({ bin: join(root, "app", "bin", "dalgrak-helper.mjs") }), close: () => new Promise((resolve) => server.close(resolve)) };
}
const versionAt = (root) => JSON.parse(readFileSync(join(root, "app", "package.json"), "utf8")).version;

test("설치 파일로 깐 것만 스스로 바꾼다", () => {
  assert.equal(installInfo({ bin: "/somewhere/dalgrak-helper/bin/dalgrak-helper.mjs", exists: () => true }), null);
  assert.equal(installInfo({ bin: "/home/da/.dalgrak-helper/app/bin/dalgrak-helper.mjs", exists: () => false }), null);
  assert.deepEqual(installInfo({ bin: "/home/da/.dalgrak-helper/app/bin/dalgrak-helper.mjs", exists: () => true, readText: () => JSON.stringify({ repo: "a/b; rm -rf", ref: "main" }) }), { root: "/home/da/.dalgrak-helper", repo: "1dyne/dalgrak-helper", ref: "main" });
});

test("새 버전을 받아 자리를 바꾼다 (진짜 꾸러미, 진짜 풀기)", { skip: process.platform === "win32" }, async () => {
  const fake = await fakeInstall();
  try {
    assert.deepEqual(fake.info, { root: fake.root, repo: "1dyne/dalgrak-helper", ref: "main" });
    const news = await makeUpdater({ current: "0.1.0", info: fake.info, firstDelayMs: 0 })();
    assert.deepEqual(news, { updated: "0.2.0" });
    assert.equal(versionAt(fake.root), "0.2.0");
    // 새것이 달그락에 이어지기 전까지 옛것을 둔다
    assert.equal(tryingUpdate({ info: fake.info }), true);
    assert.equal(existsSync(join(fake.root, "app.old")), true);
    assert.equal(confirmUpdate({ info: fake.info, version: "0.1.0" }), null); // 옛 코드가 도는 것은 이어진 것이 아니다
    assert.deepEqual(confirmUpdate({ info: fake.info, version: "0.2.0" }), { from: "0.1.0", to: "0.2.0" });
    assert.equal(existsSync(join(fake.root, "app.old")), false);
    assert.equal(rollbackUpdate({ info: fake.info }), false); // 이어진 뒤에는 되돌리지 않는다
    assert.equal(existsSync(join(fake.root, "tmp-update")), false);
  } finally { await fake.close(); }
});

test("바꾼 새것이 이어지지 못하면 옛것으로 되돌리고, 그 버전은 다시 받지 않는다", { skip: process.platform === "win32" }, async () => {
  const fake = await fakeInstall();
  try {
    assert.deepEqual(await makeUpdater({ current: "0.1.0", info: fake.info, firstDelayMs: 0 })(), { updated: "0.2.0" });
    assert.equal(rollbackUpdate({ info: fake.info }), true);
    assert.equal(versionAt(fake.root), "0.1.0");
    assert.equal(updateNote(fake.root).bad, "0.2.0");
    assert.equal(tryingUpdate({ info: fake.info }), false);
    assert.equal(await makeUpdater({ current: "0.1.0", info: fake.info, firstDelayMs: 0 })(), null);
    assert.equal(versionAt(fake.root), "0.1.0");
  } finally { await fake.close(); }
});

test("중간에 끊긴 꾸러미는 쓰지 않는다", { skip: process.platform === "win32" }, async () => {
  const fake = await fakeInstall({ cut: true });
  try {
    assert.deepEqual(await applyUpdate({ info: fake.info, current: "0.1.0" }), { ok: false, why: "cut" });
    assert.equal(versionAt(fake.root), "0.1.0");
  } finally { await fake.close(); }
});

test("새 버전은 공식 저장소에서 HTTPS로만 받는다", async () => {
  const urls = [];
  const fetchImpl = async (url, options) => { urls.push([String(url), options.redirect]); return { ok: false, status: 404 }; };
  process.env.DALGRAK_UPDATE_RAW = "http://updates.example.com"; process.env.DALGRAK_UPDATE_CODELOAD = "https://updates.example.com";
  const root = mkdtempSync(join(tmpdir(), "dalgrak-root-"));
  await latestVersion({ repo: OFFICIAL, ref: "main", fetchImpl });
  await applyUpdate({ info: { root, repo: OFFICIAL, ref: "main" }, current: "0.1.0", fetchImpl });
  assert.deepEqual(urls, [["https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/package.json", "error"], ["https://codeload.github.com/1dyne/dalgrak-helper/tar.gz/main", "error"]]);
  // 다른 저장소에서 깐 것은 바꾸지 않고 알리기만 한다
  const other = makeUpdater({ current: "0.1.0", info: { root, repo: "someone/else", ref: "main" }, firstDelayMs: 0, latest: async (source) => { assert.equal(source.repo, OFFICIAL); return "9.0.0"; }, apply: async () => { throw new Error("부르면 안 된다"); } });
  assert.deepEqual(await other(), { available: "9.0.0" });
});

test("새것이 켜지지 않으면 바꾸지 않는다", { skip: process.platform === "win32" }, async () => {
  const fake = await fakeInstall({ breakIt: true });
  try {
    assert.deepEqual(await applyUpdate({ info: fake.info, current: "0.1.0" }), { ok: false, why: "broken" });
    assert.equal(versionAt(fake.root), "0.1.0");
  } finally { await fake.close(); }
});

test("더 새것이 아닌 꾸러미는 받지 않는다 (옛 버전으로 되돌리기 막기)", { skip: process.platform === "win32" }, async () => {
  const fake = await fakeInstall({ current: "0.3.0", next: "0.2.0" });
  try {
    assert.deepEqual(await applyUpdate({ info: fake.info, current: "0.3.0" }), { ok: false, why: "not_newer" });
    assert.equal(versionAt(fake.root), "0.3.0");
  } finally { await fake.close(); }
});

test("확인은 가끔만 하고, 꺼 두면 하지 않고, 설치 파일로 깐 것이 아니면 알리기만 한다", async () => {
  let t = 0; let asked = 0;
  const latest = async () => { asked++; return "9.0.0"; };
  const tell = makeUpdater({ current: "1.0.0", info: null, latest, now: () => t, firstDelayMs: 100, everyMs: 1000 });
  assert.equal(await tell(), null); assert.equal(asked, 0);
  t = 100; assert.deepEqual(await tell(), { available: "9.0.0" });
  t = 500; assert.equal(await tell(), null); assert.equal(asked, 1);
  t = 1200; assert.equal(await tell(), null); assert.equal(asked, 2); // 같은 버전은 한 번만 알린다
  const off = makeUpdater({ current: "1.0.0", info: { root: "/x", repo: "o/r", ref: "main" }, latest, setting: () => "off", now: () => 0, firstDelayMs: 0, apply: async () => { throw new Error("부르면 안 된다"); } });
  assert.equal(await off(), null);
});

// ── 끊겼다 다시 잇기 ─────────────────────────────────────────────────────────

test("답을 올리다 끊기면 버리지 않고 이어질 때까지 다시 보낸다", async () => {
  let n = 0; const waits = [];
  const call = async () => { if (n++ < 6) throw new TypeError("fetch failed"); return { ok: true, status: 200 }; };
  assert.equal(await report("job-1", [{ type: "done", text: "네" }], { call, wait: async (ms) => { waits.push(ms); } }), true);
  assert.equal(n, 7);
  assert.deepEqual(waits, [500, 1000, 2000, 4000, 8000, 15000]);
});

test("서버가 그 일을 모르면(다시 켜짐) 그만두고, 오래 안 되면 포기한다", async () => {
  let calls = 0;
  assert.equal(await report("job-1", [{ type: "delta", text: "가" }], { call: async () => { calls++; return { ok: false, status: 404 }; }, wait: async () => {} }), false);
  assert.equal(calls, 1);
  let t = 0;
  assert.equal(await report("job-1", [{ type: "delta", text: "가" }], { call: async () => { throw new TypeError("fetch failed"); }, now: () => t, wait: async (ms) => { t += ms; }, giveUpMs: 60_000 }), false);
  assert.ok(t >= 60_000 && t < 80_000);
});

test("답하다 꺼졌으면 다시 켜질 때 화면에 알린다 (일의 번호만 적어 둔다)", async () => {
  noteInflight("0b6f4f2e-1111-4222-8333-444455556666");
  assert.deepEqual(Object.keys(read("inflight.json")).sort(), ["at", "id", "ids"]);
  const sent = [];
  assert.equal(await closeInterrupted({ send: async (id, events) => { sent.push([id, events]); } }), true);
  assert.equal(sent[0][0], "0b6f4f2e-1111-4222-8333-444455556666");
  assert.equal(sent[0][1][0].type, "error"); assert.equal(sent[0][1][0].code, "helper_restarted");
  assert.equal(read("inflight.json"), null);
  // 여러 일을 함께 하다 꺼졌으면 모두 알린다
  noteInflight(["0b6f4f2e-1111-4222-8333-444455556666", "0b6f4f2e-1111-4222-8333-444455557777"]);
  sent.length = 0; await closeInterrupted({ send: async (id) => { sent.push(id); } });
  assert.deepEqual(sent, ["0b6f4f2e-1111-4222-8333-444455556666", "0b6f4f2e-1111-4222-8333-444455557777"]);
  assert.equal(await closeInterrupted({ send: async () => { throw new Error("부르면 안 된다"); } }), false);
});

test("다시 잇는 간격은 2초에서 30초까지 늘어난다", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(retryDelay), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

const context = { model: "claude:sonnet", models: [{ slug: "claude:sonnet", name: "Claude Sonnet" }], tools: [], serverInstructions: "", guide: "" };
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test("인사: 상태는 서버가 받는다고 알려 준 뒤부터만 싣는다", () => {
  assert.equal("state" in helloOf({ context, version: "1.0.0", features: [], state: "login" }), false);
  assert.equal(helloOf({ context, version: "1.0.0", features: ["state"], state: "login" }).state, "login");
});

test("서버에 닿지 않으면 끄지 않고 다시 잇고, 이어지면 알린다", async () => {
  const controller = new AbortController(); const logs = []; const links = []; let n = 0;
  const call = async () => {
    n++;
    if (n === 2 || n === 3) throw new TypeError("fetch failed");
    if (n === 4) return json({}, 502);
    if (n >= 6) controller.abort();
    return json({ job: null, features: ["state"] });
  };
  await serve({ version: "1.0.0", log: (line) => logs.push(line), signal: controller.signal, call, prepareImpl: async () => context, handleImpl: async () => ({ ok: true }), healthImpl: () => ({ state: "ok" }), onLink: (link) => links.push(link), closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.deepEqual(links, ["connected", "reconnecting", "reconnecting", "reconnecting", "connected", "connected"]);
  assert.equal(logs.filter((l) => /닿지 않아요/.test(l)).length, 1);
  assert.equal(logs.filter((l) => /다시 연결됐어요/.test(l)).length, 1);
});

test("AI 로그인이 풀리면 상태를 '로그인 필요'로 알리고, 한 번만 묻는다", async () => {
  const controller = new AbortController(); const hellos = []; let asked = 0; let n = 0;
  const call = async (_path, body) => { hellos.push(body.state ?? null); if (++n >= 3) controller.abort(); return json({ job: null, features: ["state"] }); };
  await serve({ version: "1.0.0", log: () => {}, signal: controller.signal, call, prepareImpl: async () => context, handleImpl: async () => ({ ok: true }), healthImpl: () => ({ state: "login", what: "claude" }), onNeedLogin: () => { asked++; }, closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.deepEqual(hellos, [null, "login", "login"]);
  assert.equal(asked, 1);
});

test("턴이 로그인 문제로 실패하면 바로 상태를 다시 본다", async () => {
  const controller = new AbortController(); const hellos = []; let signedIn = true; let n = 0;
  const call = async (_path, body) => { hellos.push(body.state ?? null); n++; if (n >= 4) controller.abort(); return json({ job: n === 2 ? { id: "j1", text: "안녕" } : null, features: ["state"] }); };
  await serve({ version: "1.0.0", log: () => {}, signal: controller.signal, call, prepareImpl: async () => context, handleImpl: async () => { signedIn = false; return { ok: false, code: "claude_signed_out" }; }, healthImpl: () => (signedIn ? { state: "ok" } : { state: "login", what: "claude" }), closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.deepEqual(hellos, [null, "ok", "login", "login"]);
  assert.equal(read("inflight.json"), null);
});

test("새 버전으로 바꿨으면 '업데이트 중'을 알리고 다시 켜 달라고 끝낸다. 그사이 온 일은 하고 끝낸다", async () => {
  const hellos = []; const handled = []; let n = 0;
  const call = async (_path, body) => { hellos.push([body.state ?? null, body.wait]); n++; return json({ job: n === 2 ? { id: "late", text: "하나만 더" } : null, features: ["state"] }); };
  await assert.rejects(serve({ version: "1.0.0", log: () => {}, call, prepareImpl: async () => context, handleImpl: async (job) => { handled.push(job.id); return { ok: true }; }, healthImpl: () => ({ state: "ok" }), updater: async () => ({ updated: "1.0.1" }), closeInterruptedImpl: async () => false, wait: async () => {} }), { code: "restart" });
  assert.deepEqual(hellos, [[null, false], ["updating", false]]);
  assert.deepEqual(handled, ["late"]);
});

test("이름표 없는 첫 인사에 온 '대기'는 알리지 않는다 (방금 꺼진 내 옛 프로세스일 수 있다)", async () => {
  const controller = new AbortController(); const lines = []; let n = 0;
  const call = async (_path, body) => { n++; if (n >= 3) controller.abort(); return json({ job: null, features: ["device", "state"], standby: n === 1 ? { lead: "Linux x64" } : null }); };
  await serve({ version: "1.0.0", log: (m) => lines.push(m), signal: controller.signal, call, prepareImpl: async () => context, handleImpl: async () => ({ ok: true }), healthImpl: () => ({ state: "ok" }), device: { id: "device-abcdefgh", startedAt: 1, label: "Linux x64" }, closeInterruptedImpl: async () => false, wait: async () => {} });
  assert.equal(lines.some((m) => /맡고 있어요|이제 이 컴퓨터가/.test(m)), false);
});
