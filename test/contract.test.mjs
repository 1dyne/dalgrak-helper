import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// 달그락 웹의 새 약속(vibe-forge docs/HELPER-CODING.md)에 맞춘 것들:
// approval 사건, 인사의 coding, 올린 기록의 method, activity를 받을 때 목록 글 빼기, 조용한 동안의 소식.
// 진짜 서버·AI·보드는 쓰지 않는다.
process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-contract-home-"));
delete process.env.DALGRAK_CODING; delete process.env.DALGRAK_ENGINE;

const { APPROVAL_LABEL_MAX, approve, gate, makeCodingConsent } = await import("../src/approvals.mjs");
const { createBench } = await import("../src/bench.mjs");
const { fetchWorkspaceFiles, flashTakesMethod, openCoding } = await import("../src/coding.mjs");
const { ARDUINO_CLI_VERSION } = await import("../src/compile.mjs");
const { answer, codingState, handle, helloOf, serve } = await import("../src/relay.mjs");
const { newActivity } = await import("../src/workspace.mjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 웹이 받는 값(apps/web/lib/helper-activity.ts의 APPROVAL_STATES·APPROVAL_KINDS)
const STATES = ["waiting", "allowed", "denied", "no_answer", "no_window"];
const KINDS = ["coding", "command", "upload", "library", "device", "network"];

test("gate: 묻기 직전에 waiting, 대답 뒤에 결과를 알린다", async () => {
  const run = async (answer, extra = {}) => { const seen = []; const result = await gate({ projectId: "g1", kind: "upload", key: `k-${Math.random()}`, label: "firmware/esp32 → /dev/ttyUSB0", ask: async () => { seen.push("asked"); return answer; }, canAsk: () => true, onApproval: (e) => seen.push(e), ...extra }); return { seen, result }; };
  const yes = await run("y");
  assert.deepEqual(yes.seen, [{ state: "waiting", kind: "upload", label: "firmware/esp32 → /dev/ttyUSB0" }, "asked", { state: "allowed", kind: "upload", label: "firmware/esp32 → /dev/ttyUSB0" }], "waiting은 사람에게 묻기 전에 간다");
  assert.equal(yes.result.ok, true);
  assert.deepEqual((await run("a")).seen.at(-1).state, "allowed");
  assert.deepEqual((await run("n")).seen.at(-1).state, "denied");
  assert.deepEqual((await run(null)).seen.at(-1).state, "no_answer");
  // 창이 없으면 묻지 않고 no_window 하나만 알린다
  const none = await run("y", { canAsk: () => false });
  assert.deepEqual(none.seen, [{ state: "no_window", kind: "upload", label: "firmware/esp32 → /dev/ttyUSB0" }]);
  assert.equal(none.result.ok, false);
  // 이미 "항상"으로 허락한 일은 묻지 않으므로 알리지 않는다
  approve("g1", "command", "ls -la", "ls -la");
  assert.deepEqual((await run("n", { kind: "command", key: "ls -la" })).seen, []);
  // 묻다가 문제가 나도 기다림 표시가 남지 않게 결과를 알린다
  const seen = [];
  await assert.rejects(gate({ projectId: "g1", kind: "device", key: "x", label: "기기", ask: async () => { throw new Error("stdin closed"); }, canAsk: () => true, onApproval: (e) => seen.push(e.state) }));
  assert.deepEqual(seen, ["waiting", "no_answer"]);
  // 알림이 실패해도 묻는 일은 그대로 한다
  assert.equal((await gate({ projectId: "g1", kind: "library", key: "HX711", label: "HX711", ask: async () => "y", canAsk: () => true, onApproval: () => { throw new Error("net"); } })).ok, true);
});

test("gate: 종류와 상태는 웹이 아는 값이고, label은 한 줄 300자까지", async () => {
  for (const kind of KINDS.filter((k) => k !== "coding")) {
    const seen = [];
    await gate({ projectId: "g2", kind, key: `${kind}-key`, label: `줄 하나\n${"가".repeat(500)}`, ask: async () => "n", canAsk: () => true, onApproval: (e) => seen.push(e) });
    assert.equal(seen.length, 2);
    for (const e of seen) { assert.deepEqual(Object.keys(e).sort(), ["kind", "label", "state"]); assert.ok(STATES.includes(e.state)); assert.equal(e.kind, kind); assert.equal(e.label.length, APPROVAL_LABEL_MAX); assert.ok(!e.label.includes("\n")); }
  }
});

test("코딩 권한: 처음 물을 때 waiting(kind coding)과 결과를 알린다", async () => {
  const consent = (value, answer, canAsk = true) => { let stored = value; const seen = []; return { seen, go: () => makeCodingConsent({ get: () => stored, set: (v) => { stored = v; }, ask: async () => answer, canAsk: () => canAsk, root: "/w" })(async () => {}, (e) => seen.push(`${e.kind}:${e.state}`)) }; };
  let c = consent(undefined, true); assert.deepEqual(await c.go(), { on: true, why: "on" }); assert.deepEqual(c.seen, ["coding:waiting", "coding:allowed"]);
  c = consent(undefined, false); assert.deepEqual(await c.go(), { on: false, why: "off" }); assert.deepEqual(c.seen, ["coding:waiting", "coding:denied"]);
  c = consent(undefined, null); assert.deepEqual(await c.go(), { on: false, why: "no_answer" }); assert.deepEqual(c.seen, ["coding:waiting", "coding:no_answer"]);
  c = consent(undefined, true, false); assert.deepEqual(await c.go(), { on: false, why: "no_window" }); assert.deepEqual(c.seen, ["coding:no_window"]);
  // 이미 정해 둔 것은 묻지 않으므로 알리지 않는다
  c = consent("on", true); await c.go(); assert.deepEqual(c.seen, []);
  c = consent("off", true); await c.go(); assert.deepEqual(c.seen, []);
});

const context = { models: [{ slug: "claude:sonnet", name: "Claude Sonnet" }], model: "claude:sonnet", serverInstructions: "", guide: "", tools: [], version: "1.0.0" };
/** handle을 가짜 답 함수로 돌려, 서버로 보낸 사건을 모은다 */
async function relay(job, during, options = {}) {
  const sent = [];
  await handle({ id: "job-1", text: "해 줘", history: [], ...job }, context, () => {}, { send: async (id, events) => { sent.push(...events); }, flushMs: 5, answerImpl: during, ...options });
  return sent;
}

test("relay: approval 사건은 일의 features에 approval이 있을 때만 보낸다", async () => {
  const during = async ({ onApproval, onStatus }) => { onStatus("컴퓨터의 연결 앱 창에서 확인해 주세요: 명령 실행"); await onApproval({ state: "waiting", kind: "command", label: "x".repeat(900) }); await onApproval({ state: "allowed", kind: "command", label: "npm test" }); return "끝"; };
  const sent = await relay({ features: ["activity", "approval", "coding"] }, during);
  assert.deepEqual(sent.map((e) => e.type), ["status", "approval", "approval", "done"]);
  assert.deepEqual(sent[2], { type: "approval", state: "allowed", kind: "command", label: "npm test" });
  assert.equal(sent[1].label.length, 300);
  // 옛 서버(모르는 사건을 400으로 거절한다)에는 진행 글만 간다
  for (const features of [undefined, [], ["activity"]]) assert.deepEqual((await relay({ features }, during)).map((e) => e.type), ["status", "done"]);
});

test("relay.answer: 확인 알림과 도구 목록을 코드 작업에 잇는다", async () => {
  let got = null;
  const tools = [{ name: "record_firmware_flash", inputSchema: { properties: { method: { enum: ["ide", "helper"] } } } }];
  await answer({ job: { text: "x", projectId: "p", model: "claude:sonnet" }, context: { ...context, tools }, version: "1", onDelta: () => {}, onStatus: () => {}, onApproval: "APPROVAL", claudeTurn: async () => "답", open: async (o) => { got = o; return { off: "꺼짐" }; } });
  assert.equal(got.onApproval, "APPROVAL");
  assert.equal(got.tools, tools);
});

test("인사: coding은 서버가 받는다고 알려 준 뒤부터만 싣는다", async () => {
  assert.equal(codingState("on"), "on"); assert.equal(codingState("off"), "off"); assert.equal(codingState(undefined), "ask"); assert.equal(codingState("maybe"), "ask");
  const base = { context, version: "1.0.0", account: null };
  assert.equal("coding" in helloOf({ ...base, features: [] }), false);
  assert.equal("coding" in helloOf({ ...base, features: ["activity", "approval"] }), false);
  assert.deepEqual(helloOf({ ...base, features: ["coding"], coding: undefined }), { model: "claude:sonnet", version: "1.0.0", account: "Claude Code", models: [{ slug: "claude:sonnet", name: "Claude Sonnet" }], coding: "ask" });
  assert.equal(helloOf({ ...base, features: ["coding"], coding: "on" }).coding, "on");
  assert.equal(helloOf({ ...base, features: ["coding"], coding: "off" }).coding, "off");

  // 고리: 첫 인사는 옛 모양 → 응답의 features를 본 뒤 coding을 싣는다 → 400이면 다시 옛 모양
  const hellos = []; const handled = [];
  const controller = new AbortController();
  const replies = [
    { ok: true, status: 200, json: async () => ({ job: null, account: "다인", features: ["activity", "approval", "coding"] }) },
    { ok: true, status: 200, json: async () => ({ job: { id: "j1", projectName: "저울", features: ["activity", "approval", "coding"] }, features: ["activity", "approval", "coding"] }) },
    { ok: false, status: 400, json: async () => ({ error: "invalid request" }) },
    { ok: true, status: 200, json: async () => ({ job: null }) },
    { ok: true, status: 200, json: async () => ({ job: null }) }
  ];
  const realTimeout = globalThis.setTimeout;
  // 실패 뒤의 기다림(2초)을 시험에서는 건너뛴다
  globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 5), ...rest);
  try {
    await serve({ version: "1.0.0", log: () => {}, signal: controller.signal, prepareImpl: async () => context, handleImpl: async (job) => { handled.push(job.id); },
      call: async (path, body) => { assert.equal(path, "/api/helper/poll"); hellos.push(body); const reply = replies[hellos.length - 1]; if (hellos.length >= replies.length) controller.abort(); return reply; } });
  } finally { globalThis.setTimeout = realTimeout; }
  assert.deepEqual(hellos.map((h) => h.coding), [undefined, "ask", "ask", undefined, undefined]);
  assert.deepEqual(handled, ["j1"]);
  for (const h of hellos) assert.deepEqual(Object.keys(h).filter((k) => !["model", "version", "account", "models", "coding", "wait"].includes(k)), [], "서버의 인사 모양에 없는 항목은 싣지 않는다");
});

