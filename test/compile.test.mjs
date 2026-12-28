import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ALLOWED_CORES, ARDUINO_CLI_SHA256, ARDUINO_CLI_VERSION, CHECKSUMS_URL, CONSENT_QUESTION, CompileFailure, LIMITS,
  arduinoCliAsset, checksumFor, cliConfigText, collectImages, compileLoop, compileOne, coreInstalled, downloadFile,
  extractCommand, installedCoreVersion, makeConsent, realDeps, withHeartbeat, runCommand, safeFileName, validateJob
} from "../src/compile.mjs";

// 서버(vibe-forge apps/web/lib/firmware-shared.ts)가 ATOMS3 Lite에 보내는 일의 모양
const ESP32_URL = "https://espressif.github.io/arduino-esp32/package_esp32_index.json";
const job = {
  id: "0b0e5a8c-1111-4222-8333-944445555666", projectId: "p1",
  fqbn: "esp32:esp32:m5stack_atoms3:CDCOnBoot=cdc,PartitionScheme=default_8MB", core: "esp32:esp32", coreUrl: ESP32_URL,
  chip: "esp32s3", layout: { bootloader: 0x0, partitions: 0x8000, bootApp0: 0xe000, app: 0x10000 },
  sketchName: "sam", files: [{ name: "sam.ino", content: "void setup(){}\nvoid loop(){}" }, { name: "config.h", content: "#pragma once" }]
};
const coreListed = JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: "3.3.13" }] });
const CHECKSUMS = readFileSync(new URL("./arduino-cli-1.6.0-checksums.txt", import.meta.url), "utf8");
const LINUX = "arduino-cli_1.6.0_Linux_64bit.tar.gz";

/** 가짜 바깥 세계. 무엇이 어떤 순서로 불렸는지 calls에 남긴다 */
function fakeWorld(opts = {}) {
  const calls = [];
  const said = [];
  const files = new Map();
  const removed = [];
  let cliReady = Boolean(opts.hasCli);
  let coreReady = Boolean(opts.hasCore);
  let coreVersion = opts.installedVersion ?? "3.3.13";
  const cli = `/app/arduino/arduino-cli-${ARDUINO_CLI_VERSION}/arduino-cli`;
  const deps = {
    platform: "linux", arch: "x64", arduinoDir: "/app/arduino", cliConfig: "/app/arduino/arduino-cli.yaml",
    consent: async () => { calls.push(["consent"]); return opts.consent ?? true; },
    say: async (t) => { said.push(t); },
    exists: (p) => (p === cli ? cliReady : p.endsWith("/unpacked/arduino-cli") ? files.has(p) : files.has(p)),
    mkdir: async () => {},
    rm: async (p) => { removed.push(p); for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k); },
    rename: async (a, b) => { calls.push(["rename", a, b]); files.delete(a); if (b === cli) cliReady = true; },
    chmod: async () => {},
    writeText: async (p, text) => { files.set(p, text); },
    fetchText: async (url) => { calls.push(["fetchText", url]); if (opts.checksumsFail) throw new Error("offline"); return opts.checksums ?? CHECKSUMS; },
    download: async (url, file) => { calls.push(["download", url]); files.set(file, "archive"); return opts.downloadSha ?? ARDUINO_CLI_SHA256[LINUX]; },
    extract: async (archive, dir) => { calls.push(["extract", archive]); files.set(`${dir}/arduino-cli`, "binary"); },
    mkdtemp: async () => "/tmp/w1",
    listDir: async (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)).filter((k) => !k.includes("/")),
    readBytes: async (p) => files.get(p),
    run: async (cmd, args, options) => {
      calls.push([cmd, ...args]);
      if (cmd !== cli) return { code: -1, stdout: "", stderr: "no such command" };
      if (args[0] === "version") return { code: cliReady ? 0 : 1, stdout: `arduino-cli  Version: ${ARDUINO_CLI_VERSION}`, stderr: "" };
      if (args[0] === "core" && args[1] === "list") return { code: 0, stdout: coreReady ? JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: coreVersion }] }) : "{\"platforms\":[]}", stderr: "" };
      if (args[0] === "core" && args[1] === "update-index") return { code: 0, stdout: "", stderr: "" };
      if (args[0] === "core" && args[1] === "install") { if (opts.installDelayMs) await new Promise((r) => setTimeout(r, opts.installDelayMs)); coreReady = !opts.coreInstallFails; coreVersion = args[2].split("@")[1] ?? "3.3.13"; return opts.coreInstallFails ? { code: 1, stdout: "", stderr: "Error during install: 403 Forbidden" } : { code: 0, stdout: "", stderr: "" }; }
      if (args[0] === "compile") {
        if (opts.compile) return opts.compile(options);
        const out = args[args.indexOf("--output-dir") + 1];
        const build = args[args.indexOf("--build-path") + 1];
        for (const s of [".bin", ".bootloader.bin", ".partitions.bin", ".elf", ".merged.bin"]) files.set(`${out}/sam.ino${s}`, new Uint8Array(s === ".merged.bin" ? 8 : 3).fill(s.length));
        files.set(`${build}/boot_app0.bin`, new Uint8Array([9, 9]));
        return { code: 0, stdout: "Sketch uses 3 bytes (0%) of program storage space.", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unknown" };
    }
  };
  return { deps, calls, said, files, removed, cli };
}

