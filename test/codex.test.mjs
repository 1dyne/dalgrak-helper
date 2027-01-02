import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-codex-home-"));
const { AppServer, codexApproval, CODEX_PROVIDER_ARGS, changedFiles, pickUploads, projectDir, runCodexTurn, savedThread, snapshot, uploadFiles, UPLOAD_MAX_CHARS } = await import("../src/codex.mjs");
const { TurnError } = await import("../src/agent.mjs");
const { shellLaunch, winArg } = await import("../src/launchers.mjs");
const { newActivity } = await import("../src/workspace.mjs");
const { answer } = await import("../src/relay.mjs");

const FAKE = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));
let n = 0;
function setup(mode, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "dalgrak-codex-work-"));
  const logFile = join(root, "fake.log");
  process.env.FAKE_MODE = mode; process.env.FAKE_LOG = logFile;
  const job = { text: "몸통을 만들어줘", history: [], projectId: `p${++n}`, projectName: `시험/프로젝트 ${n}`, channel: "me", ...overrides.job };
  const deltas = []; const statuses = []; const tools = []; const tokens = [];
  const options = {
    job, model: "gpt-test", instructions: "규칙", version: "9.9.9", root, command: process.execPath, baseArgs: [FAKE],
    getToken: async (o) => { tokens.push(!!o?.force); return o?.force ? "new" : "old"; },
    callTool: async (name, args) => { tools.push([name, args]); return overrides.tool ?? { ok: true, text: "저장했어요" }; },
    onDelta: (d) => deltas.push(d), onStatus: (s) => statuses.push(s)
  };
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { options, job, root, deltas, statuses, tools, tokens, log };
}

test("문서대로 띄우고, 인사하고, 스레드를 열고, 답을 흘려받아 끝낸다", async () => {
  const t = setup("ok");
  const text = await runCodexTurn(t.options);
  assert.equal(t.deltas.join(""), "몸통을 만들었어요.");
  const log = t.log(); const boot = log.find((l) => l.boot);
  // 실행 플래그와 토큰 전달
  assert.deepEqual(boot.args, CODEX_PROVIDER_ARGS);
  assert.deepEqual(CODEX_PROVIDER_ARGS.slice(0, 3), ["app-server", "--listen", "stdio://"]);
  assert.ok(CODEX_PROVIDER_ARGS.includes('model_providers.openai_chatgpt_plan.env_key="ACCESS_TOKEN"'));
  assert.ok(CODEX_PROVIDER_ARGS.includes("model_providers.openai_chatgpt_plan.supports_websockets=false"));
  assert.equal(boot.token, "old");
  // 작업 폴더는 프로젝트 이름(폴더에 못 쓰는 글자는 바꿈)
  assert.equal(boot.cwd.endsWith(`시험-프로젝트 ${n}`), true);
  // 대화 순서
  const methods = log.filter((l) => l.got).map((l) => l.got.method);
  assert.deepEqual(methods, ["initialize", "initialized", "thread/start", "turn/start"]);
  const init = log.find((l) => l.got?.method === "initialize").got.params;
  assert.deepEqual(init.clientInfo, { name: "dalgrak_forge", title: "Dalgrak Forge", version: "9.9.9" });
  assert.deepEqual(log.find((l) => l.got?.method === "thread/start").got.params, { model: "gpt-test" });
  const turn = log.find((l) => l.got?.method === "turn/start").got.params;
  assert.equal(turn.threadId, "thread-new");
  assert.match(turn.input[0].text, /^규칙/);
  assert.match(turn.input[0].text, /몸통을 만들어줘$/);
  // 스레드를 기억하고, 만든 파일을 답에 적고, 올릴 수 있는 것만 올린다
  assert.equal(savedThread(t.job), "thread-new");
  assert.match(text, /만든 파일/);
  assert.match(text, /- body\.scad · 달그락 대장간에도 올렸어요/);
  assert.match(text, /- 사진\.png\n|- 사진\.png$/m);
  assert.match(text, /사진\.png \(글자로 된 설계 파일이 아니에요\)/);
  assert.equal(t.tools.length, 1);
  assert.equal(t.tools[0][0], "log_team_turn");
  assert.deepEqual(t.tools[0][1].files, [{ agent: "me", filename: "body.scad", content: "cube([88,72,21]);\n" }]);
  assert.equal(t.tools[0][1].channel, "me"); assert.equal(t.tools[0][1].mode, "work");
});

