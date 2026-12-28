import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { ARDUINO_CLI_VERSION, compileLoop, compileOne, resetRepairs } from "../src/compile.mjs";
import { createBench, listenFor } from "../src/bench.mjs";
import { newActivity } from "../src/workspace.mjs";
import { onYield, portBusyFor, resetPort, session, yieldPort } from "../src/session.mjs";
import { PINNED_CORES, installingTools, lockFile, missingCoreFiles, missingCoreHeader, usingTools } from "../src/toolbox.mjs";
import { pickToolHome, toolTrouble } from "../src/toolhome.mjs";

// 화면의 '올리기'(compileOne)와 AI의 작업대(bench)가 도구 상자 하나를 함께 쓴다.
// 여기서는 둘이 서로를 깨뜨리지 않는지, 덜 깔린 코어를 스스로 고치는지를 본다.

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const CORE = "esp32:esp32";
beforeEach(() => { resetRepairs(); resetPort(); session.device = null; session.features = []; });

/** 코어가 진짜로 까는 파일 가운데 확인하는 것들을 만든다 */
function layCore(arduinoDir, version = PINNED_CORES[CORE]) {
  const put = (...p) => { const f = join(arduinoDir, "data", "packages", "esp32", ...p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ""); };
  for (const f of [["platform.txt"], ["boards.txt"], ["cores", "esp32", "Arduino.h"], ["cores", "esp32", "esp_arduino_version.h"], ["tools", "partitions", "boot_app0.bin"]]) put("hardware", "esp32", version, ...f);
  for (const chip of ["esp32", "esp32s3", "esp32c3"]) put("tools", `${chip}-libs`, version, "include", "esp_event", "include", "esp_event.h");
}
/** 진짜 폴더 위의 가짜 arduino-cli. install은 파일을 깔고, compile은 opts.compile이 정한다 */
function box(opts = {}) {
  const arduinoDir = mkdtempSync(join(tmpdir(), "toolbox-"));
  const cli = join(arduinoDir, `arduino-cli-${ARDUINO_CLI_VERSION}`, "arduino-cli");
  mkdirSync(dirname(cli), { recursive: true }); writeFileSync(cli, "");
  const s = { version: opts.version ?? null, installs: 0, compiles: 0, installing: 0, overlap: 0 };
  if (s.version) layCore(arduinoDir, s.version);
  const said = [];
  const run = async (cmd, args) => {
    if (args[0] === "version") return { code: 0, stdout: ARDUINO_CLI_VERSION, stderr: "" };
    if (args[0] === "core" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ platforms: s.version ? [{ id: CORE, installed_version: s.version }] : [] }), stderr: "" };
    if (args[0] === "core" && args[1] === "install") { s.installing++; if (s.compiling) s.overlap++; await tick(30); s.version = args[2].split("@")[1] ?? "4.0.0"; layCore(arduinoDir, s.version); s.installs++; s.installing--; return { code: 0, stdout: "", stderr: "" }; }
    if (args[0] === "compile") { s.compiling = (s.compiling ?? 0) + 1; if (s.installing) s.overlap++; await tick(10); s.compiles++; s.compiling--; s.last = args; return opts.compile?.(s, args) ?? { code: 1, stdout: "", stderr: "error: 여기까지" }; }
    return { code: 0, stdout: "", stderr: "" };
  };
  const deps = {
    platform: "linux", arch: "x64", arduinoDir, cliConfig: join(arduinoDir, "a.yaml"), buildRoot: join(arduinoDir, "b"), consent: async () => true, say: async (t) => { said.push(t); }, run,
    exists: existsSync, mkdir: async (p) => { mkdirSync(p, { recursive: true }); }, writeText: async (p, t) => writeFileSync(p, t), readText: async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null),
    rm: async (p) => rmSync(p, { recursive: true, force: true }), mkdtemp: async () => mkdtempSync(join(arduinoDir, "w-")), listDir: (p) => readdir(p),
    missingCore: (core, version) => missingCoreFiles({ arduinoDir, exists: existsSync, listDir: (p) => readdir(p) }, core, version)
  };
  const job = { id: "j-1", projectId: "p", fqbn: "esp32:esp32:m5stack_atoms3", core: CORE, coreUrl: "https://espressif.github.io/arduino-esp32/package_esp32_index.json", coreVersion: "3.3.13", chip: "esp32s3", layout: { bootloader: 0, partitions: 0x8000, bootApp0: 0xe000, app: 0x10000 }, sketchName: "s", files: [{ name: "s.ino", content: "void setup(){}" }] };
  const dir = mkdtempSync(join(tmpdir(), "한글 작업 폴더-"));
  mkdirSync(join(dir, "firmware", "rx"), { recursive: true }); writeFileSync(join(dir, "firmware", "rx", "rx.ino"), "void setup(){}");
  const bench = (extra = {}) => createBench({ dir, job: { projectId: "p" }, boards: extra.boards ?? [], activity: newActivity(), onStatus: (t) => said.push(t), callTool: async () => ({ ok: true, text: "" }), cdeps: deps, run, gate: async () => ({ ok: true, how: "once" }), platform: "linux", ...extra });
  const ask = { folder: "firmware/rx", fqbn: "esp32:esp32:m5stack_atoms3" };
  return { s, deps, said, job, bench, ask, arduinoDir, dir };
}