test("picks the official arduino-cli file for each computer, with a pinned version and checksum", () => {
  assert.equal(arduinoCliAsset("darwin", "arm64").name, "arduino-cli_1.6.0_macOS_ARM64.tar.gz");
  assert.equal(arduinoCliAsset("darwin", "x64").name, "arduino-cli_1.6.0_macOS_64bit.tar.gz");
  assert.deepEqual(arduinoCliAsset("win32", "x64"), { name: "arduino-cli_1.6.0_Windows_64bit.zip", url: "https://downloads.arduino.cc/arduino-cli/arduino-cli_1.6.0_Windows_64bit.zip", binary: "arduino-cli.exe", zip: true });
  assert.equal(arduinoCliAsset("linux", "x64").url, `https://downloads.arduino.cc/arduino-cli/${LINUX}`);
  assert.throws(() => arduinoCliAsset("aix", "x64"), /운영체제/);
  assert.throws(() => arduinoCliAsset("darwin", "ia32"), /CPU/);
  assert.ok(!arduinoCliAsset("linux", "x64").url.includes("latest"));
  assert.equal(CHECKSUMS_URL, "https://downloads.arduino.cc/arduino-cli/1.6.0-checksums.txt");
  // 앱에 적힌 지문은 Arduino가 공개한 체크섬 파일(test/arduino-cli-1.6.0-checksums.txt에 그대로 둠)과 같다
  for (const [name, sha] of Object.entries(ARDUINO_CLI_SHA256)) assert.equal(checksumFor(CHECKSUMS, name), sha, name);
  for (const [platform, arch] of [["linux", "x64"], ["linux", "arm64"], ["linux", "ia32"], ["darwin", "x64"], ["darwin", "arm64"], ["win32", "x64"], ["win32", "arm64"], ["win32", "ia32"]]) assert.ok(ARDUINO_CLI_SHA256[arduinoCliAsset(platform, arch).name], `${platform}/${arch}`);
  assert.equal(checksumFor("abc  x\n", "x"), null);
});