const CLI = `/app/arduino/arduino-cli-${ARDUINO_CLI_VERSION}/arduino-cli`;
const PORTS = JSON.stringify({ detected_ports: [{ port: { address: "/dev/ttyUSB0", protocol: "serial" } }] });
function bench(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dalgrak-contract-bench-"));
  const tools = []; const statuses = []; const approvals = [];
  const run = async (cmd, args) => {
    if (opts.slow?.(cmd, args)) await sleep(60);
    if (args[0] === "version") return { code: 0, stdout: `Version: ${ARDUINO_CLI_VERSION}`, stderr: "" };
    if (args[0] === "core") return { code: 0, stdout: JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: "3.3.13" }] }), stderr: "" };
    if (args[0] === "board") return { code: 0, stdout: PORTS, stderr: "" };
    return { code: 0, stdout: "ok", stderr: "" };
  };
  const cdeps = { platform: "linux", arch: "x64", arduinoDir: "/app/arduino", cliConfig: "/app/arduino/arduino-cli.yaml", consent: async () => true, say: async () => {}, exists: (p) => p === CLI, mkdir: async () => {}, writeText: async () => {}, run, ...(opts.heartbeatMs ? { heartbeatMs: opts.heartbeatMs } : {}) };
  const full = join(dir, "firmware", "esp32"); mkdirSync(full, { recursive: true }); writeFileSync(join(full, "esp32.ino"), "#define FW_VERSION \"1.2.0\"\nvoid setup(){}\nvoid loop(){}");
  mkdirSync(join(dir, "linux", "pi"), { recursive: true }); writeFileSync(join(dir, "linux", "pi", "install.sh"), "echo hi\n");
  const b = createBench({ dir, job: { projectId: "p-contract", projectName: "저울" }, boards: [{ name: "ESP32", kind: "mcu", folder: "firmware/esp32", fqbn: "esp32:esp32:esp32", core: "esp32:esp32" }], design: null, activity: newActivity(), onStatus: (s) => statuses.push(s), onApproval: (e) => approvals.push(e),
    callTool: async (name, args) => { tools.push([name, args]); return { ok: true, text: "남겼어요" }; }, cdeps, run, which: async () => false, platform: "linux",
    ...(opts.realGate ? {} : { gate: async (q) => { await q.onApproval?.({ state: "waiting", kind: q.kind, label: q.label }); await q.onApproval?.({ state: "allowed", kind: q.kind, label: q.label }); return { ok: true, how: "once", message: "" }; } }), ...(opts.flashMethod === undefined ? {} : { flashMethod: opts.flashMethod }) });
  return { bench: b, tools, statuses, approvals };
}