test("작업대도 서버와 같은 버전을 깐다: AI가 보드 이름만 알려 줘도 색인의 최신을 받지 않는다", async () => {
  const w = box();
  await w.bench().handle("bench_compile", w.ask);
  assert.equal(w.s.version, "3.3.13");
  // 화면의 올리기가 이어서 와도 다시 갈아 끼우지 않는다
  await compileOne(w.job, w.deps);
  assert.equal(w.s.installs, 1);
});

test("화면의 올리기와 작업대가 함께 시작해도 설치는 한 번, 설치 중에는 컴파일하지 않는다", async () => {
  const w = box();
  await Promise.all([w.bench().handle("bench_compile", w.ask), compileOne(w.job, w.deps), w.bench().handle("bench_compile", w.ask)]);
  assert.deepEqual([w.s.installs, w.s.compiles, w.s.overlap], [1, 3, 0]);
  assert.ok(w.said.some((t) => /끝나면 이어서/.test(t)), "기다리는 이유를 말한다");
});

test("목록에는 있는데 파일이 빠진 코어는 스스로 다시 설치한다", async () => {
  const w = box({ version: "3.3.13" });
  rmSync(join(w.arduinoDir, "data", "packages", "esp32", "tools", "esp32s3-libs"), { recursive: true });
  rmSync(join(w.arduinoDir, "data", "packages", "esp32", "hardware", "esp32", "3.3.13", "cores", "esp32", "esp_arduino_version.h"));
  assert.deepEqual(await w.deps.missingCore(CORE, "3.3.13"), ["esp_arduino_version.h", "esp32s3 esp_event.h"]);
  await w.bench().handle("bench_compile", w.ask);
  assert.equal(w.s.installs, 1);
  assert.deepEqual(await w.deps.missingCore(CORE, "3.3.13"), []);
  assert.ok(w.said.some((t) => /덜 깔려 있어서 다시 설치해요. 코드 문제가 아니에요/.test(t)));
});

test("컴파일이 코어의 파일을 못 찾으면 비우고 다시, 그래도면 한 번만 재설치하고, 끝내 안 되면 코드 탓을 하지 않는다", async () => {
  const lost = { code: 1, stdout: "", stderr: "x.h:3:10: fatal error: esp_event.h: No such file or directory" };
  const healed = box({ version: "3.3.13", compile: (s) => (s.installs ? { code: 0, stdout: "Sketch uses", stderr: "" } : lost) });
  assert.equal((await healed.bench().handle("bench_compile", healed.ask)).ok, true);
  assert.deepEqual([healed.s.compiles, healed.s.installs], [3, 1]);
  const never = box({ version: "3.3.13", compile: () => lost });
  const r = await never.bench().handle("bench_compile", never.ask);
  assert.equal(r.ok, false); assert.match(r.text, /esp_event\.h를 찾지 못했어요. 코드 문제가 아니에요/); assert.match(r.text, /code_compile/); assert.doesNotMatch(r.text, /bench_library/);
  await never.bench().handle("bench_compile", never.ask);
  assert.equal(never.s.installs, 1, "1GB가 넘는 재설치를 되풀이하지 않는다");
  assert.match((await compileOne(never.job, never.deps)).log, /코드 문제가 아니에요/);
});

