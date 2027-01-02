import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeInstallCommand, makeAiLogin } from "../src/ai-login.mjs";
import { claudeLogin, claudeLoginCommand } from "../src/claude-code.mjs";
import { checkHealth } from "../src/health.mjs";
import { homeOf } from "../src/home.mjs";
import { helloOf, loadModels, modelsOrNone } from "../src/relay.mjs";

test("Claude를 고르면: 없으면 공식 설치를 하고(그동안 '설치 중') 로그인 화면을 연다", async () => {
  let here = false; const did = []; let finish;
  const ai = makeAiLogin({ available: () => here, loggedIn: () => false, forget: () => did.push("forget"), install: () => new Promise((resolve) => { finish = () => { here = true; resolve(true); }; }), login: async () => did.push("login") });
  const going = ai.claude();
  assert.deepEqual(ai.progress(), { claude: "installing" }); assert.equal(await ai.claude(), "busy"); // 받는 중에 또 눌러도 한 번만 받는다
  finish(); assert.equal(await going, "opened");
  assert.deepEqual(ai.progress(), {}); assert.deepEqual(did, ["forget", "login", "forget"]);
});

test("Claude 설치가 안 되면 '실패'를 알리고, 다시 누르면 다시 받는다", async () => {
  let n = 0; const ai = makeAiLogin({ available: () => n > 1, loggedIn: () => true, forget: () => {}, install: async () => { n++; if (n === 1) throw new Error("막힘"); }, login: async () => assert.fail("이미 로그인돼 있다") });
  assert.equal(await ai.claude(), "failed"); assert.deepEqual(ai.progress(), { claude: "failed" });
  assert.equal(await ai.claude(), "already"); assert.deepEqual(ai.progress(), {});
});

test("로그인을 다시 누르면 앞의 것을 거두고 새로 연다. 윈도우 Claude는 두 번째부터 창이 보인다", async () => {
  const seen = []; const wait = ({ signal, visible }) => new Promise((resolve) => { seen.push(visible); signal.addEventListener("abort", resolve, { once: true }); if (seen.length === 2) resolve(); });
  const ai = makeAiLogin({ background: true, platform: "win32", available: () => true, loggedIn: () => false, forget: () => {}, login: wait, chatgptLogin: ({ signal }) => new Promise((resolve, reject) => { chat.push(signal); signal.addEventListener("abort", () => reject(new Error("거둠")), { once: true }); if (chat.length === 2) resolve(); }) });
  const chat = [];
  const first = ai.claude(); await new Promise((r) => setTimeout(r, 5)); assert.equal(await ai.claude(), "opened"); assert.equal(await first, "again"); assert.deepEqual(seen, [false, true]);
  const one = ai.chatgpt(); await new Promise((r) => setTimeout(r, 5)); assert.equal(await ai.chatgpt(), "opened"); assert.equal(await one, "again");
  assert.equal(chat[0].aborted, true); assert.equal(chat[1].aborted, false);
});

test("로그인을 거두면 프로그램을 끄고 끝난다", { skip: process.platform === "win32" }, async () => {
  const cancel = new AbortController(); let killed = 0; const on = {};
  const going = claudeLogin({ signal: cancel.signal, spawnImpl: () => ({ on: (name, fn) => { on[name] = fn; }, kill: () => { killed++; on.close(null); } }) });
  cancel.abort(); assert.equal(await going, false); assert.equal(killed, 1);
});

test("설치하는 것은 Anthropic의 공식 스크립트뿐이고, 창을 보일 때는 새 창으로 연다", () => {
  const win = claudeInstallCommand("win32"); assert.equal(win.command, "powershell");
  const script = Buffer.from(win.args.at(-1), "base64").toString("utf16le");
  assert.deepEqual(script.match(/https?:\/\/\S+/g), ["https://claude.ai/install.ps1"]);
  assert.match(claudeInstallCommand("darwin").args[1], /https:\/\/claude\.ai\/install\.sh \| bash$/);
  assert.equal(claudeLoginCommand({ visible: true, file: "C:\\Users\\홍 길동\\.local\\bin\\claude.exe" })[0], 'start "Claude" /wait "C:\\Users\\홍 길동\\.local\\bin\\claude.exe" auth login');
});

test("AI마다의 상태는 서버가 받는다고 한 뒤부터만 싣는다. 하는 중인 설치를 덧씌운다", () => {
  const health = checkHealth({ hasClaude: () => false, loggedIn: () => null, hasChatgpt: () => true });
  assert.deepEqual(health, { state: "ok", ais: { claude: "missing", chatgpt: "ok" } });
  const home = homeOf(health, { claude: "installing" }); assert.deepEqual(home.ais, { claude: "installing", chatgpt: "ok" });
  const context = { model: null, models: [] };
  assert.equal("ais" in helloOf({ context, version: "1", features: ["home"], home }).home, false);
  assert.deepEqual(helloOf({ context, version: "1", features: ["home", "ais"], home }).home.ais, home.ais);
});

test("쓸 AI가 없어도 꺼지지 않는다. 로그인하지 않은 Claude가 기본 모델이 되지 않는다", async () => {
  assert.deepEqual(await modelsOrNone(async () => { throw Object.assign(new Error("없음"), { code: "no_models" }); }), { models: [], model: null });
  await assert.rejects(modelsOrNone(async () => { throw new Error("다른 오류"); }), /다른 오류/);
  await assert.rejects(loadModels({ hasClaude: false, hasChatgpt: false }), { code: "no_models" });
  assert.match((await loadModels({ hasClaude: true, hasChatgpt: false })).model, /^claude:/);
});