test("full flow: no tool → asks → downloads → checksum ok → core install → compile → four images with ESP32-S3 offsets", async () => {
  const w = fakeWorld();
  const r = await compileOne(job, w.deps);
  assert.equal(r.ok, true, r.log);
  assert.deepEqual(r.images.map((i) => [i.name, i.offset]), [["sam.ino.bootloader.bin", 0], ["sam.ino.partitions.bin", 0x8000], ["boot_app0.bin", 0xe000], ["sam.ino.bin", 0x10000]]);
  assert.equal(Buffer.from(r.images[2].base64, "base64").toString("hex"), "0909");
  const order = w.calls.map((c) => (c[0] === w.cli ? c.slice(1, 3).join(" ") : c[0]));
  assert.deepEqual(order.slice(0, 9), ["consent", "fetchText", "download", "extract", "rename", "version --config-file", "core list", "consent", "core update-index"]);
  assert.ok(order.includes("core install") && order.at(-1) === "compile --fqbn=esp32:esp32:m5stack_atoms3:CDCOnBoot=cdc,PartitionScheme=default_8MB");
  const compile = w.calls.find((c) => c[1] === "compile");
  assert.deepEqual(compile.slice(1), ["compile", `--fqbn=${job.fqbn}`, "--build-path", "/tmp/w1/build", "--output-dir", "/tmp/w1/out", "--additional-urls", ESP32_URL, "--config-file", "/app/arduino/arduino-cli.yaml", "/tmp/w1/sam"]);
  assert.deepEqual(w.calls.find((c) => c[2] === "install").slice(1), ["core", "install", "esp32:esp32@3.3.13", "--additional-urls", ESP32_URL, "--config-file", "/app/arduino/arduino-cli.yaml"]);
  assert.ok(w.calls.find((c) => c[0] === "download")[1].endsWith(LINUX));
  // 사람에게 한 줄씩: 도구 내려받기, 보드 지원 파일(크기와 시간), 컴파일
  assert.match(w.said[0], /arduino-cli 1\.6\.0.*처음 한 번 내려받고/);
  assert.ok(w.said.some((t) => /보드 지원 파일\(esp32:esp32@3\.3\.13\).*1\.3GB.*분/.test(t)));
  assert.ok(w.said.some((t) => t.includes("컴파일")));
  // 이 앱 전용 설정 파일로 돌고, 임시 폴더는 지운다
  assert.match(w.files.get("/app/arduino/arduino-cli.yaml"), /data: '\/app\/arduino\/data'/);
  assert.ok(w.removed.includes("/tmp/w1"));
  assert.ok(w.files.has("/tmp/w1/sam/config.h") === false);
});

test("when tool and core are there, nothing is downloaded and nobody is asked", async () => {
  const w = fakeWorld({ hasCli: true, hasCore: true });
  const r = await compileOne(job, w.deps);
  assert.equal(r.ok, true);
  assert.ok(!w.calls.some((c) => ["consent", "download", "fetchText"].includes(c[0])));
  assert.ok(!w.said.some((t) => t.includes("내려받")));
});

test("refuses a download whose SHA-256 differs, and never extracts or runs it", async () => {
  const w = fakeWorld({ downloadSha: "0".repeat(64) });
  const r = await compileOne(job, w.deps);
  assert.equal(r.ok, false);
  assert.match(r.log, /지문\(SHA-256\).*달라서 실행하지 않고 지웠어요/);
  assert.ok(!w.calls.some((c) => c[0] === "extract" || c[0] === w.cli));
  assert.ok(w.removed.includes("/app/arduino/download"));
});

test("refuses when Arduino's published checksum file disagrees with the pinned value, or cannot be read", async () => {
  const w = fakeWorld({ checksums: CHECKSUMS.replace(ARDUINO_CLI_SHA256[LINUX], "f".repeat(64)) });
  const r = await compileOne(job, w.deps);
  assert.match(r.log, /체크섬과 앱에 적힌 값이 달라서/);
  assert.ok(!w.calls.some((c) => c[0] === "download"));
  const v = fakeWorld({ checksumsFail: true });
  assert.match((await compileOne(job, v.deps)).log, /체크섬 파일을 받지 못해/);
  assert.ok(!v.calls.some((c) => c[0] === "download"));
});

