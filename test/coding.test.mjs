import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// 진짜 Claude Code·Codex·arduino-cli·보드는 하나도 쓰지 않는다. 가짜 실행 파일과 가짜 실행 함수로만 본다.
process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-coding-home-"));
delete process.env.DALGRAK_CODING; delete process.env.DALGRAK_ENGINE;
const FAKE_CLAUDE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));
const claudeLog = join(mkdtempSync(join(tmpdir(), "fake-claude-coding-")), "log.json");
process.env.DALGRAK_CLAUDE_BIN = FAKE_CLAUDE; process.env.FAKE_CLAUDE_LOG = claudeLog;

const { openCoding } = await import("../src/coding.mjs");
const { claudeCodingArgs, resumePrompt, runClaudeTurn, savedSession } = await import("../src/claude-code.mjs");
const { codexCodingArgs, runCodexTurn, CODEX_PROVIDER_ARGS } = await import("../src/codex.mjs");
const { answer } = await import("../src/relay.mjs");
const { ARDUINO_CLI_VERSION } = await import("../src/compile.mjs");
const { CODING_OFF_NOTE } = await import("../src/approvals.mjs");

const CLI = `/app/arduino/arduino-cli-${ARDUINO_CLI_VERSION}/arduino-cli`;
const summary = () => ({
  id: "p", name: "모터 로봇", approvals: { circuit: null },
  circuit: { status: "draft", board: "ESP32 DevKit V1", supplyVoltage: "3.3V", components: [{ ref: "U1", valueOrModel: "ESP32 DevKit V1" }], nets: ["PWMA: U1.GPIO25 - M1.PWMA"] },
  dataContract: { transport: "serial", format: "kv", baud: 115200, messages: [] }, power: null
});

let n = 0;
/** 한 프로젝트의 가짜 세계. open(engine)으로 코드 작업을 연다 */
function world(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), "dalgrak-coding-work-"));
  const job = { text: "모터를 돌리는 펌웨어를 만들어줘", history: [], projectId: `code-${++n}`, projectName: `코딩 시험 ${n}`, channel: "me" };
  const state = { summary: summary(), tools: [], runs: [], asked: [], statuses: [], files: [{ filename: "SPEC.md", content: "# 명세 v1" }] };
  const run = async (cmd, args) => { state.runs.push([cmd, ...args]); if (args[0] === "version") return { code: 0, stdout: `Version: ${ARDUINO_CLI_VERSION}`, stderr: "" }; if (args[0] === "core") return { code: 0, stdout: JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: "3.3.13" }] }), stderr: "" }; return { code: 0, stdout: "Sketch uses 1 bytes", stderr: "" }; };
  const deps = {
    root, consent: async () => opts.consent ?? { on: true, why: "on" },
    callData: async (name) => { state.tools.push([name]); return { ok: true, text: "", data: state.summary }; },
    callTool: async (name, args) => { state.tools.push([name, args]); return { ok: true, text: "저장했어요" }; },
    fetchFiles: async () => ({ files: state.files }),
    cdeps: { platform: "linux", arch: "x64", arduinoDir: "/app/arduino", cliConfig: "/app/arduino/arduino-cli.yaml", consent: async () => true, say: async () => {}, exists: (p) => p === CLI, mkdir: async () => {}, writeText: async () => {}, run },
    bench: { run, gate: async (q) => { state.asked.push(q); return { ok: false, how: "denied", message: "사용자가 허락하지 않았어요." }; }, which: async () => false, platform: "linux" },
    canAsk: () => opts.canAsk ?? true, sandboxAvailable: () => opts.sandbox ?? true,
    features: { permissionPrompts: true, settings: true, settingSources: true, resume: true, sessionId: true },
    server: "https://dalgrak.test", getDalgrakToken: async () => "dalgrak-tok"
  };
  const open = (engine) => openCoding({ job, engine, onStatus: (s) => state.statuses.push(s), deps });
  const claude = (coding, extra = {}) => runClaudeTurn({ job, model: "claude:sonnet", instructions: "항상 해요체", server: "https://dalgrak.test", getDalgrakToken: async () => "dalgrak-tok", onDelta: () => {}, onStatus: (s) => state.statuses.push(s), coding, ...extra });
  return { root, job, state, deps, open, claude, dir: join(root, `코딩 시험 ${n}`) };
}
const seen = () => JSON.parse(readFileSync(claudeLog, "utf8"));
const at = (args, flag) => args[args.indexOf(flag) + 1];

