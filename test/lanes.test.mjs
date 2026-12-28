import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// 여러 일을 함께 하기: 사람의 말은 뒤에서 하는 일을 기다리지 않고, 담당 달그락들은 같은 폴더에서 함께 일한다. 같은 보드는 한 번에 한 일만 만진다.
process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-lanes-home-"));
delete process.env.DALGRAK_CODING; delete process.env.DALGRAK_ENGINE;
const log = join(mkdtempSync(join(tmpdir(), "fake-claude-lanes-")), "log.json");
process.env.DALGRAK_CLAUDE_BIN = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url)); process.env.FAKE_CLAUDE_LOG = log;

const { answer, createLanes, handOver, helloOf, serve } = await import("../src/relay.mjs");
const { acquire, holder, tryAcquire, withLock } = await import("../src/locks.mjs");
const { buildInstructions } = await import("../src/agent.mjs");
const { runClaudeTurn, savedSession } = await import("../src/claude-code.mjs");
const { codexCodingArgs } = await import("../src/codex.mjs");
const { createBench } = await import("../src/bench.mjs");
const { ARDUINO_CLI_VERSION, ensureCore } = await import("../src/compile.mjs");
const { makeCodingConsent } = await import("../src/approvals.mjs");
const dalgrak = await import("../src/dalgrak.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, ms = 3000) => { const end = Date.now() + ms; while (!what()) { if (Date.now() > end) throw new Error("기다리던 일이 일어나지 않았어요"); await sleep(5); } };
const context = { models: [{ slug: "claude:sonnet", name: "Claude" }], model: "claude:sonnet", tools: [], serverInstructions: "SERVER", guide: "GUIDE", version: "0" };
const LANES = ["activity", "lanes"];
/** 차례대로 답하는 가짜 서버. 줄 것이 없으면 끌 때까지 기다리게 한다 */
function server(features, jobs) {
  const hellos = []; const control = new AbortController();
  const queue = [...jobs];
  const call = async (path, body) => {
    hellos.push(body);
    if (hellos.length > 1 && !queue.length) await new Promise((resolve) => { const t = setTimeout(resolve, 30); control.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true }); });
    const next = hellos.length === 1 ? null : queue.shift() ?? null; // 첫 인사에는 기능만 알려 준다
    return { ok: true, status: 200, json: async () => ({ job: next, features }) };
  };
  return { hellos, control, call, push: (job) => queue.push(job) };
}
const job = (id, channel, extra = {}) => ({ id, projectId: "p", projectName: "로봇", channel, text: id, history: [], features: LANES, ...extra });
const back = (id, channel, extra) => job(id, channel, { background: true, card: { id: `c-${id}`, title: `카드 ${id}` }, ...extra });
/** 일마다 끝낼 때를 밖에서 정하는 가짜 처리 */
function hands() {
  const started = []; const ended = []; const gates = new Map();
  const handleImpl = async (j) => { started.push(j.id); await new Promise((resolve, reject) => gates.set(j.id, { resolve, reject })); ended.push(j.id); };
  return { started, ended, handleImpl, end: async (id) => { await until(() => gates.has(id)); gates.get(id).resolve(); await sleep(5); }, fail: async (id) => { await until(() => gates.has(id)); gates.get(id).reject(new Error("고장")); await sleep(5); } };
}
const quiet = { version: "0", log: () => {}, prepareImpl: async () => context };

test("펌웨어를 쓰는 동안에도 사람의 말을 받아 답한다. 뒤의 일은 둘까지, 셋째는 자리가 나면 한다", async () => {
  const s = server(LANES, [back("fw", "hw"), back("app", "sw"), back("case", "me"), job("ask", "main")]); const h = hands();
  const running = serve({ ...quiet, call: s.call, handleImpl: h.handleImpl, signal: s.control.signal });
  await until(() => h.started.includes("ask"));
  assert.deepEqual(h.started, ["fw", "app", "ask"], "셋째 뒤의 일은 기다리고, 사람의 말은 기다리지 않는다");
  await h.end("ask");
  assert.deepEqual(h.ended, ["ask"], "사람의 말이 먼저 끝난다");
  await h.end("fw"); await until(() => h.started.includes("case"));
  await h.end("app"); await h.end("case");
  await until(() => s.hellos.at(-1).lanes.running.length === 0);
  s.control.abort(); await running;
  // 일하는 동안에도 계속 물었고, 맡고 있는 일을 알렸다
  assert.equal("lanes" in s.hellos[0], false, "첫 인사는 옛 모양");
  assert.equal(s.hellos[0].wait, false, "첫 인사는 기다리지 않고 기능만 알아본다"); assert.ok(s.hellos.slice(1).every((x) => !("wait" in x)));
  assert.ok(s.hellos.slice(1).every((x) => x.lanes.background === 2));
  assert.ok(s.hellos.some((x) => x.lanes?.running.length === 4));
});