test("no consent: nothing is downloaded, and the message says how to turn it on", async () => {
  const w = fakeWorld({ consent: false });
  const r = await compileOne(job, w.deps);
  assert.equal(r.ok, false);
  assert.match(r.log, /허락하지 않으셨어요.*compile on/);
  assert.ok(!w.calls.some((c) => c[0] === "download" || c[0] === "fetchText"));
  const off = fakeWorld({ hasCli: true, hasCore: true });
  off.deps.disabled = () => true;
  assert.match((await compileOne(job, off.deps)).log, /꺼 두셨어요/);
  assert.ok(!off.calls.some((c) => c[0] === off.cli));
});

test("core install failure and compile failure come back as error text, with the temp folder removed", async () => {
  const a = fakeWorld({ hasCli: true, coreInstallFails: true });
  assert.match((await compileOne(job, a.deps)).log, /보드 지원 파일을 설치하지 못했어요: Error during install: 403/);
  const b = fakeWorld({ hasCli: true, hasCore: true, compile: () => ({ code: 1, stdout: "", stderr: "sam.ino:3:1: error: 'x' was not declared in this scope\nfatal error: HX711.h: No such file or directory" }) });
  const r = await compileOne(job, b.deps);
  assert.deepEqual(r.images, []);
  assert.equal(r.ok, false);
  assert.match(r.log, /was not declared[\s\S]*HX711\.h: No such file/);
  assert.ok(b.removed.includes("/tmp/w1"));
  // 라이브러리는 설치하지 않는다
  assert.ok(!b.calls.some((c) => c.includes("lib")));
});

test("rejects path fragments in file names and odd board / core / address values", async () => {
  for (const name of ["../evil.h", "..", "/etc/passwd.h", "a/b.h", "a\\b.h", "C:evil.h", "C:\\x.h", ".hidden.h", "-rf.h", "evil.sh", "x.ino\u0000.h", ""]) assert.equal(safeFileName(name), false, name);
  for (const name of ["sam.ino", "Hx711Adc.cpp", "config.h", "secrets_example.h", "a-b.c"]) assert.equal(safeFileName(name), true, name);
  const w = fakeWorld({ hasCli: true, hasCore: true });
  for (const name of ["../../evil.h", "/abs.h", "sub/dir.h", "..\\x.h"]) {
    const r = await compileOne({ ...job, files: [...job.files, { name, content: "x" }] }, w.deps);
    assert.match(r.log, /이상한 파일 이름/, name);
  }
  assert.ok(![...w.files.keys()].some((k) => k.includes("evil") || k.includes("abs")));
  const bad = [
    { fqbn: "--fqbn=evil" }, { fqbn: "esp32:esp32:m5stack_atoms3;rm -rf ~" }, { fqbn: "esp32:esp32:x:a=b c" }, { fqbn: "arduino:avr:uno" },
    { core: "esp32:esp32 --foo" }, { core: "evil:core", fqbn: "evil:core:board" }, { coreUrl: "https://evil.example/package_index.json" }, { coreUrl: null },
    { sketchName: "../sam" }, { id: "../../admin" }, { chip: "x86" }, { layout: { ...job.layout, app: -1 } }, { layout: null },
    { files: [] }, { files: [{ name: "other.ino", content: "" }] }, { files: [...job.files, { name: "CONFIG.H", content: "" }] },
    { files: [{ name: "sam.ino", content: "x".repeat(LIMITS.sketchBytes + 1) }] }
  ];
  for (const change of bad) assert.throws(() => validateJob({ ...job, ...change }), CompileFailure, JSON.stringify(change).slice(0, 80));
  assert.equal(validateJob(job).coreUrl, ESP32_URL);
  assert.equal(validateJob({ ...job, fqbn: "arduino:avr:uno", core: "arduino:avr", coreUrl: null, chip: "avr", layout: null }).layout, null);
  assert.deepEqual(Object.keys(ALLOWED_CORES), ["esp32:esp32", "arduino:avr", "rp2040:rp2040"]);
});