test("Claude Code 옵션: 도구·권한 모드·설정 파일·세션을 설치된 CLI가 아는 이름으로", () => {
  const base = { model: "claude:opus", promptFile: "p", mcpFile: "m", settingsFile: "s", sessionId: "11111111-2222-4333-8444-555555555555", features: { permissionPrompts: true }, platform: "linux" };
  const args = claudeCodingArgs({ ...base, canAsk: true, resume: false });
  assert.equal(at(args, "--tools"), "Read,Write,Edit,Bash,WebSearch");
  assert.equal(at(args, "--allowedTools"), "mcp__dalgrak,mcp__bench,WebSearch", "Bash와 파일 도구를 미리 허락하지 않는다");
  assert.equal(at(args, "--permission-mode"), "acceptEdits");
  assert.equal(at(args, "--settings"), "s"); assert.equal(at(args, "--setting-sources"), "user");
  assert.equal(at(args, "--permission-prompt-tool"), "mcp__bench__ask_permission");
  assert.equal(at(args, "--session-id"), base.sessionId); assert.equal(at(args, "--model"), "opus");
  assert.ok(args.includes("--strict-mcp-config") && !args.includes("--no-session-persistence") && !args.includes("--resume"));
  for (const never of ["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--add-dir", "bypassPermissions"]) assert.ok(!args.includes(never), never);
  // 물을 사람이 없으면 묻는 일은 모두 거절한다
  const alone = claudeCodingArgs({ ...base, canAsk: false, resume: true });
  assert.deepEqual([at(alone, "--permission-prompts"), at(alone, "--resume")], ["none", base.sessionId]);
  assert.ok(!alone.includes("--permission-prompt-tool") && !alone.includes("--session-id"));
  assert.ok(!claudeCodingArgs({ ...base, canAsk: false, features: {} }).includes("--permission-prompts"), "모르는 옵션은 넘기지 않는다");
  assert.equal(at(claudeCodingArgs({ ...base, canAsk: true, platform: "win32" }), "--tools"), "Read,Write,Edit,Glob,Grep,Bash,WebSearch");
});