test("같은 방은 한 번에 하나. 한 일이 고장 나도 다른 일은 그대로 간다", async () => {
  const s = server(LANES, [back("a1", "hw"), back("a2", "hw"), back("a1", "hw"), job("q", "main")]); const h = hands(); const said = [];
  const running = serve({ ...quiet, log: (l) => said.push(l), call: s.call, handleImpl: h.handleImpl, signal: s.control.signal });
  await until(() => h.started.includes("q"));
  assert.deepEqual(h.started, ["a1", "q"], "같은 방의 둘째 일도, 두 번 온 같은 일도 함께 돌지 않는다");
  await h.fail("a1"); await until(() => h.started.includes("a2"));
  assert.ok(said.some((l) => l.includes("고장")));
  await h.end("q"); await h.end("a2"); s.control.abort(); await running;
  assert.deepEqual(h.ended, ["q", "a2"]);
});

test("옛 서버: lanes를 싣지 않고 지금까지처럼 하나씩 한다", async () => {
  const s = server(["activity"], [job("one", "main"), job("two", "hw")]); const h = hands();
  const running = serve({ ...quiet, call: s.call, handleImpl: h.handleImpl, signal: s.control.signal });
  await until(() => h.started.length === 1); await sleep(30);
  assert.deepEqual(h.started, ["one"]); assert.equal(s.hellos.length, 2, "일하는 동안 묻지 않는다");
  await h.end("one"); await until(() => h.started.length === 2); await h.end("two");
  s.control.abort(); await running;
  assert.ok(s.hellos.every((x) => !("lanes" in x)));
  assert.equal("lanes" in helloOf({ context, version: "0", features: ["activity"], account: null }), false);
});

test("끄면 하던 일들에게 멈추라고 알리고, 정해진 시간까지만 기다린다", async () => {
  const s = server(LANES, [back("fw", "hw"), job("q", "main")]); const stopped = []; let n = 0;
  const running = serve({ ...quiet, call: s.call, signal: s.control.signal, stopMs: 60, handleImpl: (j, _c, _l, { signal }) => new Promise((resolve) => { n++; signal.addEventListener("abort", () => { stopped.push(j.id); if (j.id === "q") resolve(); }); }) });
  await until(() => n === 2); const from = Date.now(); s.control.abort(); await running;
  assert.deepEqual(stopped.sort(), ["fw", "q"]); assert.ok(Date.now() - from < 1000);
});

test("그림으로 외형 만들기는 대화도 뒤의 일도 막지 않는다", async () => {
  const lanes = createLanes({}); const started = []; let end;
  lanes.add({ id: "s", kind: "shape3d" }, () => { started.push("s"); return new Promise((resolve) => { end = resolve; }); });
  for (const j of [back("a", "hw"), back("b", "sw"), job("q", "main")]) lanes.add(j, async () => { started.push(j.id); });
  assert.deepEqual(started, ["s", "a", "b", "q"]); end(); await lanes.settle();
  assert.equal(lanes.size(), 0);
});

test("자물쇠: 차례대로 잡고, 멈추라면 줄에서 빠지고, 잘못돼도 풀린다", async () => {
  const release = tryAcquire("x", "첫째"); assert.equal(tryAcquire("x"), null); assert.equal(holder("x"), "첫째");
  const order = []; const stop = new AbortController();
  const two = acquire("x", { who: "둘째", onWait: (w) => order.push(`기다림:${w}`) }).then((r) => { order.push("둘째"); return r; });
  const gone = acquire("x", { signal: stop.signal }); const three = acquire("x").then((r) => { order.push("셋째"); return r; });
  stop.abort(); await assert.rejects(gone, { code: "stopped" });
  release(); release(); const r2 = await two; assert.equal(holder("x"), "둘째"); r2(); (await three)();
  assert.deepEqual(order, ["기다림:첫째", "둘째", "셋째"]);
  await assert.rejects(withLock("x", async () => { throw new Error("x"); })); assert.ok(tryAcquire("x"));
});