test("refuses images bigger than the server accepts", async () => {
  const w = fakeWorld({ hasCli: true, hasCore: true });
  const real = w.deps.run;
  w.deps.run = async (cmd, args, o) => { const r = await real(cmd, args, o); if (args[0] === "compile") w.files.set("/tmp/w1/out/sam.ino.bin", new Uint8Array(LIMITS.imageBytes + 1)); return r; };
  assert.match((await compileOne(job, w.deps)).log, /너무 커서/);
});

test("a compile that runs too long is stopped and reported", async () => {
  const w = fakeWorld({ hasCli: true, hasCore: true, compile: (options) => { assert.equal(options.timeoutMs, 8 * 60_000); return { code: null, stdout: "Compiling sketch...", stderr: "", timedOut: true }; } });
  const r = await compileOne(job, w.deps);
  assert.equal(r.ok, false);
  assert.match(r.log, /8분을 넘겨 멈췄어요/);
});

test("runCommand: no shell, a time limit that kills, and only the tail of long output", async () => {
  const slow = await runCommand(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { timeoutMs: 300 });
  assert.equal(slow.timedOut, true);
  assert.equal(slow.code, null);
  const loud = await runCommand(process.execPath, ["-e", "process.stdout.write('a'.repeat(300000) + 'END')"], { maxOutput: 1000 });
  assert.equal(loud.code, 0);
  assert.equal(loud.stdout.length, 1000);
  assert.ok(loud.stdout.endsWith("END") && loud.truncated);
  // 셸을 거치지 않으므로 ; 나 $( ) 는 글자 그대로 넘어간다
  const literal = await runCommand(process.execPath, ["-e", "console.log(process.argv[1])", "x; echo hacked $(whoami)"]);
  assert.equal(literal.stdout.trim(), "x; echo hacked $(whoami)");
  assert.equal((await runCommand("/no/such/arduino-cli", ["version"])).code, -1);
});

test("downloadFile hashes what it writes and stops at the size limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dl-"));
  const body = Buffer.from("pretend archive");
  const fetchImpl = async () => new Response(body, { status: 200 });
  assert.equal(await downloadFile("https://x/y", join(dir, "a"), { fetchImpl }), createHash("sha256").update(body).digest("hex"));
  assert.deepEqual(readFileSync(join(dir, "a")), body);
  await assert.rejects(downloadFile("https://x/y", join(dir, "b"), { fetchImpl, maxBytes: 4 }), /너무 커서/);
  await assert.rejects(downloadFile("https://x/y", join(dir, "c"), { fetchImpl: async () => new Response("no", { status: 403 }) }), /403/);
});

test("extracts with the operating system's own tar; on Windows the System32 one, never a PATH lookup", () => {
  assert.deepEqual(extractCommand("/a.tar.gz", "/d"), { cmd: "tar", args: ["-xzf", "/a.tar.gz", "-C", "/d"] });
  assert.deepEqual(extractCommand("C:\\a.zip", "C:\\d", { zip: true, platform: "win32", env: { SystemRoot: "C:\\Windows" } }).args, ["-xf", "C:\\a.zip", "-C", "C:\\d"]);
  assert.match(extractCommand("a", "b", { platform: "win32", env: { SystemRoot: "C:\\Windows" } }).cmd, /Windows.System32.tar\.exe$/);
});

test("real deps write only inside the temp folder and remove it afterwards", async () => {
  const home = mkdtempSync(join(tmpdir(), "arduino-home-"));
  const deps = realDeps({ arduinoDir: home, consent: async () => true });
  const cli = join(home, `arduino-cli-${ARDUINO_CLI_VERSION}`, "arduino-cli");
  let work = null;
  deps.exists = (p) => p === cli || existsSync(p);
  deps.missingCore = async () => []; // 코어는 가짜라 파일 확인을 건너뛴다(따로 본다: toolbox.test.mjs)
  deps.run = async (cmd, args) => {
    if (args[0] === "version") return { code: 0, stdout: ARDUINO_CLI_VERSION, stderr: "" };
    if (args[0] === "core") return { code: 0, stdout: coreListed, stderr: "" };
    work = args.at(-1).replace(/[\\/]sam$/, "");
    assert.deepEqual(readdirSync(args.at(-1)).sort(), ["config.h", "sam.ino"]);
    return { code: 1, stdout: "", stderr: "error: stop here" };
  };
  const r = await compileOne(job, deps);
  assert.match(r.log, /stop here/);
  assert.ok(work && work.startsWith(tmpdir()) && !existsSync(work));
  assert.match(readFileSync(join(home, "arduino-cli.yaml"), "utf8"), /enable_notification: false/);
});