test("라이브러리의 헤더가 없는 것은 코어 문제로 보지 않는다", () => {
  assert.equal(missingCoreHeader("fatal error: esp_arduino_version.h: No such file or directory"), "esp_arduino_version.h");
  assert.equal(missingCoreHeader("fatal error: freertos/FreeRTOS.h: No such file or directory"), "freertos/FreeRTOS.h");
  for (const h of ["MPU6050.h", "esp_dmx.h", "PubSubClient.h"]) assert.equal(missingCoreHeader(`fatal error: ${h}: No such file or directory`), null);
});

test("작업대는 짧은 영문 자리에서 컴파일하고, 오류 글에는 작업 폴더의 이름을 보여 준다", async () => {
  const w = box({ version: "3.3.13", compile: (s, args) => ({ code: 1, stdout: "", stderr: `${args.at(-1)}/rx.ino:4:1: error: 'x' was not declared` }) });
  const r = await w.bench().handle("bench_compile", w.ask);
  assert.ok(w.s.last.at(-1).startsWith(join(w.arduinoDir, "b")) && !/[가-힣 ]/.test(w.s.last.join("")));
  assert.match(r.text, /firmware\/rx\/rx\.ino:4:1: error/);
  assert.equal(w.s.installs, 0);
  // 지운 파일이 남아 다음 컴파일에 섞이지 않는다
  writeFileSync(join(w.dir, "firmware", "rx", "old.h"), ""); await w.bench().handle("bench_compile", w.ask);
  rmSync(join(w.dir, "firmware", "rx", "old.h")); await w.bench().handle("bench_compile", w.ask);
  assert.deepEqual(readdirSync(w.s.last.at(-1)), ["rx.ino"]);
});

test("설치하는 동안 얼마나 받았는지 화면에 알린다", async () => {
  const w = box(); let bytes = 0;
  const say = []; const deps = { ...w.deps, newsMs: 8, stagedBytes: async () => (bytes = Math.min(400e6, bytes + 200e6)), say: async (t) => { say.push(t); } };
  await compileOne(w.job, deps);
  assert.ok(say.includes("보드 도구를 내려받는 중 · 200MB / 약 1300MB · 방금 시작"), say.join("\n"));
  assert.ok(say.some((t) => /설치하는 중\(푸는 중\)/.test(t)));
});

test("잠금 파일: 다른 창이 쥐고 있으면 기다리고, 꺼진 창의 잠금은 넘겨받는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-")); const path = join(dir, "install.lock");
  const first = await lockFile(dir); let got = false;
  const second = lockFile(dir, { everyMs: 5 }).then((u) => { got = true; return u; });
  await tick(25); assert.equal(got, false);
  await first(); const unlock = await second; assert.equal(unlock.waited, true); await unlock(); assert.equal(existsSync(path), false);
  writeFileSync(path, "꺼진 창"); const old = new Date(Date.now() - 10 * 60_000); utimesSync(path, old, old);
  await (await lockFile(dir, { everyMs: 5 }))();
});

test("일이 실패해도 도구 상자가 잠긴 채로 남지 않는다", async () => {
  const deps = { arduinoDir: "/x", say: async () => {} };
  await assert.rejects(installingTools(deps, async () => { throw new Error("no"); }));
  await assert.rejects(usingTools(deps, async () => { throw new Error("no"); }));
  assert.equal(await installingTools(deps, async () => "ok"), "ok");
});