test("올린 기록: 도구의 입력 모양에 method가 있을 때만 method: helper를 싣는다", async () => {
  assert.equal(flashTakesMethod([{ name: "record_firmware_flash", inputSchema: { type: "object", properties: { projectId: {}, method: { type: "string", enum: ["ide", "helper"] } } } }]), true);
  assert.equal(flashTakesMethod([{ name: "record_firmware_flash", inputSchema: { type: "object", properties: { projectId: {}, note: {} } } }]), false, "옛 서버");
  assert.equal(flashTakesMethod([{ name: "record_firmware_flash", inputSchema: { properties: { method: { enum: ["ide"] } } } }]), false, "helper를 받지 않는 서버");
  assert.equal(flashTakesMethod([{ name: "get_project", inputSchema: { properties: { method: {} } } }]), false);
  assert.equal(flashTakesMethod(undefined), false);

  const now = bench({ flashMethod: true });
  assert.equal((await now.bench.handle("bench_upload", { folder: "firmware/esp32" })).ok, true);
  const sent = now.tools.find(([name]) => name === "record_firmware_flash")[1];
  assert.deepEqual(Object.keys(sent).sort(), ["method", "note", "ok", "projectId", "version"]);
  assert.equal(sent.method, "helper"); assert.equal(sent.version, "1.2.0"); assert.equal(sent.ok, true);
  assert.match(sent.note, /^연결 앱이 이 컴퓨터에서 올렸어요/);
  // 옛 서버: method 없이, note의 첫머리로 알아보게 둔다
  const old = bench();
  await old.bench.handle("bench_upload", { folder: "firmware/esp32" });
  const before = old.tools.find(([name]) => name === "record_firmware_flash")[1];
  assert.equal("method" in before, false);
  assert.match(before.note, /^연결 앱이 이 컴퓨터에서 올렸어요/);
});