test("다음 턴은 저장한 스레드를 이어가고, 규칙을 다시 붙이지 않는다", async () => {
  const t = setup("ok");
  await runCodexTurn(t.options);
  writeFileSync(process.env.FAKE_LOG, "");
  await runCodexTurn({ ...t.options, job: { ...t.job, text: "뚜껑도 만들어줘" } });
  const log = t.log();
  assert.deepEqual(log.filter((l) => l.got).map((l) => l.got.method), ["initialize", "initialized", "thread/resume", "turn/start"]);
  assert.deepEqual(log.find((l) => l.got?.method === "thread/resume").got.params, { threadId: "thread-new" });
  assert.equal(log.find((l) => l.got?.method === "turn/start").got.params.input[0].text, "뚜껑도 만들어줘");
  assert.ok(t.statuses.includes("Codex가 이어서 작업하는 중"));
});

test("이어갈 스레드를 서버가 모르면 새로 시작한다", async () => {
  const t = setup("ok");
  await runCodexTurn(t.options);
  process.env.FAKE_MODE = "noresume"; writeFileSync(process.env.FAKE_LOG, "");
  await runCodexTurn(t.options);
  assert.deepEqual(t.log().filter((l) => l.got).map((l) => l.got.method), ["initialize", "initialized", "thread/resume", "thread/start", "turn/start"]);
});

test("아무 말 없이 실패하면 토큰을 새로 받아 다시 띄우고 스레드를 잇는다", async () => {
  const t = setup("expire");
  const text = await runCodexTurn(t.options);
  assert.match(text, /^몸통을 만들었어요\./);
  assert.deepEqual(t.tokens, [false, true]);
  const boots = t.log().filter((l) => l.boot).map((l) => l.token);
  assert.deepEqual(boots, ["old", "new"]);
  assert.ok(t.log().some((l) => l.got?.method === "thread/resume" && l.got.params.threadId === "thread-new"));
});

test("끝내 실패하면 그 상태로 알리고, 성공으로 치지 않는다", async () => {
  const t = setup("failed");
  await assert.rejects(runCodexTurn(t.options), (error) => error instanceof TurnError && error.code === "codex_turn_failed" && !error.streamed && /끝내지 못했어요/.test(error.message));
});

const replies = (t) => t.log().filter((l) => l.got && l.got.method === undefined).map((l) => l.got);

test("Codex가 명령 실행 허락을 물으면: 코드 작업이 아닐 때는 묻지 않고 하지 않는다(decline)", async () => {
  delete process.env.FAKE_ASK;
  const t = setup("approval");
  const text = await runCodexTurn(t.options);
  assert.deepEqual(replies(t), [{ id: 901, result: { decision: "decline" } }], "프로토콜이 정한 답의 모양");
  assert.ok(t.statuses.some((s) => /허락을 물었지만/.test(s)));
  assert.match(text, /몸통을 만들었어요/, "거절한 뒤에도 턴은 이어 간다");
});