test("arduino-cli config keeps every folder inside the app folder, quoting Windows paths safely", () => {
  const text = cliConfigText("C:\\Users\\it's me\\.config\\dalgrak-helper\\arduino");
  assert.match(text, /data: 'C:\\Users\\it''s me\\.config\\dalgrak-helper\\arduino.data'/);
  assert.match(text, /additional_urls: \[\]/);
});

test("asks once, remembers the answer, and explains when it cannot ask", async () => {
  let stored;
  let asked = 0;
  const said = [];
  const consent = makeConsent({ read: () => stored, write: (v) => { stored = v; }, ask: async (q) => { asked++; assert.equal(q, CONSENT_QUESTION); return true; }, interactive: () => true });
  assert.equal(await consent(async (t) => said.push(t)), true);
  assert.equal(await consent(), true);
  assert.equal(asked, 1);
  assert.equal(stored, "on");
  assert.match(said[0], /연결 앱 창에서/);
  assert.match(CONSENT_QUESTION, /펌웨어를 만들려면 도구를 내려받아야 해요.*받을까요/);
  stored = undefined;
  const no = makeConsent({ read: () => stored, write: (v) => { stored = v; }, ask: async () => false, interactive: () => true });
  assert.equal(await no(), false);
  assert.equal(stored, "off");
  const headless = makeConsent({ read: () => undefined, write: () => assert.fail("기억하지 않는다"), ask: () => assert.fail("묻지 않는다"), interactive: () => false });
  await assert.rejects(headless(), /compile on/);
  const silent = makeConsent({ read: () => undefined, write: () => assert.fail("기억하지 않는다"), ask: async () => null, interactive: () => true });
  await assert.rejects(silent(), /대답이 없어서/);
});

test("compile loop: takes a job, reports progress and the result, and stops on an old server", async () => {
  const w = fakeWorld({ hasCli: true, hasCore: true });
  const posts = [];
  const stop = new AbortController();
  let polls = 0;
  const api = {
    post: async (path, body) => {
      posts.push([path, body]);
      if (path === "/api/helper/compile/next") {
        polls++;
        if (polls === 1) return Response.json({ job });
        stop.abort();
        return Response.json({ job: null });
      }
      return Response.json({ ok: true });
    }
  };
  await compileLoop(api, w.deps, { signal: stop.signal });
  assert.deepEqual(posts[0], ["/api/helper/compile/next", { wait: true, arduinoCli: "1.6.0" }]);
  const status = posts.filter(([p, b]) => p === `/api/helper/compile/${job.id}` && b.status);
  assert.ok(status.length >= 1 && status.every(([, b]) => b.status.length === 1 && b.status[0].length <= 200));
  const result = posts.find(([, b]) => b.result)[1].result;
  assert.equal(result.ok, true);
  assert.equal(result.images.length, 4);
  const lines = [];
  await compileLoop({ post: async () => new Response("", { status: 404 }) }, w.deps, { log: (t) => lines.push(t) });
  assert.match(lines[0], /아직 펌웨어 만들기를 지원하지 않아요/);
});

test("compile loop backs off on network errors and ends when stopped", async () => {
  const stop = new AbortController();
  let tries = 0;
  const w = fakeWorld();
  await compileLoop({ post: async () => { tries++; if (tries === 3) stop.abort(); throw new Error("offline"); } }, w.deps, { signal: stop.signal, backoffMs: 1 });
  assert.equal(tries, 3);
});