test("작업대: 사람 확인을 진짜 문(gate)으로 거칠 때 approval을 알린다", async () => {
  const w = bench({ realGate: true });
  // 시험에는 창이 없다 → 묻지 못하고 no_window를 알린다
  const result = await w.bench.handle("bench_upload", { folder: "firmware/esp32" });
  assert.equal(result.ok, false);
  assert.deepEqual(w.approvals.map((e) => [e.state, e.kind]), [["no_window", "upload"]]);
  assert.match(w.approvals[0].label, /firmware\/esp32/);
  const fake = bench();
  await fake.bench.handle("bench_library", { name: "HX711", version: "0.7.5" });
  assert.deepEqual(fake.approvals.map((e) => [e.state, e.kind]), [["waiting", "library"], ["allowed", "library"]]);
});

test("오래 걸리는 일: 올리기·라이브러리 받기·기기로 보내기 동안 몇 분마다 진행 글을 보낸다", async () => {
  const up = bench({ heartbeatMs: 10, slow: (cmd, args) => args[0] === "upload" });
  await up.bench.handle("bench_upload", { folder: "firmware/esp32" });
  assert.ok(up.statuses.some((s) => /^보드에 올리고 있어요 \(\d+분 지남\)\.$/.test(s)), up.statuses.join(" | "));
  const lib = bench({ heartbeatMs: 10, slow: (cmd, args) => args[0] === "lib" });
  await lib.bench.handle("bench_library", { name: "HX711" });
  assert.ok(lib.statuses.some((s) => s.startsWith("라이브러리를 받고 있어요 (")));
  const dev = bench({ heartbeatMs: 10, slow: (cmd) => cmd === "scp" || cmd === "ssh" });
  await dev.bench.handle("device_install", { folder: "linux/pi", host: "pi@raspberrypi.local" });
  assert.ok(dev.statuses.some((s) => s.startsWith("기기에 파일을 올리고 있어요 (")), dev.statuses.join(" | "));
  assert.ok(dev.statuses.some((s) => s.startsWith("기기에서 설치 스크립트를 실행하고 있어요 (")));
  const build = bench({ heartbeatMs: 10, slow: (cmd, args) => args[0] === "compile" });
  await build.bench.handle("bench_compile", { folder: "firmware/esp32" });
  assert.ok(build.statuses.some((s) => s.startsWith("컴파일하고 있어요 (")));
  // 금방 끝나는 일에는 보내지 않는다
  const quick = bench();
  await quick.bench.handle("bench_upload", { folder: "firmware/esp32" });
  assert.ok(!quick.statuses.some((s) => /분 지남/.test(s)));
});