test("Codex가 명령 실행 허락을 물으면: 연결 앱 창의 대답을 accept / decline으로 돌려준다", async () => {
  delete process.env.FAKE_ASK;
  const asked = [];
  const coding = (allow) => ({ activity: newActivity(), permitCommand: async (command, info) => { asked.push([command, info]); return { allow }; } });
  const yes = setup("approval");
  await runCodexTurn({ ...yes.options, coding: { ...coding(true), dir: yes.root, before: new Map(), codexArgs: [], codexEnv: {}, rules: "규칙", note: "" } });
  assert.deepEqual(replies(yes), [{ id: 901, result: { decision: "accept" } }]);
  assert.equal(asked[0][0], "rm -rf /"); assert.equal(asked[0][1].reason, "clean up"); assert.equal(asked[0][1].cwd, realpathSync(yes.root));
  const no = setup("approval");
  await runCodexTurn({ ...no.options, coding: { ...coding(false), dir: no.root, before: new Map(), codexArgs: [], codexEnv: {}, rules: "규칙", note: "" } });
  assert.deepEqual(replies(no), [{ id: 901, result: { decision: "decline" } }]);
  // 묻다가 문제가 나도 답을 빼먹지 않는다(Codex가 끝없이 기다리지 않게)
  const broken = setup("approval");
  await runCodexTurn({ ...broken.options, coding: { activity: newActivity(), permitCommand: async () => { throw new Error("stdin"); }, dir: broken.root, before: new Map(), codexArgs: [], codexEnv: {}, rules: "규칙", note: "" } });
  assert.deepEqual(replies(broken), [{ id: 901, result: { decision: "decline" } }]);
});

test("Codex의 다른 물음: 파일 바꾸기·인터넷·입력 보내기는 묻지 않고 decline, 모양을 확인하지 못한 물음은 오류로 거절", async () => {
  process.env.FAKE_ASK = JSON.stringify([
    { method: "item/fileChange/requestApproval", params: { reason: "write outside workspace", grantRoot: "/etc" } },
    { method: "item/commandExecution/requestApproval", params: { command: "curl https://example.com", networkApprovalContext: { host: "example.com", protocol: "https" } } },
    { method: "item/commandExecution/requestApproval", params: { command: "y", kind: "writeStdin" } },
    { method: "item/commandExecution/requestApproval", params: { command: null } },
    { method: "item/permissions/requestApproval", params: { cwd: "/w", permissions: { network: { enabled: true } } } },
    { method: "mcpServer/elicitation/request", params: {} }
  ]);
  const t = setup("approval");
  const asked = []; const activity = newActivity();
  try { await runCodexTurn({ ...t.options, coding: { activity, permitCommand: async (c) => { asked.push(c); return { allow: true }; }, dir: t.root, before: new Map(), codexArgs: [], codexEnv: {}, rules: "규칙", note: "" } }); }
  finally { delete process.env.FAKE_ASK; }
  assert.deepEqual(replies(t), [
    { id: 901, result: { decision: "decline" } }, { id: 902, result: { decision: "decline" } }, { id: 903, result: { decision: "decline" } }, { id: 904, result: { decision: "decline" } },
    { id: 905, error: { code: -32601, message: "not supported by this client" } }, { id: 906, error: { code: -32601, message: "not supported by this client" } }
  ]);
  assert.deepEqual(asked, [], "사람에게 물어볼 것이 아닌 물음은 창에 띄우지 않는다");
  assert.deepEqual(activity.denied.map((d) => d.what), ["파일 바꾸기 (/etc)", "curl https://example.com", "y", "Codex가 물어 온 일", "item/permissions/requestApproval", "mcpServer/elicitation/request"]);
});

test("codexApproval: 답은 프로토콜이 정한 값만 쓴다", async () => {
  // Codex 저장소의 CommandExecutionRequestApprovalResponse.json · FileChangeRequestApprovalResponse.json 의 decision 값
  const DECISIONS = ["accept", "acceptForSession", "decline", "cancel"];
  const base = { threadId: "t", turnId: "u", itemId: "i", startedAtMs: 1 };
  const coding = { permitCommand: async (command) => ({ allow: command === "npm test" }) };
  for (const [message, want] of [
    [{ id: 1, method: "item/commandExecution/requestApproval", params: { ...base, command: "npm test", kind: "command" } }, "accept"],
    [{ id: 2, method: "item/commandExecution/requestApproval", params: { ...base, command: "npm publish" } }, "decline"],
    [{ id: 3, method: "item/commandExecution/requestApproval", params: { ...base, command: "npm test", kind: "humanCommand", approvalId: "a" } }, "decline"],
    [{ id: 4, method: "item/fileChange/requestApproval", params: { ...base } }, "decline"]
  ]) {
    const reply = await codexApproval(message, { coding, activity: newActivity() });
    assert.deepEqual(Object.keys(reply), ["result"]); assert.deepEqual(Object.keys(reply.result), ["decision"]);
    assert.ok(DECISIONS.includes(reply.result.decision)); assert.equal(reply.result.decision, want);
  }
  assert.deepEqual(await codexApproval({ id: 5, method: "execCommandApproval", params: { command: ["ls"] } }, { coding }), { error: { code: -32601, message: "not supported by this client" } }, "옛 API의 물음은 답의 모양이 달라 거절한다");
  assert.deepEqual(await codexApproval({ id: 6, method: "item/commandExecution/requestApproval" }, {}), { result: { decision: "decline" } });
});