/** 폴더를 여는 가짜. 열린 동안 몇 개가 함께 열려 있었는지 센다 */
function folders() {
  const s = { opened: 0, now: 0, most: 0 };
  s.open = async () => { s.opened++; s.now++; s.most = Math.max(s.most, s.now); return { dir: "/w", finish: async (text) => ({ text, data: {} }), close: () => { s.now--; } }; };
  return s;
}

test("HW가 펌웨어를 쓰는 동안 SW는 같은 폴더에서 앱을 만든다. 대장은 기다리지 않고 누가 쓰는지 알고 답한다", async () => {
  const f = folders(); let endFw; const got = []; const statuses = [];
  const run = (j, claudeTurn) => answer({ job: j, context, version: "0", onDelta() {}, onStatus: (t) => statuses.push(t), open: f.open, claudeTurn });
  const fw = run(back("fw", "hw"), () => new Promise((resolve) => { endFw = () => resolve("펌웨어 끝"); }));
  await until(() => endFw);
  assert.equal(await run(back("app", "sw"), async (o) => { assert.ok(o.coding, "SW도 폴더를 쓴다"); return "앱 끝"; }), "앱 끝", "HW가 끝나기 전에 끝난다");
  assert.deepEqual([f.opened, f.most, f.now], [2, 2, 1]); assert.deepEqual(statuses, []);
  // 서버가 '지금 상황'을 주지 않은 말(설계 전 등)도 막히지 않는다
  const text = await run(job("q", "main"), async (o) => { got.push(o); return "바로 답"; });
  assert.equal(text, "바로 답"); assert.equal(got[0].coding, null);
  assert.match(got[0].instructions, /HW 달그락이 쓰고 있어요 \(「카드 fw」\)/); assert.match(got[0].instructions, /update_work_card/);
  assert.deepEqual([holder("folder:p:sw"), holder("folder:p:main")], [null, null], "대장이 잡다 만 자리는 남지 않는다");
  // 대장에게 맡긴 일은 모든 자리가 빌 때까지 기다린다
  let chiefDone = false; const chief = run(back("chief", "main"), async () => "정리 끝"); void chief.then(() => { chiefDone = true; });
  await until(() => statuses.some((t) => t.includes("끝나기를 기다려요"))); assert.equal(chiefDone, false);
  endFw(); assert.equal(await fw, "펌웨어 끝"); assert.equal(await chief, "정리 끝"); assert.equal(f.now, 0);
  // 여는 데 실패하거나 턴이 실패해도 폴더는 다시 열린다
  await assert.rejects(run(back("bad", "hw"), async () => { throw new Error("고장"); }));
  for (const seat of ["hw", "sw", "me", "id", "main"]) assert.equal(holder(`folder:p:${seat}`), null);
});

const claudeReal = (o) => runClaudeTurn({ ...o, server: "https://dalgrak.test", getDalgrakToken: async () => "tok" });
const seen = (file = log) => JSON.parse(readFileSync(file, "utf8"));
const NOW = "사람이 지금 하는 단계: 3/12 「모터 선 잇기」\n이 단계의 선:\n- 보드 D25 ↔ 모터 IN1 (노랑, 신호)";