test("긴 턴: 조용한 동안 진행 글을 보내고, 사람의 대답을 기다릴 때는 보내지 않는다", async () => {
  const beats = (sent) => sent.filter((e) => e.type === "status" && /^아직 하고 있어요 \(\d+분째\)/.test(e.text));
  // 긴 명령 하나(아무 글도 나오지 않음)
  const quiet = await relay({ features: [] }, async () => { await sleep(120); return "끝"; }, { quietMs: 20, checkMs: 10 });
  assert.ok(beats(quiet).length >= 2, JSON.stringify(quiet));
  assert.ok(beats(quiet).every((e) => e.text.length <= 200));
  assert.equal(quiet.at(-1).type, "done");
  // 글이 계속 나오면 보내지 않는다
  const chatty = await relay({ features: [] }, async ({ onDelta }) => { for (let i = 0; i < 12; i++) { onDelta("가"); await sleep(10); } return "끝"; }, { quietMs: 60, checkMs: 10 });
  assert.equal(beats(chatty).length, 0);
  // 연결 앱 창에서 대답을 기다리는 동안에는 보내지 않는다(화면의 기다림 표시를 지우지 않게). 대답 뒤에는 다시 보낸다
  const waiting = await relay({ features: ["approval"] }, async ({ onApproval }) => { await onApproval({ state: "waiting", kind: "upload", label: "올리기" }); await sleep(100); await onApproval({ state: "allowed", kind: "upload", label: "올리기" }); await sleep(80); return "끝"; }, { quietMs: 20, checkMs: 10 });
  const at = (pred) => waiting.findIndex(pred);
  const firstBeat = at((e) => e.type === "status");
  assert.ok(firstBeat > at((e) => e.type === "approval" && e.state === "allowed"), JSON.stringify(waiting));
  // 기본 간격은 웹의 15분보다 넉넉히 짧다
  const { QUIET_MS, QUIET_CHECK_MS } = await import("../src/relay.mjs");
  assert.ok(QUIET_MS + QUIET_CHECK_MS <= 5 * 60_000);
});