/** 가짜 자식 프로세스: 실제로는 아무것도 띄우지 않는다 */
function fakeSpawn() {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = () => { child.emit("close", null); };
    calls.push({ command, args, options, child });
    return child;
  };
  return { calls, spawnImpl };
}

test("윈도우에서는 codex(.cmd)를 셸을 거쳐 한 줄 명령으로 띄운다 (Claude Code와 같은 방식)", async () => {
  const args = ["app-server", "--listen", "stdio://", "-c", 'model_provider="openai_chatgpt_plan"', "-c", `mcp_servers.dalgrak_bench.env={ DALGRAK_BENCH_MAILBOX = ${JSON.stringify("C:\\Users\\me\\AppData\\m")} }`, "-c", "x=false"];
  const win = fakeSpawn();
  new AppServer({ command: "codex", args, cwd: "C:\\work", env: {}, spawnImpl: win.spawnImpl, platform: "win32" });
  assert.equal(win.calls[0].command, 'codex app-server --listen stdio:// -c "model_provider=\\"openai_chatgpt_plan\\"" -c "mcp_servers.dalgrak_bench.env={ DALGRAK_BENCH_MAILBOX = \\"C:\\\\Users\\\\me\\\\AppData\\\\m\\" }" -c x=false');
  assert.deepEqual(win.calls[0].args, [], "인자는 따로 주지 않는다(셸을 거칠 때 Node가 경고를 찍는다)");
  assert.equal(win.calls[0].options.shell, true); assert.equal(win.calls[0].options.windowsHide, true); assert.equal(win.calls[0].options.cwd, "C:\\work");
  // 실행 파일 경로에 공백이 있으면 따옴표로 싼다
  const spaced = fakeSpawn();
  new AppServer({ command: "C:\\Program Files\\nodejs\\codex.cmd", args: ["app-server"], env: {}, spawnImpl: spaced.spawnImpl, platform: "win32" });
  assert.equal(spaced.calls[0].command, '"C:\\Program Files\\nodejs\\codex.cmd" app-server');
  // 맥·리눅스: 셸 없이 인자 배열 그대로
  for (const platform of ["linux", "darwin"]) {
    const nix = fakeSpawn();
    new AppServer({ command: "codex", args, env: {}, spawnImpl: nix.spawnImpl, platform });
    assert.equal(nix.calls[0].command, "codex"); assert.deepEqual(nix.calls[0].args, args); assert.equal(nix.calls[0].options.shell, false);
  }
  // 한 칸 만들기: 따옴표 앞과 끝의 역슬래시는 두 배
  assert.equal(winArg("plain"), "plain"); assert.equal(winArg(""), '""'); assert.equal(winArg("a b"), '"a b"');
  assert.equal(winArg('say "hi"'), '"say \\"hi\\""'); assert.equal(winArg("C:\\my dir\\"), '"C:\\my dir\\\\"'); assert.equal(winArg('a\\"b'), '"a\\\\\\"b"');
  assert.deepEqual(shellLaunch("claude", ["-p", "a&b"], "win32"), { command: 'claude -p "a&b"', args: [], shell: true });
});

