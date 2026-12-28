import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.DALGRAK_HOME = mkdtempSync(join(tmpdir(), "dalgrak-ear-"));
const { createEar } = await import("../src/ear.mjs");
const { runTurn, buildInstructions } = await import("../src/agent.mjs");
const { runClaudeTurn } = await import("../src/claude-code.mjs");
const { handle, serve } = await import("../src/relay.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(15)) if (await fn()) return; throw new Error("기다리던 일이 없었어요"); };

test("귀: 같은 말은 한 번만, 읽은 말은 되돌리지 않는다", () => {
  const ear = createEar(); const heard = []; ear.told((id) => heard.push(id));
  ear.push({ id: "a", text: "하나" }); ear.push({ id: "a", text: "하나" }); ear.push({ id: "b", text: "둘" });
  const got = ear.take(); assert.deepEqual(got.map((s) => s.id), ["a", "b"]); ear.heard("a"); ear.heard("a"); ear.back(got);
  assert.deepEqual(ear.take().map((s) => s.id), ["b"]); assert.deepEqual(heard, ["a"]);
});

// 진짜와 같은 규칙으로 답하는 가짜: 도구를 하는 동안 온 말을 그 자리에서 읽고, 입력이 닫혀야 끝난다
const FAKE = `
import { createInterface } from "node:readline";
const out = (o) => console.log(JSON.stringify(o)); const queue = []; let turns = 0, closed = false, busy = false;
const text = (t) => out({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } } });
const replay = (m) => out({ type: "user", isReplay: true, uuid: m.uuid, message: m.message });
const go = async () => { if (busy) return; busy = true; while (queue.length) { const m = queue.shift(); replay(m); turns++; if (turns === 1) { text("시작"); await new Promise((r) => setTimeout(r, 400)); while (process.argv[2] !== "late" && queue.length) { const s = queue.shift(); replay(s); text("|들음:" + s.message.content[0].text); } } else text("|이어서:" + m.message.content[0].text); out({ type: "result", subtype: "success", is_error: false, result: "끝", session_id: "s" }); } busy = false; if (closed) process.exit(0); };
createInterface({ input: process.stdin }).on("line", (l) => { queue.push(JSON.parse(l)); void go(); }).on("close", () => { closed = true; if (!busy) process.exit(0); });`;
const claudeWith = async (mode, sayAt) => {
  const dir = mkdtempSync(join(tmpdir(), "fake-ear-")); const bin = join(dir, "fake.mjs"); writeFileSync(bin, FAKE);
  const ear = createEar(); const heard = []; ear.told((id) => heard.push(id)); let args; let said = "";
  const coding = { dir, rules: "", note: "", mailbox: dir, benchBin: bin, activity: { commands: [], edits: new Set(), denied: [], dalgrakTools: [] }, claude: { settings: {}, canAsk: false, features: { replay: mode !== "old", streamInput: true } } };
  const run = runClaudeTurn({ job: { id: "j", projectId: `p-${mode}`, channel: "hw", text: "펌웨어 써 줘", history: [] }, model: "claude-code/default", instructions: "", server: "http://x", getDalgrakToken: async () => "t", onStatus: () => {}, onDelta: (t) => { said += t; }, coding, ear,
    spawnImpl: (_c, a, o) => { args = a; return spawn(process.execPath, [bin, mode], o); } });
  if (sayAt != null) { await sleep(sayAt); ear.push({ id: "11111111-1111-4111-8111-111111111111", text: "센서 먼저" }); }
  return { text: await run, heard, args, ear, said };
};
test("Claude Code: 일하는 도중에 한 말을 그 자리에서 읽는다", async () => {
  const r = await claudeWith("now", 200); assert.equal(r.text, "시작|들음:센서 먼저"); assert.equal(r.heard.length, 1); assert.ok(r.args.includes("--replay-user-messages"));
});
test("Claude Code: 턴이 끝나 갈 때 온 말도 이어서 읽고 끝낸다. 아무 말도 없으면 바로 끝난다", async () => {
  const r = await claudeWith("late", 200); assert.equal(r.text, "시작|이어서:센서 먼저"); assert.equal(r.heard.length, 1);
  const quiet = await claudeWith("now", null); assert.equal(quiet.text, "시작");
});

test("일반 방식: 도구를 부른 다음 차례에 함께 건네고, 마지막 답 뒤에 온 말도 읽는다", async () => {
  const ear = createEar(); const heard = []; ear.told((id) => heard.push(id)); const bodies = []; let n = 0;
  const reply = (output) => new Response(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { output } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  const words = (text) => [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }];
  const fetchImpl = async (_u, init) => { bodies.push(JSON.parse(init.body)); n++; if (n === 2) ear.push({ id: "b", text: "하나 더" }); return reply(n === 1 ? [{ type: "function_call", name: "t", call_id: "c", arguments: "{}" }] : words(`답${n}`)); };
  const text = await runTurn({ job: { text: "해 줘", history: [] }, model: "m", instructions: "", tools: [{ name: "t", inputSchema: {} }], getToken: async () => "t", callTool: async () => { ear.push({ id: "a", text: "잠깐" }); return { ok: true, text: "ok" }; }, onDelta: () => {}, onStatus: () => {}, fetchImpl, ear });
  assert.equal(text, "답2\n\n답3"); assert.deepEqual(heard, ["a", "b"]); assert.ok(JSON.stringify(bodies[1].input.at(-1)).includes("잠깐")); assert.ok(JSON.stringify(bodies[2].input.at(-1)).includes("하나 더"));
});

test("인사의 답에 실려 온 말을 그 일에 건네고, 읽었다고 알린다. 옛 서버에는 새 항목을 싣지 않는다", async () => {
  const stop = new AbortController(); const hellos = []; const sent = []; const got = []; let polls = 0; const job = { id: "job-1", projectId: "p", channel: "hw", text: "일", background: true, history: [], features: ["lanes", "say"] };
  const run = serve({ version: "0", log: () => {}, signal: stop.signal, updater: null, healthImpl: () => ({ state: "ok" }), shape3dStatusImpl: () => null, closeInterruptedImpl: async () => {}, prepareImpl: async () => ({ model: "m", models: [], tools: [] }),
    handleImpl: (j, c, log, o) => handle(j, c, log, { ...o, flushMs: 20, send: async (id, events) => { sent.push(...events); return true; }, answerImpl: async ({ ear }) => { await until(() => ear.size()); for (const s of ear.take()) { got.push(s.text); ear.heard(s.id); } return "끝"; } }),
    call: async (_p, hello) => { hellos.push(hello); polls++; await sleep(15); return Response.json({ job: polls === 2 ? job : null, features: ["lanes", "say"], ...(polls > 3 ? { says: [{ jobId: "job-1", id: "s1", text: "방향 바꿔" }, { jobId: "없는 일", id: "s2", text: "x" }] } : {}) }); } });
  await until(() => sent.some((e) => e.type === "done")); stop.abort(); await run;
  assert.deepEqual(got, ["방향 바꿔"]); assert.deepEqual(sent.filter((e) => e.type === "heard"), [{ type: "heard", id: "s1" }]);
  assert.equal(hellos[0].lanes, undefined); assert.equal(hellos[1].lanes.say, true);
});

test("지침: 하위 달그락은 사람이 도중에 말할 수 있다는 것을 안다", () => {
  const text = (job) => buildInstructions({ serverInstructions: "", guide: "", job: { projectId: "p", history: [], channel: "hw", text: "x", ...job } });
  assert.ok(text({ background: true, card: { id: "c", title: "t" } }).includes("[사용자가 직접 한 말]")); assert.ok(text({ direct: true }).includes("대장을 거치지 않고")); assert.ok(!text({}).includes("[사용자가 직접 한 말]"));
});