test("컴파일 고리: 서버가 받을 줄 알 때만 이름표를 싣고, 포트를 비켜 달라는 말을 전한다", async () => {
  const w = box({ version: "3.3.13" }); const sent = []; const stop = new AbortController();
  const api = { post: async (path, body) => { sent.push(body); if (sent.length === 1) { session.device = { id: "device-1", startedAt: 1, label: "Windows" }; session.features = ["compile_device"]; return Response.json({ job: null }); } if (sent.length === 2) return Response.json({ job: null, portBusyMs: 90_000 }); if (sent.length === 3) return new Response("{}", { status: 400 }); stop.abort(); return Response.json({ job: null }); } };
  let told = 0; onYield(() => told++);
  await compileLoop(api, w.deps, { signal: stop.signal });
  assert.deepEqual(sent.map((b) => b.device?.id ?? null), [null, "device-1", "device-1", null]);
  assert.equal(told, 1); assert.ok(portBusyFor() > 80_000);
});

test("화면이 보드를 쓰려고 하면 작업대는 읽기를 멈추고, 그동안 새로 열지 않는다", async () => {
  const w = box({ version: "3.3.13" }); let opened = 0;
  const listen = (cmd, args, o) => { opened++; return listenFor(process.execPath, ["-e", "setInterval(()=>{},1000)"], { ...o }); };
  const bench = w.bench({ listen });
  const reading = bench.handle("bench_serial", { port: "/dev/ttyACM0", seconds: 30 });
  await tick(150); assert.equal(opened, 1); const at = Date.now(); yieldPort(60_000);
  const r = await reading;
  assert.ok(Date.now() - at < 3000); assert.equal(r.ok, false); assert.match(r.text, /화면에서 보드에 올리는 중이라 포트를 비켜/);
  assert.match((await bench.handle("bench_upload", { ...w.ask, port: "/dev/ttyACM0" })).text, /포트를 비켜/);
  assert.equal(w.s.compiles, 0); assert.equal(opened, 1);
});

// ── 한글이 든 경로 (윈도) ──
const KO = "C:\\Users\\홍길동\\.config\\dalgrak-helper\\arduino";
function fakeWin({ icacls = "ok", short = null, there = [], data = true } = {}) {
  const calls = []; const dirs = new Set(there);
  return { calls, dirs, sys: { name: () => "dalgrak-abcd1234", exists: (p) => dirs.has(p) || (data && p === `${KO}\\data`), rename: (a, b) => calls.push(["rename", a, b]), rm: (p) => { calls.push(["rm", p]); dirs.delete(p); },
    mkdir: (p, o) => { if (!o?.recursive && dirs.has(p)) throw new Error("EEXIST"); dirs.add(p); },
    run: (cmd, args) => { calls.push([cmd, ...args]); return /whoami/.test(cmd) ? '"pc\\user","S-1-5-21-1-2-3-1001"\r\n' : /icacls/.test(cmd) ? icacls : /cmd/i.test(cmd) ? short : null; } } };
}
const ENV = { ProgramData: "C:\\ProgramData", SystemRoot: "C:\\Windows" };