function codingWorld(features) {
  const root = mkdtempSync(join(tmpdir(), "dalgrak-contract-work-"));
  const job = { text: "펌웨어를 만들어 줘", history: [], projectId: `contract-${Math.random().toString(36).slice(2)}`, projectName: "약속 시험", channel: "sw", ...(features ? { features } : {}) };
  const tools = [];
  const run = async () => ({ code: 0, stdout: "", stderr: "" });
  const deps = {
    root, consent: async () => ({ on: true, why: "on" }),
    callData: async () => ({ ok: true, text: "", data: { id: job.projectId, name: "약속 시험", circuit: { board: "ESP32 DevKit V1", components: [{ ref: "U1", valueOrModel: "ESP32 DevKit V1" }], nets: [] } } }),
    callTool: async (name, args) => { tools.push([name, args]); return { ok: true, text: "저장했어요" }; },
    fetchFiles: async () => ({ files: [] }),
    cdeps: { platform: "linux", arch: "x64", arduinoDir: "/app/arduino", cliConfig: "/app/arduino/arduino-cli.yaml", consent: async () => true, say: async () => {}, exists: () => true, mkdir: async () => {}, writeText: async () => {}, run },
    bench: { run, which: async () => false, platform: "linux" }, canAsk: () => false, sandboxAvailable: () => true, features: {}, server: "https://dalgrak.test", getDalgrakToken: async () => "tok"
  };
  return { job, tools, dir: join(root, "약속 시험"), open: () => openCoding({ job, engine: "claude", deps }) };
}

test("한 일 목록: 서버가 activity를 받으면 답의 끝에 글로 붙이지 않는다", async () => {
  const work = async (w) => { const coding = await w.open(); writeFileSync(join(w.dir, "firmware", "esp32_devkit_v1", "esp32_devkit_v1.ino"), "void setup(){}"); coding.activity.commands.push({ command: "arduino-cli version", by: "ai" }); coding.activity.denied.push({ what: "rm -rf build", why: "사용자가 허락하지 않았어요" }); const done = await coding.finish("펌웨어를 만들었어요."); coding.close(); return done; };
  const now = await work(codingWorld(["activity", "approval", "coding"]));
  assert.equal(now.text, "펌웨어를 만들었어요.", "목록은 사건으로만 간다");
  assert.deepEqual(now.data.commands, [{ command: "arduino-cli version", by: "ai" }]);
  assert.deepEqual(now.data.files, ["firmware/esp32_devkit_v1/esp32_devkit_v1.ino"]);
  assert.deepEqual(now.data.denied, [{ what: "rm -rf build", why: "사용자가 허락하지 않았어요" }]);
  // 옛 서버: 지금까지처럼 답의 끝에 붙인다
  for (const features of [undefined, ["approval"]]) {
    const old = await work(codingWorld(features));
    assert.match(old.text, /^펌웨어를 만들었어요\.\n\n실행한 명령[\s\S]*arduino-cli version[\s\S]*하지 않은 것[\s\S]*만들거나 바꾼 파일[\s\S]*esp32_devkit_v1\.ino/);
    assert.equal(old.data.commands.length, 1);
  }
  // 고리 끝까지: activity 사건이 가고, done의 글에는 목록이 없다
  const w = codingWorld(["activity"]);
  const sent = await relay(w.job, (o) => answer({ ...o, claudeTurn: async ({ coding }) => { coding.activity.commands.push({ command: "ls", by: "ai" }); return "했어요."; }, open: () => w.open() }));
  assert.deepEqual(sent.filter((e) => e.type === "activity").map((e) => e.commands), [[{ command: "ls", by: "ai" }]]);
  assert.deepEqual(Object.keys(sent.find((e) => e.type === "activity")).sort(), ["commands", "denied", "files", "ops", "removed", "type"], "서버가 받는 모양 그대로(strict)");
  assert.equal(sent.find((e) => e.type === "done").text, "했어요.");
});