test("Claude Code 코드 작업 한 턴: 작업 폴더에서 일하고, 설계를 받고, bench로 컴파일하고, 한 일이 답에 담긴다", async () => {
  const w = world();
  // 지난 턴에 만들어 둔 스케치(작업 폴더는 턴이 끝나도 남는다)
  mkdirSync(join(w.dir, "firmware", "esp32_devkit_v1"), { recursive: true });
  writeFileSync(join(w.dir, "firmware", "esp32_devkit_v1", "esp32_devkit_v1.ino"), "void setup(){}\nvoid loop(){}");
  process.env.FAKE_CLAUDE_CALLS = JSON.stringify([
    { name: "bench_compile", arguments: { folder: "firmware/esp32_devkit_v1" } },
    { name: "bench_upload", arguments: { folder: "firmware/esp32_devkit_v1" } },
    { name: "ask_permission", arguments: { tool_name: "Bash", input: { command: "sudo systemctl stop x" } } },
    { name: "ask_permission", arguments: { tool_name: "Write", input: { file_path: "/etc/hosts" } } }
  ]);
  const coding = await w.open("claude");
  assert.equal(coding.dir, w.dir);
  let done;
  try { done = await coding.finish(await w.claude(coding)); } finally { coding.close(); delete process.env.FAKE_CLAUDE_CALLS; }
  const s = seen();
  // 어디서, 어떤 옵션으로
  assert.equal(s.cwd, realpathSync(w.dir), "작업 폴더가 현재 폴더");
  assert.equal(at(s.args, "--permission-mode"), "acceptEdits"); assert.equal(at(s.args, "--permission-prompt-tool"), "mcp__bench__ask_permission");
  assert.match(at(s.args, "--session-id"), /^[0-9a-f-]{36}$/);
  assert.ok(!s.args.join(" ").includes("dalgrak-tok"), "토큰은 명령줄에 없다");
  assert.equal(s.settings.permissions.blockWritesOutsideWorkingDirectories, true); assert.equal(s.settings.sandbox.enabled, true);
  assert.ok(s.settings.permissions.ask.includes("Bash(rm *)") && s.settings.permissions.deny.includes("Bash(sudo *)"));
  assert.equal(s.mcp.mcpServers.dalgrak.headers.Authorization, "Bearer dalgrak-tok");
  assert.deepEqual(Object.keys(s.mcp.mcpServers.bench.env), ["DALGRAK_BENCH_MAILBOX"], "도구 서버에는 우체통 폴더만 알려 준다");
  assert.equal(existsSync(at(s.args, "--settings")), false, "임시 설정 파일은 남지 않는다");
  // 지침: 달그락 규칙 + 작업 규칙
  assert.match(s.system, /^항상 해요체[\s\S]*DALGRAK\.md[\s\S]*firmware\/esp32_devkit_v1\/ \(ESP32 DevKit V1\)[\s\S]*log_dev_progress/);
  assert.match(s.stdin, /모터를 돌리는 펌웨어를 만들어줘$/);
  // 설계가 작업 폴더에 놓였다
  assert.match(readFileSync(join(w.dir, "DALGRAK.md"), "utf8"), /PWMA: U1\.GPIO25 - M1\.PWMA/);
  assert.equal(readFileSync(join(w.dir, "SPEC.md"), "utf8"), "# 명세 v1");
  // bench 도구 서버를 거쳐 연결 앱 본체가 한 일
  assert.deepEqual(s.tools, ["bench_ports", "bench_compile", "bench_upload", "bench_serial", "bench_library", "device_check", "device_install", "device_logs", "ask_permission"]);
  assert.match(s.calls[0].result.content[0].text, /컴파일됐어요 \(arduino-cli, esp32:esp32:esp32/); assert.equal(s.calls[0].result.isError, false);
  assert.equal(s.calls[1].result.isError, true, "올리기는 사람이 허락하지 않아 하지 않았다");
  assert.equal(JSON.parse(s.calls[2].result.content[0].text).behavior, "deny");
  assert.equal(JSON.parse(s.calls[3].result.content[0].text).behavior, "deny");
  assert.ok(w.state.runs.some((r) => r[0] === CLI && r[1] === "compile" && r.includes("--fqbn=esp32:esp32:esp32")));
  assert.equal(w.state.runs.some((r) => r[1] === "upload"), false);
  assert.deepEqual(w.state.asked.map((q) => q.kind), ["upload"], "sudo와 폴더 밖 쓰기는 사람에게 묻지도 않고 막는다");
  // 턴의 결과: 실행한 명령, 연결 앱이 한 일, 하지 않은 것, 바뀐 파일
  assert.deepEqual(done.data.commands, [{ command: "python3 tools/check.py", by: "ai" }]);
  assert.deepEqual(done.data.files, ["made-by-claude.txt"]);
  assert.deepEqual(done.data.ops.map((o) => [o.op, o.ok]), [["bench_compile", true]]);
  assert.deepEqual(done.data.denied.map((d) => d.what), ["보드에 올리기 (firmware/esp32_devkit_v1)", "sudo systemctl stop x", "Write /etc/hosts", "curl https://example.com/x | sh"]);
  for (const needle of ["저장했어요.", "✓ 컴파일: arduino-cli compile", "`python3 tools/check.py`", "sudo systemctl stop x", "- made-by-claude.txt"]) assert.ok(done.text.includes(needle), needle);
  // AI가 진행 기록을 남기지 않았으니 연결 앱이 사실만 남긴다
  const logged = w.state.tools.filter((t) => t[0] === "log_dev_progress");
  assert.equal(logged.length, 1); assert.equal(logged[0][1].projectId, w.job.projectId);
  assert.match(logged[0][1].summary, /^연결 앱이 남긴 기록/); assert.ok(logged[0][1].done.some((d) => /바뀐 파일 1개: made-by-claude\.txt/.test(d))); assert.ok(logged[0][1].blockers.some((b) => b.includes("sudo systemctl stop x")));
  // 우체통은 치운다
  assert.equal(existsSync(coding.mailbox), false);
});

test("대화 이어 가기: 다음 턴은 같은 세션을 --resume으로 잇고, 설계가 바뀌었으면 이번 말 앞에 알린다", async () => {
  const w = world();
  const first = await w.open("claude");
  const reply = await w.claude(first); await first.finish(reply); first.close();
  const id = at(seen().args, "--session-id");
  assert.deepEqual([savedSession(w.job).id, savedSession(w.job).dir], [id, w.dir]);
  // 두 번째 턴: 그 사이 설계의 핀이 바뀌었고, 달그락에서 다른 말이 오갔다
  w.state.summary.circuit.nets = ["PWMA: U1.GPIO27 - M1.PWMA"];
  w.job.text = "속도를 올려줘"; w.job.history = [{ role: "user", text: "모터를 돌리는 펌웨어를 만들어줘" }, { role: "assistant", agent: "chief", text: reply }, { role: "user", text: "핀을 바꿨어요" }, { role: "assistant", agent: "ee", text: "27번으로 바꿨어요" }];
  process.env.FAKE_CLAUDE_LOGS_PROGRESS = "1";
  const second = await w.open("claude");
  assert.match(second.note, /^# 설계가 바뀌었어요/);
  try { await second.finish(await w.claude(second)); } finally { second.close(); delete process.env.FAKE_CLAUDE_LOGS_PROGRESS; }
  const s = seen();
  assert.equal(at(s.args, "--resume"), id); assert.ok(!s.args.includes("--session-id"));
  assert.match(s.stdin, /^# 설계가 바뀌었어요[\s\S]*코드의 아래 부분을 다시 확인하세요[\s\S]*GPIO27[\s\S]*# 그 사이 달그락 대장간에서 오간 말\n사용자: 핀을 바꿨어요\n\n달그락\(ee\): 27번으로 바꿨어요\n\n# 사용자의 이번 말\n속도를 올려줘$/);
  assert.ok(!s.stdin.includes("모터를 돌리는 펌웨어를 만들어줘"), "이미 세션에 있는 말은 다시 붙이지 않는다");
  assert.equal(w.state.tools.filter((t) => t[0] === "log_dev_progress").length, 1, "첫 턴은 연결 앱이 남겼고, 둘째 턴은 AI가 직접 남겨서 연결 앱이 또 남기지 않는다");
  // 세 번째 턴: 설계가 그대로면 알림이 없다
  const third = await w.open("claude"); assert.equal(third.note, ""); third.close();
  // Claude Code가 지난 세션을 잃었으면 새 세션으로 처음부터(지난 대화를 붙여서) 한다
  process.env.FAKE_CLAUDE_FAIL = "session";
  const fourth = await w.open("claude");
  try { assert.equal(await w.claude(fourth), "설계도를 \n\n저장했어요."); } finally { fourth.close(); delete process.env.FAKE_CLAUDE_FAIL; }
  const fresh = seen();
  assert.ok(!fresh.args.includes("--resume")); assert.notEqual(at(fresh.args, "--session-id"), id);
  assert.match(fresh.stdin, /# 지금까지의 대화[\s\S]*사용자: 핀을 바꿨어요[\s\S]*# 사용자의 이번 말\n속도를 올려줘$/);
  assert.equal(savedSession(w.job).id, at(fresh.args, "--session-id"));
  // 기억한 대답을 기록에서 못 찾으면 최근 말 몇 개만 붙인다
  assert.match(resumePrompt({ text: "다음", history: [{ role: "user", text: "가" }, { role: "assistant", text: "나" }] }, { last: "없는 지문" }), /^# 최근 달그락 대장간의 대화 \(이미 아는 내용일 수 있어요\)\n사용자: 가\n\n달그락: 나\n\n# 사용자의 이번 말\n다음$/);
  assert.equal(resumePrompt({ text: "다음", history: [] }, { last: "x" }), "다음");
});

test("샌드박스가 없거나 물을 창이 없는 곳: 샌드박스를 켜지 않고, 묻는 일은 모두 거절로 둔다", async () => {
  const w = world({ sandbox: false, canAsk: false });
  const coding = await w.open("claude");
  try { await w.claude(coding); } finally { coding.close(); }
  const s = seen();
  assert.equal(s.settings.sandbox, undefined);
  assert.equal(s.settings.permissions.blockWritesOutsideWorkingDirectories, true);
  assert.equal(at(s.args, "--permission-prompts"), "none"); assert.ok(!s.args.includes("--permission-prompt-tool"));
});

test("코딩 권한이 없으면: 작업 폴더를 만들지 않고, 파일을 만들거나 명령을 실행하지 않는다고 AI에게 알린다", async () => {
  const w = world({ consent: { on: false, why: "off" } });
  const closed = await w.open("claude");
  assert.deepEqual(closed, { off: CODING_OFF_NOTE.off });
  assert.match(CODING_OFF_NOTE.off, /코딩 권한 옆 \[켜기\]/); assert.doesNotMatch(Object.values(CODING_OFF_NOTE).join(" "), /터미널|dalgrak-helper coding/); // 비개발자에게 터미널 명령을 시키지 않는다
  assert.match(CODING_OFF_NOTE.no_window, /창 없이/);
  assert.deepEqual(readdirSync(w.root), []); assert.equal(w.state.tools.length, 0);
  // answer(): Claude는 설계 방식(파일·명령 없음)으로 답하고, 지침에 꺼져 있다는 말이 들어간다
  const context = { models: [{ slug: "claude:sonnet" }, { slug: "gpt-test" }], model: "claude:sonnet", serverInstructions: "서버 규칙", guide: "", tools: [], version: "0" };
  let got;
  const text = await answer({ job: { ...w.job, model: "claude:sonnet" }, context, version: "0", onDelta: () => {}, onStatus: () => {}, open: w.open, claudeTurn: async (o) => { got = o; return "답"; } });
  assert.equal(text, "답"); assert.equal(got.coding, null); assert.ok(got.instructions.endsWith(`# 코드 작업\n${CODING_OFF_NOTE.off}`));
  // Codex 방식도 코딩 권한 없이는 돌지 않고 일반 방식으로 답한다
  const statuses = []; let ranCodex = false;
  const viaCodex = await answer({ job: { ...w.job, model: "gpt-test" }, context, version: "0", which: "codex", onDelta: () => {}, onStatus: (s) => statuses.push(s), open: w.open, codexTurn: async () => { ranCodex = true; return "x"; }, responsesTurn: async (o) => `일반: ${o.instructions.includes(CODING_OFF_NOTE.off)}` });
  assert.equal(viaCodex, "일반: true"); assert.equal(ranCodex, false); assert.deepEqual(statuses, ["코딩 권한이 꺼져 있어 일반 방식으로 답해요"]);
  // 프로젝트 없이 하는 말에는 코드 작업을 열지 않는다
  let opened = 0;
  await answer({ job: { text: "안녕", history: [], model: "claude:sonnet" }, context, version: "0", onDelta: () => {}, onStatus: () => {}, open: async () => { opened++; return { off: "x" }; }, claudeTurn: async () => "답" });
  assert.equal(opened, 0);
});

test("answer(): 코드 작업 턴의 한 일을 답 끝에 붙이고 onActivity로도 넘긴다. 끝나면 우체통을 닫는다", async () => {
  const w = world();
  const context = { models: [{ slug: "claude:sonnet" }], model: "claude:sonnet", serverInstructions: "", guide: "", tools: [{ name: "log_dev_progress", title: "진행 기록" }], version: "0" };
  const activities = []; let mailbox;
  const text = await answer({ job: { ...w.job, model: "claude:sonnet" }, context, version: "0", onDelta: () => {}, onStatus: () => {}, onActivity: (a) => activities.push(a), open: w.open, claudeTurn: (o) => { mailbox = o.coding.mailbox; return runClaudeTurn({ ...o, server: "https://dalgrak.test", getDalgrakToken: async () => "dalgrak-tok" }); } });
  assert.match(text, /저장했어요\.[\s\S]*실행한 명령[\s\S]*python3 tools\/check\.py[\s\S]*만들거나 바꾼 파일[\s\S]*made-by-claude\.txt/);
  assert.equal(activities.length, 1); assert.deepEqual(activities[0].files, ["made-by-claude.txt"]);
  for (const key of ["commands", "denied", "files", "ops", "removed"]) assert.ok(Array.isArray(activities[0][key]), key);
  assert.equal(existsSync(mailbox), false);
  // 턴이 실패하면 설계 변경 알림을 전한 것으로 치지 않는다(다음 턴에 다시 알린다)
  w.state.summary.circuit.nets = ["PWMA: U1.GPIO14 - M1.PWMA"];
  await assert.rejects(answer({ job: { ...w.job, model: "claude:sonnet" }, context, version: "0", onDelta: () => {}, onStatus: () => {}, open: w.open, claudeTurn: async () => { throw Object.assign(new Error("실패"), { code: "claude_failed" }); } }));
  const again = await w.open("claude");
  assert.match(again.note, /GPIO14/); again.close();
});

test("HW와 SW가 같은 폴더에서 함께 일해도 서로 고친 파일을 제 일로 적지 않고, 누가 무엇을 하는지 안다", async () => {
  const w = world();
  const as = (channel, title) => openCoding({ job: { ...w.job, channel, background: true, card: { id: channel, title } }, engine: "claude", deps: w.deps });
  const hw = await as("hw", "포드 펌웨어"), sw = await as("sw", "웹 앱");
  assert.match(sw.rules, /지금 일하는 달그락: HW 달그락 「포드 펌웨어」/); assert.match(hw.rules, /다른 달그락도 함께 일할 수 있어요\./);
  const put = (coding, name) => { const path = join(w.dir, name); writeFileSync(path, name); coding?.activity.edits.add(path); };
  put(hw, "pod.ino"); put(sw, "app.html"); put(null, "by-command.txt");
  const one = await sw.finish("앱 끝"); sw.close(); // 먼저 끝나고 닫혀도 나중에 끝나는 쪽이 안다
  const two = await hw.finish("펌웨어 끝"); hw.close();
  assert.deepEqual(one.data.files, ["app.html", "by-command.txt"]); assert.ok(two.data.files.includes("pod.ino")); assert.equal(two.data.files.includes("app.html"), false, "SW가 고친 것은 HW의 일이 아니다");
  const later = await as("hw", "다음"); assert.deepEqual(later.mates.size, 0); later.close();
});

test("Codex 코드 작업: 같은 작업 폴더·같은 설계·같은 규칙, 샌드박스 설정과 달그락·bench 도구를 붙인다", async () => {
  const args = codexCodingArgs({ server: "https://dalgrak.test", mailbox: "/tmp/m \"x\"", node: "/usr/bin/node", bin: "/app/bin/dalgrak-helper.mjs" });
  const conf = args.filter((_, i) => i % 2 === 1);
  assert.ok(args.filter((_, i) => i % 2 === 0).every((a) => a === "-c"));
  assert.deepEqual(conf.slice(0, 5), ['sandbox_mode="workspace-write"', "sandbox_workspace_write.network_access=false", 'approval_policy="never"', 'mcp_servers.dalgrak.url="https://dalgrak.test/api/mcp"', 'mcp_servers.dalgrak.bearer_token_env_var="DALGRAK_TOKEN"']);
  assert.deepEqual(conf.slice(5), ['mcp_servers.dalgrak_bench.command="/usr/bin/node"', 'mcp_servers.dalgrak_bench.args=["/app/bin/dalgrak-helper.mjs", "bench-mcp"]', 'mcp_servers.dalgrak_bench.env={ DALGRAK_BENCH_MAILBOX = "/tmp/m \\"x\\"" }']);
  assert.ok(!args.join(" ").includes("danger-full-access"));
  // 연결 앱 창이 있을 때만 Codex가 허락을 물어 오게 한다(물음은 창에서 사람에게 잇는다). 샌드박스 설정은 그대로다
  const asking = codexCodingArgs({ server: "https://dalgrak.test", mailbox: "/tmp/m", node: "/usr/bin/node", bin: "/app/bin/dalgrak-helper.mjs", canAsk: true }).filter((_, i) => i % 2 === 1);
  assert.deepEqual(asking.slice(0, 3), ['sandbox_mode="workspace-write"', "sandbox_workspace_write.network_access=false", 'approval_policy="on-request"']);

  const w = world();
  const logFile = join(w.root, "..", `fake-codex-${Date.now()}.log`);
  process.env.FAKE_MODE = "ok"; process.env.FAKE_LOG = logFile;
  const coding = await w.open("codex");
  let done;
  try {
    const text = await runCodexTurn({ job: w.job, model: "gpt-test", instructions: "규칙", version: "9", command: process.execPath, baseArgs: [FAKE_CODEX], getToken: async () => "openai-tok", callTool: w.deps.callTool, onDelta: () => {}, onStatus: () => {}, coding });
    done = await coding.finish(text);
  } finally { coding.close(); }
  const log = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const boot = log.find((l) => l.boot);
  assert.equal(boot.cwd, realpathSync(w.dir));
  assert.deepEqual(boot.args.slice(0, CODEX_PROVIDER_ARGS.length), CODEX_PROVIDER_ARGS);
  assert.ok(boot.args.includes('sandbox_mode="workspace-write"') && boot.args.includes('approval_policy="on-request"'));
  assert.ok((await world({ canAsk: false }).open("codex").then((c) => { c.close(); return c.codexArgs; })).includes('approval_policy="never"'), "창이 없으면 묻지 않게 한다");
  assert.equal(boot.dalgrakToken, "dalgrak-tok"); assert.ok(!boot.args.join(" ").includes("dalgrak-tok"), "달그락 토큰은 환경 변수로만 건넨다");
  const first = log.find((l) => l.got?.method === "turn/start").got.params.input[0].text;
  assert.match(first, /^규칙[\s\S]*DALGRAK\.md[\s\S]*Codex 샌드박스[\s\S]*모터를 돌리는 펌웨어를 만들어줘$/);
  assert.ok(existsSync(join(w.dir, "DALGRAK.md")) && existsSync(join(w.dir, "AGENTS.md")) === false);
  assert.deepEqual(done.data.commands, [{ command: "openscad -o body.stl body.scad", by: "ai" }]);
  assert.deepEqual(done.data.files, ["body.scad", "사진.png"]);
  assert.match(done.text, /몸통을 만들었어요\.[\s\S]*`openscad -o body\.stl body\.scad`[\s\S]*- body\.scad/);
  assert.equal(w.state.tools.filter((t) => t[0] === "log_dev_progress").length, 1);
});

test("Codex 코드 작업: 허락 물음이 작업대의 사람 확인으로 이어지고, 거절한 것은 '하지 않은 것'에 남는다", async () => {
  const w = world();
  const logFile = join(w.root, "..", `fake-codex-ask-${Date.now()}.log`);
  process.env.FAKE_MODE = "approval"; process.env.FAKE_LOG = logFile;
  process.env.FAKE_ASK = JSON.stringify([{ method: "item/commandExecution/requestApproval", params: { command: "pip install pyserial", reason: "network" } }, { method: "item/commandExecution/requestApproval", params: { command: "sudo reboot" } }]);
  const coding = await w.open("codex");
  let done;
  try {
    const text = await runCodexTurn({ job: w.job, model: "gpt-test", instructions: "규칙", version: "9", command: process.execPath, baseArgs: [FAKE_CODEX], getToken: async () => "openai-tok", callTool: w.deps.callTool, onDelta: () => {}, onStatus: () => {}, coding });
    done = await coding.finish(text);
  } finally { coding.close(); delete process.env.FAKE_ASK; process.env.FAKE_MODE = "ok"; }
  const replies = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.got && l.got.method === undefined).map((l) => l.got);
  // 이 가짜 세계의 사람은 늘 거절한다. sudo는 묻지도 않는다
  assert.deepEqual(replies, [{ id: 901, result: { decision: "decline" } }, { id: 902, result: { decision: "decline" } }]);
  assert.deepEqual(w.state.asked.map((q) => [q.kind, q.label]), [["command", "pip install pyserial"]]);
  assert.deepEqual(done.data.denied.map((d) => d.what), ["pip install pyserial", "sudo reboot"]);
  assert.match(done.data.denied[1].why, /^막은 명령이에요/);
});

test("작업 폴더가 링크여도, 다른 달그락이 고친 파일을 제 일로 적지 않는다", { skip: process.platform === "win32" }, async () => {
  const w = world(); const link = join(mkdtempSync(join(tmpdir(), "dalgrak-link-")), "root"); symlinkSync(w.root, link);
  const as = (channel) => openCoding({ job: { ...w.job, channel, background: true }, engine: "claude", deps: { ...w.deps, root: link } });
  const hw = await as("hw"), sw = await as("sw");
  // Claude Code는 현재 폴더를 링크를 푼 경로로 알고, 고친 파일도 그렇게 알려 온다
  const put = (coding, name) => { const path = join(realpathSync(coding.dir), name); writeFileSync(path, name); coding.activity.edits.add(path); };
  put(hw, "pod.ino"); put(sw, "app.html");
  const done = await sw.finish("끝"); sw.close(); hw.close();
  assert.deepEqual(done.data.files, ["app.html"]);
});