test("coreVersion: installs that exact version, re-installs when a different one is there, and leaves a match alone", async () => {
  const pinned = { ...job, coreVersion: "3.3.13" };
  const fresh = fakeWorld({ hasCli: true });
  assert.equal((await compileOne(pinned, fresh.deps)).ok, true);
  assert.deepEqual(fresh.calls.find((c) => c[2] === "install").slice(1, 4), ["core", "install", "esp32:esp32@3.3.13"]);
  const other = fakeWorld({ hasCli: true, hasCore: true, installedVersion: "3.3.8" });
  assert.equal((await compileOne(pinned, other.deps)).ok, true);
  assert.deepEqual(other.calls.find((c) => c[2] === "install").slice(1, 4), ["core", "install", "esp32:esp32@3.3.13"]);
  assert.ok(other.said.some((t) => /3\.3\.13 버전에 맞춰져 있어요.*3\.3\.8 버전이라 3\.3\.13 버전으로 바꿔 설치해요/.test(t)));
  const same = fakeWorld({ hasCli: true, hasCore: true, installedVersion: "3.3.13" });
  await compileOne(pinned, same.deps);
  assert.ok(!same.calls.some((c) => c[2] === "install" || c[0] === "consent"));
  // 버전이 없는 요청(옛 서버, AI가 폴더만 알려 준 때)도 이 앱에 적힌 버전으로 맞춘다: 두 길이 서로 다른 버전을 번갈아 깔지 않게
  const any = fakeWorld({ hasCli: true, hasCore: true, installedVersion: "3.3.8" });
  await compileOne({ ...job, coreVersion: null }, any.deps);
  assert.deepEqual(any.calls.find((c) => c[2] === "install").slice(1, 4), ["core", "install", "esp32:esp32@3.3.13"]);
  const latest = fakeWorld({ hasCli: true });
  await compileOne(job, latest.deps);
  assert.deepEqual(latest.calls.find((c) => c[2] === "install").slice(1, 4), ["core", "install", "esp32:esp32@3.3.13"]);
  for (const v of ["latest", "3.3", "3.3.13-rc1", "3.3.13 --foo", "../3.3.1", 3.3, "", "1.2.3.4"]) assert.throws(() => validateJob({ ...job, coreVersion: v }), CompileFailure, String(v));
  assert.equal(validateJob(pinned).coreVersion, "3.3.13");
});

test("sends a progress line every few minutes during a long core install, and stops after", async () => {
  const w = fakeWorld({ hasCli: true, installDelayMs: 120 });
  w.deps.heartbeatMs = 25;
  const r = await compileOne({ ...job, coreVersion: "3.3.13" }, w.deps);
  assert.equal(r.ok, true);
  const beats = w.said.filter((t) => /보드 지원 파일을 설치하고 있어요\. 10~30분 걸릴 수 있어요 \(\d+분 지남\)/.test(t));
  assert.ok(beats.length >= 2, String(beats.length));
  const count = w.said.length;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(w.said.length, count);
});

test("work that finishes quickly sends no progress line", async () => {
  const said = [];
  await withHeartbeat({ say: async (t) => said.push(t) }, () => "x", Promise.resolve(1));
  assert.deepEqual(said, []);
});

test("coreInstalled reads both JSON shapes", () => {
  assert.equal(coreInstalled(coreListed, "esp32:esp32"), true);
  assert.equal(coreInstalled("[{\"id\":\"arduino:avr\",\"installed_version\":\"1.8.6\"}]", "esp32:esp32"), false);
  assert.equal(coreInstalled("not json", "esp32:esp32"), false);
  assert.equal(installedCoreVersion("[{\"ID\":\"esp32:esp32\",\"Installed\":\"3.3.8\"}]", "esp32:esp32"), "3.3.8");
  assert.deepEqual(collectImages({ ...job, chip: "avr", layout: null }, ["/o/sam.ino.hex", "/o/sam.ino.elf"], null), [{ file: "/o/sam.ino.hex", name: "sam.ino.hex", offset: 0 }]);
});