test("작업 파일 받기: 서버 응답의 files·boards·skipped를 그대로 받고, 404면 넘어간다", async () => {
  const calls = [];
  const call = (reply) => async (path, body) => { calls.push([path, body]); return reply; };
  const body = { files: [{ filename: "SPEC.md", content: "# 명세" }], boards: [{ name: "ESP32 DevKit V1", id: "esp32-devkit-v1", ref: "U1", kind: "mcu", fqbn: "esp32:esp32:esp32", core: "esp32:esp32", coreUrl: "https://x", coreVersion: "3.3.13", baud: 115200 }], skipped: [{ filename: "CLAUDE.md", why: "파일 하나의 상한(200,000바이트)을 넘어요" }] };
  assert.deepEqual(await fetchWorkspaceFiles("11111111-2222-4333-8444-555555555555", { call: call({ ok: true, status: 200, json: async () => body }) }), body);
  assert.deepEqual(calls[0], ["/api/helper/workspace", { projectId: "11111111-2222-4333-8444-555555555555" }], "요청은 projectId 하나뿐(그 밖의 항목은 400)");
  assert.equal(await fetchWorkspaceFiles("p", { call: call({ ok: false, status: 404, json: async () => ({}) }) }), null);
  assert.equal(await fetchWorkspaceFiles("p", { call: call({ ok: false, status: 429, json: async () => ({}) }) }), null);
  assert.deepEqual(await fetchWorkspaceFiles("p", { call: call({ ok: true, status: 200, json: async () => ({ files: [] }) }) }), { files: [], boards: null, skipped: [] });
});

test("인사: 기기 이름표는 서버가 받는다고 알려 준 뒤부터만 싣고, 컴퓨터 이름은 보내지 않는다", async () => {
  const { newDevice } = await import("../src/relay.mjs");
  const device = newDevice({ now: 1000, platform: "linux", arch: "arm64" });
  assert.deepEqual({ ...device, id: "x" }, { id: "x", startedAt: 1000, label: "Linux arm64" });
  assert.notEqual(device.id, newDevice().id);
  const base = { context, version: "1.0.0", account: null, device };
  assert.equal("device" in helloOf({ ...base, features: ["coding"] }), false);
  assert.deepEqual(helloOf({ ...base, features: ["device"] }).device, device);
});

test("다른 연결 앱이 일을 맡고 있으면 기다린다고 한 번만 알리고, 이어받으면 다시 알린다", async () => {
  const controller = new AbortController();
  const logs = [];
  const replies = [{ job: null, features: ["device"] }, { job: null, features: ["device"], standby: { lead: "Linux arm64" } }, { job: null, features: ["device"], standby: { lead: "Linux arm64" } }, { job: null, features: ["device"] }];
  const hellos = [];
  let n = 0;
  await serve({ version: "1.0.0", log: (line) => logs.push(line), signal: controller.signal, prepareImpl: async () => context, handleImpl: async () => {}, shape3dStatusImpl: async () => null,
    call: async (_path, hello) => { hellos.push(hello); const body = replies[n++]; if (n >= replies.length) controller.abort(); return { ok: true, status: 200, json: async () => body }; } });
  assert.equal("device" in hellos[0], false);
  assert.equal(hellos[1].device.id, hellos[2].device.id);
  assert.equal(logs.filter((l) => l.includes("그쪽이 일을 맡고 있어요")).length, 1);
  assert.match(logs.find((l) => l.includes("그쪽이 일을 맡고 있어요")), /Linux arm64/);
  assert.equal(logs.filter((l) => l === "이제 이 컴퓨터가 일을 맡아요.").length, 1);
});