test("윈도우에서 턴을 끝까지: 셸로 띄운 Codex와 줄 단위로 말하고, 없으면 설치 방법을 말한다", async () => {
  const t = setup("ok");
  const { calls, spawnImpl } = fakeSpawn();
  const turn = runCodexTurn({ ...t.options, command: "codex", baseArgs: [], spawnImpl, platform: "win32" });
  await new Promise((r) => setTimeout(r, 20));
  const child = calls[0].child;
  assert.ok(calls[0].command.startsWith("codex app-server --listen stdio:// -c ")); assert.equal(calls[0].options.shell, true);
  const say = (m) => child.stdout.write(`${JSON.stringify(m)}\n`);
  const got = [];
  child.stdin.on("data", (chunk) => { for (const line of String(chunk).trim().split("\n")) { const m = JSON.parse(line); got.push(m.method);
    if (m.method === "initialize") say({ id: m.id, result: {} });
    if (m.method === "thread/start") say({ id: m.id, result: { thread: { id: "th-win" } } });
    if (m.method === "turn/start") { say({ id: m.id, result: {} }); say({ method: "item/agentMessage/delta", params: { delta: "됐어요." } }); say({ method: "turn/completed", params: { turn: { status: "completed" } } }); }
  } });
  assert.match(await turn, /^됐어요\./);
  assert.deepEqual(got, ["initialize", "initialized", "thread/start", "turn/start"]);
  // 없을 때: 셸이 "'codex' is not recognized…"를 찍고 끝난다(ENOENT가 오지 않는다)
  const missing = fakeSpawn();
  const t2 = setup("ok");
  const failed = runCodexTurn({ ...t2.options, command: "codex", baseArgs: [], spawnImpl: missing.spawnImpl, platform: "win32" });
  await new Promise((r) => setTimeout(r, 20));
  missing.calls[0].child.stderr.write("'codex' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n");
  await new Promise((r) => setTimeout(r, 10));
  missing.calls[0].child.emit("close", 1);
  await assert.rejects(failed, (error) => error.code === "codex_missing" && /npm i -g @openai\/codex/.test(error.message));
  // 다른 까닭으로 꺼진 것은 "없다"고 하지 않는다
  const crashed = fakeSpawn();
  const t3 = setup("ok");
  const died = runCodexTurn({ ...t3.options, command: "codex", baseArgs: [], spawnImpl: crashed.spawnImpl, platform: "win32" });
  await new Promise((r) => setTimeout(r, 20));
  crashed.calls[0].child.stderr.write("panic: something broke\n");
  await new Promise((r) => setTimeout(r, 10));
  crashed.calls[0].child.emit("close", 1);
  await assert.rejects(died, (error) => error.code === "codex_exited");
});

test("도중에 꺼지면 멈춘 것으로 알린다", async () => {
  const t = setup("crash");
  await assert.rejects(runCodexTurn(t.options), (error) => error instanceof TurnError && error.code === "codex_exited");
});

test("Codex가 설치돼 있지 않으면 설치 방법을 말한다", async () => {
  const t = setup("ok");
  await assert.rejects(runCodexTurn({ ...t.options, command: "codex-does-not-exist-here", baseArgs: [] }), (error) => error.code === "codex_missing" && /npm i -g @openai\/codex/.test(error.message));
});

test("Codex로 못 하면 그 턴만 일반 방식으로 답하고, 이미 말이 나온 뒤의 실패는 그대로 알린다", async () => {
  const context = { models: [{ slug: "m" }], model: "m", tools: [], serverInstructions: "", guide: "" };
  const job = { text: "안녕", history: [], projectId: null, projectName: null, channel: "main" };
  const statuses = [];
  const fell = await answer({ job, context, version: "1", which: "codex", onDelta() {}, onStatus: (s) => statuses.push(s), codexTurn: async () => { throw new TurnError("codex_missing", "없음"); }, responsesTurn: async () => "일반 답" });
  assert.equal(fell, "일반 답");
  assert.deepEqual(statuses, ["Codex가 없어 일반 방식으로 답해요"]);
  await assert.rejects(answer({ job, context, version: "1", which: "codex", onDelta() {}, onStatus() {}, codexTurn: async () => { throw Object.assign(new TurnError("codex_exited", "꺼짐"), { streamed: "반쯤" }); }, responsesTurn: async () => "일반 답" }), { code: "codex_exited" });
  assert.equal(await answer({ job, context, version: "1", which: "responses", onDelta() {}, onStatus() {}, codexTurn: async () => "코덱스", responsesTurn: async () => "일반 답" }), "일반 답");
});