test("물음에는 먼저 답한다: 설계를 내려놓지도, 폴더를 열지도, get_project를 시키지도 않는다", async () => {
  const f = folders(); const hold = tryAcquire("folder:p:hw", { name: "HW 달그락", card: "펌웨어" });
  const text = await answer({ job: job("선은 몇 cm로 잘라요?", "main", { now: NOW, delegate: true }), context, version: "0", onDelta() {}, onStatus() {}, open: f.open, claudeTurn: claudeReal });
  hold();
  assert.equal(text, "설계도를 \n\n저장했어요."); assert.equal(f.opened, 0);
  const s = seen();
  assert.match(s.stdin, /지금 상황[\s\S]*모터 선 잇기[\s\S]*# 사용자의 이번 말\n선은 몇 cm로 잘라요\?/);
  assert.ok(!s.system.includes("모터 선 잇기"), "바뀌는 글은 지침에 넣지 않는다");
  assert.ok(!s.system.includes("첫 도구 호출 전에 get_project")); assert.match(s.system, /이번 말에 먼저 답한다/); assert.match(s.system, /이 턴에서 하지 않고 hw·sw 달그락에게 맡긴다/); assert.match(s.system, /맡길 수 없다고 하면 그때는 직접 한다/);
  assert.match(s.system, /open_workspace/);
  assert.equal(s.mcp.mcpServers.bench.env.DALGRAK_BENCH_MODE, "open");
  assert.equal(s.mcp.mcpServers.dalgrak.headers["x-dalgrak-job"], "선은 몇 cm로 잘라요?");
  assert.ok(!s.args.includes("--resume"), "하다 만 코드 작업의 세션을 끌고 오지 않는다");
});

test("대장이 작업 폴더를 부르면 담당에게 넘기고 바로 돌아온다. 넘길 수 없으면 그때 직접 연다", async () => {
  process.env.FAKE_CLAUDE_OPEN = "컴파일이 안 되는 까닭 찾기"; const asked = [];
  const run = async (reply, more = { delegate: true }) => {
    const f = folders(), said = []; asked.length = 0;
    const open = async (...a) => ({ ...(await f.open(...a)), dir: mkdtempSync(join(tmpdir(), "lanes-hand-")), mailbox: mkdtempSync(join(tmpdir(), "lanes-mail-")), rules: "", note: "", activity: { commands: [], ops: [], denied: [], edits: new Set(), dalgrakTools: [] }, claude: { settings: {}, canAsk: false, features: {} } });
    const text = await answer({ job: job("컴파일이 왜 안 돼요?", "main", { now: NOW, projectId: `hand-${Math.random()}`, ...more }), context, version: "0", onDelta() {}, onStatus: (t) => said.push(t), open, claudeTurn: claudeReal,
      hand: (j, args) => handOver(j, args, async (path, body) => { asked.push({ path, body }); return reply(); }) });
    return { text, opened: f.opened, said, log: seen() };
  };
  try {
    const ok = await run(() => Response.json({ handed: true, text: "넘겼어요. HW 달그락이 시작했어요." }));
    assert.equal(ok.opened, 0, "대장의 턴에서는 폴더를 열지 않는다"); assert.ok(ok.said.includes("담당 달그락에게 맡겼어요"));
    assert.equal(asked[0].path, "/api/helper/handoff"); assert.match(asked[0].body.reason, /컴파일이 안 되는 까닭/); assert.equal(asked[0].body.jobId, "컴파일이 왜 안 돼요?");
    assert.match(ok.log.calls[0].result.content[0].text, /HW 달그락이 시작했어요/);
    // 자리가 없음·옛 서버(404)·연결 끊김·맡길 수 없는 프로젝트: 할 수 있는 일은 그대로다
    for (const reply of [() => Response.json({ handed: false }), () => new Response("", { status: 404 }), () => { throw new Error("끊김"); }]) assert.equal((await run(reply)).opened, 1);
    assert.equal((await run(() => { throw new Error("부르면 안 됨"); }, {})).opened, 1); assert.equal(asked.length, 0);
  } finally { delete process.env.FAKE_CLAUDE_OPEN; }
});

test("파일이 필요하면 답한 뒤 폴더를 열어 이어서 한다. 도구는 줄지 않는다", async () => {
  const { mkdirSync } = await import("node:fs"); const dir = mkdtempSync(join(tmpdir(), "lanes-work-")); mkdirSync(dir, { recursive: true });
  const first = join(dir, "..", `first-${process.pid}.json`); let opened = 0; const deltas = [];
  process.env.FAKE_CLAUDE_OPEN = "버전 확인"; process.env.FAKE_CLAUDE_FIRST_LOG = first;
  const mailbox = mkdtempSync(join(tmpdir(), "lanes-mail-"));
  const open = async () => { opened++; return { dir, mailbox, rules: "RULES", note: "", activity: { commands: [], ops: [], denied: [], edits: new Set(), dalgrakTools: [] }, claude: { settings: {}, canAsk: false, features: {} }, finish: async (text) => ({ text, data: {} }), close() {} }; };
  const j = job("fix", "main", { now: NOW, text: "버전 숫자만 올려 줘", projectId: "open-p" });
  let text;
  try { text = await answer({ job: j, context, version: "0", onDelta: (t) => deltas.push(t), onStatus() {}, open, claudeTurn: claudeReal }); }
  finally { delete process.env.FAKE_CLAUDE_OPEN; delete process.env.FAKE_CLAUDE_FIRST_LOG; }
  assert.equal(opened, 1); assert.deepEqual(seen(first).tools, ["open_workspace"]); assert.match(seen(first).calls[0].result.content[0].text, /폴더를 열었어요/);
  const s = seen(); assert.ok(s.settings, "이어지는 부분은 코드 작업 턴이다"); assert.match(s.args[s.args.indexOf("--tools") + 1], /Write.*Bash/);
  assert.match(s.stdin, /이미 한 답을 되풀이하지 말고[\s\S]*/); assert.match(s.stdin, /버전 확인/);
  // 두 번째 부분은 같은 말에 다시 답하지 않는다: 앞의 답을 함께 받고, "먼저 답한다"는 지침은 받지 않는다
  assert.match(s.stdin, /이미 답했어요[\s\S]*네가 방금 한 답[\s\S]*설계도를/);
  assert.equal(text, "설계도를 \n\n저장했어요.\n\n설계도를 \n\n저장했어요."); assert.equal(deltas.join(""), text);
  assert.ok(existsSync(join(dir, "made-by-claude.txt"))); assert.ok(savedSession(j).id);
  assert.equal(holder("folder:open-p:main"), null);
});

test("답하는 중에 폴더를 열려 해도 다른 달그락이 쓰고 있으면, 기다리지 않고 맡길 길을 알린다", async () => {
  const hold = tryAcquire("folder:p:hw", { name: "HW 달그락", card: "펌웨어 쓰기" }); const f = folders();
  process.env.FAKE_CLAUDE_OPEN = "코드 고치기";
  try { await answer({ job: job("x", "main", { now: NOW }), context, version: "0", onDelta() {}, onStatus() {}, open: f.open, claudeTurn: claudeReal }); } finally { delete process.env.FAKE_CLAUDE_OPEN; hold(); }
  const result = seen().calls[0].result; assert.equal(result.isError, true); assert.match(result.content[0].text, /HW 달그락이 쓰고 있어요 \(「펌웨어 쓰기」\)[\s\S]*맡긴 뒤/); assert.equal(f.opened, 0);
});

test("Codex를 고른 사람도 물음에는 일반 방식으로 바로 답하고, 파일이 필요할 때 Codex로 이어서 한다", async () => {
  const f = folders(); const calls = []; const opts = { context: { ...context, models: [{ slug: "gpt-test", name: "GPT" }], model: "gpt-test" }, version: "0", which: "codex", onDelta() {}, onStatus() {}, open: f.open };
  const plain = await answer({ ...opts, job: job("q", "main", { now: NOW }), codexTurn: async () => { calls.push("codex"); return "x"; }, responsesTurn: async (o) => { calls.push("first"); assert.ok(o.tools.some((t) => t.name === "open_workspace")); assert.match(o.job.text, /모터 선 잇기/); return "바로 답"; } });
  assert.equal(plain, "바로 답"); assert.deepEqual([calls, f.opened], [["first"], 0]);
  const both = await answer({ ...opts, job: job("q2", "main", { now: NOW }), codexTurn: async (o) => { assert.ok(o.coding); return "고쳤어요"; }, responsesTurn: async (o) => { assert.equal((await o.callTool("open_workspace", { reason: "고치기" })).ok, true); return "먼저 답"; } });
  assert.equal(both, "먼저 답\n\n고쳤어요"); assert.equal(f.now, 0);
  // 일반 방식이 안 되는 사람(로그인 없음)은 지금까지의 길로 한다
  assert.equal(await answer({ ...opts, job: job("q3", "main", { now: NOW }), codexTurn: async () => "코덱스 답", responsesTurn: async () => { throw new Error("로그인 없음"); } }), "코덱스 답");
});

test("지침: 옛 서버의 일은 그대로, 뒤에서 하는 일은 맡은 카드만", () => {
  const old = buildInstructions({ serverInstructions: "S", guide: "G", job: { projectId: "p", channel: "main" } });
  assert.match(old, /첫 도구 호출 전에 get_project/); assert.ok(!old.includes("먼저 답한다"));
  const next = buildInstructions({ serverInstructions: "S", guide: "G", job: { projectId: "p", channel: "main", followUp: true, delegate: true } });
  assert.match(next, /처음부터 다시 답하지 않는다/); assert.ok(!next.includes("이번 말에 먼저 답한다")); assert.ok(!next.includes("첫 도구 호출 전에 get_project"));
  const bg = buildInstructions({ serverInstructions: "S", guide: "G", job: back("fw", "hw") });
  assert.match(bg, /「카드 fw」\(cardId: c-fw\) 하나만 끝까지/); assert.match(bg, /사용자 차례로 돌리며/);
});

test("도구 호출에 일 번호를 싣는 것은 서버가 여러 일을 받을 때만", () => {
  assert.deepEqual(dalgrak.jobHeaders({ id: "j", features: ["activity"] }), {}); assert.deepEqual(dalgrak.jobHeaders({ id: "j", features: LANES }), { "x-dalgrak-job": "j" });
  const base = { server: "https://d.test", mailbox: "/m" };
  assert.ok(!codexCodingArgs(base).join(" ").includes("http_headers"));
  assert.ok(codexCodingArgs({ ...base, headers: { "x-dalgrak-job": "j" } }).includes('mcp_servers.dalgrak.http_headers={ "x-dalgrak-job" = "j" }'));
});

test("같은 보드에 두 일이 함께 올리지 않는다", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  let now = 0; let most = 0; let uploads = 0;
  const cli = `/app/arduino/arduino-cli-${ARDUINO_CLI_VERSION}/arduino-cli`;
  const run = async (_cmd, args) => {
    if (args[0] === "version") return { code: 0, stdout: `Version: ${ARDUINO_CLI_VERSION}`, stderr: "" };
    if (args[0] === "core") return { code: 0, stdout: JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: "3.3.13" }] }), stderr: "" };
    if (args[0] === "upload") { uploads++; now++; most = Math.max(most, now); await sleep(30); now--; }
    return { code: 0, stdout: "", stderr: "" };
  };
  const make = () => {
    const dir = mkdtempSync(join(tmpdir(), "lanes-port-")); mkdirSync(join(dir, "firmware", "a"), { recursive: true }); writeFileSync(join(dir, "firmware", "a", "a.ino"), "void setup(){}");
    return createBench({ dir, job: { projectId: null }, activity: { commands: [], ops: [], denied: [] }, callTool: async () => ({ ok: true, text: "" }), run, gate: async () => ({ ok: true }), which: async () => false, platform: "linux", cdeps: { platform: "linux", arch: "x64", arduinoDir: "/app/arduino", cliConfig: "/c", consent: async () => true, say: async () => {}, exists: (p) => p === cli, mkdir: async () => {}, writeText: async () => {}, run } });
  };
  const args = { folder: "firmware/a", port: "/dev/ttyUSB0", fqbn: "esp32:esp32:esp32" };
  const results = await Promise.all([make().handle("bench_upload", args), make().handle("bench_upload", args)]);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results)); assert.deepEqual([uploads, most], [2, 1]);
});