test("윈도 사용자 이름이 한글이면 도구를 짧은 영문 자리에 두고, 받아 둔 것은 옮긴다", () => {
  const w = fakeWin(); let kept;
  const dir = pickToolHome({ base: KO, platform: "win32", env: ENV, remember: (d) => { kept = d; }, sys: w.sys });
  assert.equal(dir, "C:\\ProgramData\\dalgrak-abcd1234"); assert.equal(kept, dir);
  assert.deepEqual(w.calls.find((c) => /icacls/.test(c[0])).slice(1), [dir, "/inheritance:r", "/grant:r", "*S-1-5-21-1-2-3-1001:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F"], "나와 시스템만 연다");
  assert.deepEqual(w.calls.filter((c) => c[0] === "rename"), [["rename", `${KO}\\data`, `${dir}\\data`]]);
  // 다음부터는 기억한 자리를 그대로 쓴다
  const again = fakeWin({ there: [dir] });
  assert.equal(pickToolHome({ base: KO, platform: "win32", env: ENV, read: () => dir, sys: again.sys }), dir); assert.equal(again.calls.length, 0);
});
test("잠그지 못하거나 남이 만든 폴더면 쓰지 않고, 짧은 이름으로 물러난다", () => {
  const short = "C:\\Users\\9A3F~1\\CONFIG~1\\DALGRA~1\\arduino";
  for (const o of [{ icacls: null }, { there: ["C:\\ProgramData\\dalgrak-abcd1234"] }]) {
    const w = fakeWin({ ...o, short: `${short}\r\n` }); w.dirs.add(short);
    assert.equal(pickToolHome({ base: KO, platform: "win32", env: ENV, sys: w.sys }), short);
    assert.equal(w.calls.some((c) => c[0] === "rename"), false);
  }
  assert.equal(pickToolHome({ base: KO, platform: "win32", env: ENV, sys: fakeWin({ icacls: null }).sys }), KO);
});
test("영문 경로와 다른 운영체제는 원래 자리 그대로다. 긴 경로는 옮긴다", () => {
  const plain = "C:\\Users\\hong\\.config\\dalgrak-helper\\arduino"; const never = { run: () => { throw new Error("부르면 안 된다"); }, mkdir: () => { throw new Error("만들면 안 된다"); } };
  assert.equal(pickToolHome({ base: plain, platform: "win32", env: ENV, sys: never }), plain);
  assert.equal(pickToolHome({ base: "/home/홍길동/.config/dalgrak-helper/arduino", platform: "linux", sys: never }), "/home/홍길동/.config/dalgrak-helper/arduino");
  assert.match(pickToolHome({ base: `C:\\Users\\${"a".repeat(40)}\\.config\\dalgrak-helper\\arduino`, platform: "win32", env: ENV, sys: fakeWin().sys }), /ProgramData/);
});
test("도구가 멈춘 것과 코드 오류를 가른다", async () => {
  const invalid = "C:\\Users\\홍길동\\x\\pod.ino.cpp:1: fatal error: opening dependency file C:\\Users\\홍길동\\x\\pod.d: Invalid argument";
  assert.equal(toolTrouble(invalid), true); assert.equal(toolTrouble("pod.ino:4:1: error: 'x' was not declared in this scope"), false);
  assert.equal(toolTrouble(`pod.ino:4:1: error: 'x' was not declared\n${invalid}`), false, "코드 오류가 있으면 그것부터 고친다");
  const w = box({ version: "3.3.13", compile: () => ({ code: 1, stdout: "", stderr: invalid }) });
  const r = await w.bench().handle("bench_compile", w.ask);
  assert.match(r.text, /코드 문제가 아니에요/); assert.match(r.text, /code_compile/); assert.match(r.text, /Arduino IDE를 깔라고 하지/);
  assert.match((await compileOne(w.job, w.deps)).log, /^error: 이 컴퓨터의 컴파일 도구.*코드 문제가 아니에요/);
});
test("스케치 폴더 이름이 한글이어도 영문 이름으로 컴파일하고, 오류에는 원래 이름을 보여 준다", async () => {
  const w = box({ version: "3.3.13", compile: (s, args) => ({ code: 1, stdout: "", stderr: `${args.at(-1)}/sketch.ino:4:1: error: 'x' was not declared` }) });
  mkdirSync(join(w.dir, "firmware", "포드")); writeFileSync(join(w.dir, "firmware", "포드", "포드.ino"), "void setup(){}");
  const r = await w.bench().handle("bench_compile", { ...w.ask, folder: "firmware/포드" });
  assert.ok(!/[가-힣]/.test(w.s.last.join(""))); assert.deepEqual(readdirSync(w.s.last.at(-1)), ["sketch.ino"]);
  assert.match(r.text, /firmware\/포드\/포드\.ino:4:1: error/);
});