test("바뀐 파일만 고르고, 올릴 수 없는 파일은 이유와 함께 뺀다", () => {
  const dir = mkdtempSync(join(tmpdir(), "dalgrak-files-"));
  writeFileSync(join(dir, "keep.md"), "그대로");
  const before = snapshot(dir);
  writeFileSync(join(dir, "a.scad"), "cube(1);");
  writeFileSync(join(dir, "big.md"), "가".repeat(UPLOAD_MAX_CHARS + 1));
  writeFileSync(join(dir, "bin.stl"), Buffer.from([0, 1, 2, 3]));
  writeFileSync(join(dir, "ascii.stl"), "solid x\nendsolid x\n");
  writeFileSync(join(dir, "뚜껑.scad"), "cube(2);");
  const changed = changedFiles(before, snapshot(dir));
  assert.deepEqual(changed, ["a.scad", "ascii.stl", "big.md", "bin.stl", "뚜껑.scad"]);
  const { upload, skipped } = pickUploads(dir, changed);
  assert.deepEqual(upload.map((f) => f.filename), ["a.scad", "ascii.stl"]);
  assert.deepEqual(skipped.map((s) => s.path), ["big.md", "bin.stl", "뚜껑.scad"]);
});

test("메인 방에서 한 작업은 올리지 않고 그렇게 말하며, 서버가 거절하면 이유를 전한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dalgrak-up-"));
  writeFileSync(join(dir, "a.scad"), "cube(1);");
  const main = await uploadFiles({ job: { projectId: "p", channel: "main" }, dir, paths: ["a.scad"], callTool: async () => { throw new Error("부르면 안 됨"); } });
  assert.deepEqual(main.uploaded, []); assert.match(main.note, /올리지 않았어요/);
  const refused = await uploadFiles({ job: { projectId: "p", channel: "hw" }, dir, paths: ["a.scad"], callTool: async () => ({ ok: false, text: "[거절됨] 브레인스토밍 단계에서는 record_brainstorm으로 기록하세요." }) });
  assert.deepEqual(refused.uploaded, []); assert.match(refused.note, /올리지 못한 파일이 있어요: 브레인스토밍 단계에서는/);
});

test("프로젝트 폴더 이름은 폴더에 쓸 수 없는 글자를 바꾼다", () => {
  const root = mkdtempSync(join(tmpdir(), "dalgrak-dir-"));
  assert.equal(projectDir({ projectName: 'a/b:c*?"<>|' }, root), join(root, "a-b-c------"));
  assert.equal(projectDir({ projectId: "id-1" }, root), join(root, "id-1"));
});

test("사진은 app-server의 image 입력으로 넘긴다(사진이 아닌 것은 뺀다)", async () => {
  const { codexImages } = await import("../src/codex.mjs");
  const png = "data:image/jpeg;base64,/9j/4AAQ";
  assert.deepEqual(codexImages({ images: [{ dataUrl: png }, { dataUrl: "data:text/html;base64,PGI+" }, {}] }), [{ type: "image", url: png }]);
  assert.deepEqual(codexImages({}), []);
});

test("일하는 도중에 온 말을 돌고 있는 턴에 끼워 넣고, 받았을 때만 읽은 것으로 친다", async () => {
  const { createEar } = await import("../src/ear.mjs"); const t = setup("steer"); const ear = createEar(); const heard = []; ear.told((id) => heard.push(id)); ear.push({ id: "s1", text: "[사용자가 직접 한 말]\n손잡이 먼저" });
  await runCodexTurn({ ...t.options, ear });
  assert.deepEqual(t.log().find((l) => l.got?.method === "turn/steer").got.params, { threadId: "thread-new", expectedTurnId: "turn-1", input: [{ type: "text", text: "[사용자가 직접 한 말]\n손잡이 먼저" }] }); assert.deepEqual(heard, ["s1"]);
});