test("보드 지원 파일은 함께 청해도 한 번만 받고, 코딩 권한도 한 번만 묻는다", async () => {
  let installed = null; let installs = 0;
  const run = async (_c, args) => { if (args[1] === "list") return { code: 0, stdout: JSON.stringify(installed ? { platforms: [{ id: "arduino:avr", installed_version: installed }] } : { platforms: [] }), stderr: "" }; if (args[1] === "install") { installs++; await sleep(20); installed = "1.8.6"; } return { code: 0, stdout: "", stderr: "" }; };
  const deps = { run, arduinoDir: "/one", cliConfig: "/c", consent: async () => true, say: async () => {} };
  assert.deepEqual(await Promise.all([ensureCore("cli", { core: "arduino:avr" }, deps), ensureCore("cli", { core: "arduino:avr" }, deps)]), [true, false]); assert.equal(installs, 1);
  let asked = 0; const later = { until: 0, pending: null };
  const consent = () => makeCodingConsent({ get: () => undefined, set: () => {}, ask: async () => { asked++; await sleep(20); return true; }, canAsk: () => true, web: () => false, root: "/r", later });
  assert.deepEqual(await Promise.all([consent()(), consent()()]), [{ on: true, why: "on" }, { on: true, why: "on" }]); assert.equal(asked, 1);
});
