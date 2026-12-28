import { spawn } from "node:child_process";
import { withLock } from "./locks.mjs";
import { TOOL_TROUBLE_TEXT, plainPath, toolTrouble } from "./toolhome.mjs";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { session, yieldPort } from "./session.mjs";
import { PINNED_CORES, installingTools, lockFile, missingCoreFiles, missingCoreHeader, usingTools } from "./toolbox.mjs";

// 펌웨어 컴파일. 달그락 대장간 화면에서 "펌웨어 만들기"를 누르면, 이 컴퓨터의 연결 앱이
// arduino-cli로 컴파일해 결과 파일(바이너리)을 서버 우체통으로 돌려준다. 서버는 그 파일을
// 그 사람의 브라우저로 한 번 넘기고 지운다(서버는 컴파일하지 않는다).
//
// 이 컴퓨터에서 하는 일 (README·SECURITY.md에도 적었다)
//   - arduino-cli(Arduino 공식 도구)를 처음 한 번 내려받는다. 버전을 고정하고, 앱에 적힌 SHA-256과
//     Arduino가 공개한 체크섬 파일을 둘 다 대조해 하나라도 다르면 실행하지 않는다.
//   - 보드 지원 파일(코어)을 처음 한 번 설치한다. 허용 목록에 있는 코어와 주소만 받는다.
//   - 서버가 준 소스를 임시 폴더에만 쓰고 컴파일한 뒤 임시 폴더를 지운다.
//   - 도구와 코어는 이 앱의 폴더(~/.config/dalgrak-helper/arduino)에만 둔다. 시스템 PATH와
//     원래 깔려 있던 Arduino IDE 설정은 건드리지 않는다.
//
// 바깥 세계(명령 실행, 내려받기, 파일)는 모두 deps로 받는다. 테스트는 가짜를, 앱은 realDeps()를 넣는다.

// ─── 고정 버전과 지문 ───────────────────────────────────────────────

export const ARDUINO_CLI_VERSION = "1.6.0";
const DOWNLOAD_BASE = "https://downloads.arduino.cc/arduino-cli";
/** Arduino가 릴리스마다 공개하는 체크섬 파일. GitHub 릴리스의 같은 이름 파일과 내용이 같다 */
export const CHECKSUMS_URL = `${DOWNLOAD_BASE}/${ARDUINO_CLI_VERSION}-checksums.txt`;
/**
 * arduino-cli 1.6.0의 SHA-256. 출처: https://downloads.arduino.cc/arduino-cli/1.6.0-checksums.txt
 * (https://github.com/arduino/arduino-cli/releases/tag/v1.6.0 의 1.6.0-checksums.txt와 같음, 2026-12-01 확인).
 * 버전을 올릴 때는 이 표와 ARDUINO_CLI_VERSION, SECURITY.md를 함께 바꾼다.
 */
export const ARDUINO_CLI_SHA256 = Object.freeze({
  "arduino-cli_1.6.0_Linux_32bit.tar.gz": "eacd2d420f902cc5d0d779d033b38fd654de099d9b23c09246958a6ba40ef016",
  "arduino-cli_1.6.0_Linux_64bit.tar.gz": "321ee249f44c78053234fec0f36101092bc6021bf24939e15e0cc2449c5ed250",
  "arduino-cli_1.6.0_Linux_ARM64.tar.gz": "2ed4e1436bb3be1265966af8eba95dd25e28f3a9f92d0a58d371ed14dbaf550f",
  "arduino-cli_1.6.0_Windows_32bit.zip": "ce3681599b02a2c917a44a9a7caf2e4e87919ba38438b3c46ee1499f6771468a",
  "arduino-cli_1.6.0_Windows_64bit.zip": "2769b9b282ce597db9679d8ec14d726d57004ca4205ef4d7a795bf36b6cdc9d8",
  "arduino-cli_1.6.0_Windows_ARM64.zip": "ac31be09fcb5ca34af5450ba5a3106ea23394561d6a187cb9f4074756d18b0c6",
  "arduino-cli_1.6.0_macOS_64bit.tar.gz": "af6a30cf5f57cc076b45fe55c6fd389440156f70706e7f8d3302a11a9fe32913",
  "arduino-cli_1.6.0_macOS_ARM64.tar.gz": "dc70f037fcbc8e7add892282bed5bab5eac317ff00bf0dd2f21e4a8e1d338a1c"
});

/**
 * 설치해도 되는 보드 지원 파일(코어)과 그 보드 매니저 주소. 서버가 뚫려도 이 밖의 코어나 주소는 받지 않는다
 * (코어에는 컴파일러가 들어 있어서, 아무 주소나 받으면 아무 프로그램이나 실행될 수 있다).
 * null = Arduino 기본 목록(서명 확인됨)에 있는 코어.
 */
export const ALLOWED_CORES = Object.freeze({
  "esp32:esp32": "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
  "arduino:avr": null,
  "rp2040:rp2040": "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json"
});

export const LIMITS = Object.freeze({
  files: 40,
  sketchBytes: 400_000, // 서버의 MAX_SKETCH_BYTES와 같다
  imageBytes: 4 * 1024 * 1024, // 서버: 파일당 4MB
  totalImageBytes: 6 * 1024 * 1024, // 서버: 합 6MB
  logChars: 20_000, // 서버가 남기는 길이
  outputBytes: 1024 * 1024, // 명령 하나의 출력은 끝부분 1MB만 붙든다
  cliDownloadBytes: 100 * 1024 * 1024
});

export const TIMEOUTS = Object.freeze({
  version: 30_000,
  coreList: 60_000,
  updateIndex: 5 * 60_000,
  coreInstall: 40 * 60_000,
  compile: 8 * 60_000,
  download: 10 * 60_000
});

// ─── 운영체제별 파일 ─────────────────────────────────────────────────

/** 이 컴퓨터에 맞는 arduino-cli 파일. 공식 이름 규칙: arduino-cli_<버전>_<OS>_<CPU>.<tar.gz|zip> */
export function arduinoCliAsset(platform, arch, version = ARDUINO_CLI_VERSION) {
  const os = platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : null;
  if (!os) throw new CompileFailure(`이 운영체제(${platform})에서는 아직 펌웨어를 만들 수 없어요.`);
  const bits = arch === "arm64" ? "ARM64" : arch === "x64" ? "64bit" : arch === "ia32" && os !== "macOS" ? "32bit" : null;
  if (!bits) throw new CompileFailure(`이 컴퓨터의 CPU(${arch})에서는 아직 펌웨어를 만들 수 없어요.`);
  const ext = os === "Windows" ? "zip" : "tar.gz";
  const name = `arduino-cli_${version}_${os}_${bits}.${ext}`;
  return { name, url: `${DOWNLOAD_BASE}/${name}`, binary: os === "Windows" ? "arduino-cli.exe" : "arduino-cli", zip: ext === "zip" };
}

/** 체크섬 파일("<sha256>  <파일 이름>" 줄들)에서 한 파일의 지문을 찾는다 */
export function checksumFor(text, name) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(\S+)$/i);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

/** 사람에게 보여 줄 실패. 이 글은 화면에 그대로 간다 */
export class CompileFailure extends Error {
  constructor(message, code = "compile_failed") { super(message); this.code = code; }
}

// ─── 서버가 준 일 검사 ──────────────────────────────────────────────

const PART = "[A-Za-z0-9][A-Za-z0-9_.-]*";
const FQBN = new RegExp(`^${PART}:${PART}:${PART}(?::${PART}=${PART}(?:,${PART}=${PART})*)?$`);
const CORE = new RegExp(`^${PART}:${PART}$`);
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;
const SKETCH_EXT = /\.(ino|h|hpp|c|cpp)$/i;
const ESP_CHIPS = new Set(["esp32", "esp32s3", "esp32c3"]);
const CHIPS = new Set([...ESP_CHIPS, "avr", "rp2040"]);

/** 파일 이름에 경로 조각(.., 절대 경로, / \ :)이 없고, 스케치 파일 확장자인가 */
export function safeFileName(name) {
  return typeof name === "string" && FILE_NAME.test(name) && !name.includes("..") && SKETCH_EXT.test(name) && !isAbsolute(name);
}

/** 서버가 준 일을 검사해 쓸 값만 돌려준다. 하나라도 이상하면 CompileFailure */
export function validateJob(job) {
  const bad = (what) => { throw new CompileFailure(`서버가 보낸 컴파일 요청이 이상해서 멈췄어요(${what}). 연결 앱과 달그락 대장간을 최신으로 해 주세요.`, "invalid_job"); };
  if (!job || typeof job !== "object") bad("모양");
  if (typeof job.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(job.id)) bad("id");
  if (typeof job.fqbn !== "string" || job.fqbn.length > 200 || !FQBN.test(job.fqbn)) bad("보드 이름");
  if (typeof job.core !== "string" || !CORE.test(job.core)) bad("코어 이름");
  if (!job.fqbn.startsWith(`${job.core}:`)) bad("보드와 코어가 맞지 않음");
  if (!Object.hasOwn(ALLOWED_CORES, job.core)) throw new CompileFailure(`이 보드 지원 파일(${job.core})은 연결 앱이 아직 설치하지 않아요.`, "core_not_allowed");
  const coreUrl = job.coreUrl ?? null;
  if (coreUrl !== ALLOWED_CORES[job.core]) bad("보드 매니저 주소");
  const coreVersion = job.coreVersion ?? null;
  if (coreVersion !== null && (typeof coreVersion !== "string" || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(coreVersion))) bad("코어 버전");
  if (!CHIPS.has(job.chip)) bad("칩 종류");
  if (typeof job.sketchName !== "string" || !/^[A-Za-z0-9_]{1,63}$/.test(job.sketchName)) bad("스케치 이름");
  let layout = null;
  if (ESP_CHIPS.has(job.chip)) {
    const l = job.layout;
    const offsetOk = (n) => Number.isInteger(n) && n >= 0 && n <= 0x1000000;
    if (!l || !["bootloader", "partitions", "bootApp0", "app"].every((k) => offsetOk(l[k]))) bad("플래시 주소");
    layout = { bootloader: l.bootloader, partitions: l.partitions, bootApp0: l.bootApp0, app: l.app };
  }
  if (!Array.isArray(job.files) || !job.files.length || job.files.length > LIMITS.files) bad("파일 개수");
  const seen = new Set();
  let bytes = 0;
  for (const f of job.files) {
    if (!f || typeof f.content !== "string") bad("파일 내용");
    if (!safeFileName(f.name)) throw new CompileFailure(`이상한 파일 이름이라 쓰지 않았어요: ${String(f?.name).slice(0, 80)}`, "bad_file_name");
    const lower = f.name.toLowerCase();
    if (seen.has(lower)) bad("같은 이름의 파일");
    seen.add(lower);
    bytes += Buffer.byteLength(f.content);
  }
  if (bytes > LIMITS.sketchBytes) bad("소스가 너무 큼");
  if (!seen.has(`${job.sketchName.toLowerCase()}.ino`)) bad("주 .ino 파일이 없음");
  return { id: job.id, fqbn: job.fqbn, core: job.core, coreUrl, coreVersion, chip: job.chip, layout, sketchName: job.sketchName, files: job.files.map((f) => ({ name: f.name, content: f.content })) };
}

// ─── arduino-cli 준비 ───────────────────────────────────────────────

/** arduino-cli를 부를 때 늘 붙이는 인자: 이 앱 전용 설정 파일 */
const base = (deps) => ["--config-file", deps.cliConfig];

/** 이 앱 전용 arduino-cli 설정. 데이터·내려받기·라이브러리 폴더를 모두 앱 폴더 안으로 둔다 */
export function cliConfigText(arduinoDir) {
  const q = (p) => `'${String(p).replace(/'/g, "''")}'`;
  return [
    "directories:",
    `  data: ${q(join(arduinoDir, "data"))}`,
    `  downloads: ${q(join(arduinoDir, "staging"))}`,
    `  user: ${q(join(arduinoDir, "user"))}`,
    "updater:",
    "  enable_notification: false",
    "board_manager:",
    "  additional_urls: []",
    ""
  ].join("\n");
}

const tail = (r) => (r.stderr || r.stdout || "").trim().slice(-300);

/**
 * arduino-cli가 준비돼 있게 한다. 없으면 허락을 받고 내려받아 지문을 확인한다.
 * deps: run, download(url, file) → sha256, fetchText(url), extract(archive, dir, {zip}), exists, mkdir, rm, rename, chmod,
 *       platform, arch, arduinoDir, cliConfig, writeText, consent(say) → boolean (허락 안 받을 상황이면 CompileFailure를 던져도 된다), say(text)
 */
export const ensureArduinoCli = (deps) => withLock(`arduino:${deps.arduinoDir}`, () => prepareCli(deps), { onWait: () => { void Promise.resolve(deps.say("다른 일이 펌웨어 도구를 준비하고 있어 기다려요.")).catch(() => {}); } });
async function prepareCli(deps) {
  const asset = arduinoCliAsset(deps.platform, deps.arch);
  const dir = join(deps.arduinoDir, `arduino-cli-${ARDUINO_CLI_VERSION}`);
  const cli = join(dir, asset.binary);
  await deps.mkdir(deps.arduinoDir);
  // 같은 글이면 다시 쓰지 않는다: 쓰는 찰나에 다른 쪽의 arduino-cli가 읽으면 빈 설정으로 돈다
  const config = cliConfigText(deps.arduinoDir);
  if ((await deps.readText?.(deps.cliConfig)) !== config) await deps.writeText(deps.cliConfig, config);
  if (deps.exists(cli)) {
    const v = await deps.run(cli, ["version", ...base(deps)], { timeoutMs: TIMEOUTS.version });
    if (v.code === 0 && v.stdout.includes(ARDUINO_CLI_VERSION)) return cli;
  }
  if (!(await deps.consent(deps.say))) throw new CompileFailure("이 컴퓨터에서 펌웨어 만들기 도구 내려받기를 허락하지 않으셨어요. 쓰려면 연결 앱 창에서 'dalgrak-helper compile on'을 실행하고 다시 눌러 주세요.", "consent_denied");
  const expected = ARDUINO_CLI_SHA256[asset.name];
  if (!expected) throw new CompileFailure(`이 컴퓨터용 arduino-cli(${asset.name})의 지문이 앱에 없어 내려받지 않았어요.`, "no_checksum");
  return installingTools(deps, async (waited) => {
  if (waited && deps.exists(cli)) return cli; // 기다리는 동안 다른 쪽이 받아 두었다
  await deps.say(`펌웨어를 만들 도구(arduino-cli ${ARDUINO_CLI_VERSION}, 약 20MB)가 없어서 처음 한 번 내려받고 있어요. 1~2분 걸려요.`);
  // 1) Arduino가 공개한 체크섬 파일이 앱에 적힌 값과 같아야 한다
  let published;
  try { published = checksumFor(await deps.fetchText(CHECKSUMS_URL), asset.name); }
  catch (error) { throw new CompileFailure(`Arduino의 체크섬 파일을 받지 못해 도구를 내려받지 않았어요: ${error?.message ?? error}`, "checksum_unavailable"); }
  if (published !== expected) throw new CompileFailure("Arduino가 공개한 체크섬과 앱에 적힌 값이 달라서 도구를 내려받지 않았어요. 연결 앱을 최신으로 해 주세요.", "checksum_mismatch");
  // 2) 내려받은 파일의 SHA-256이 같아야 풀고 실행한다
  const staging = join(deps.arduinoDir, "download");
  await deps.rm(staging);
  await deps.mkdir(staging);
  const archive = join(staging, asset.name);
  try {
    const actual = await withHeartbeat(deps, (m) => `펌웨어를 만들 도구를 내려받고 있어요 (${m}분 지남).`, deps.download(asset.url, archive));
    if (actual !== expected) throw new CompileFailure("내려받은 arduino-cli의 지문(SHA-256)이 Arduino가 공개한 값과 달라서 실행하지 않고 지웠어요. 인터넷 연결을 확인하고 다시 눌러 주세요.", "checksum_mismatch");
    const unpacked = join(staging, "unpacked");
    await deps.mkdir(unpacked);
    await deps.extract(archive, unpacked, { zip: asset.zip });
    if (!deps.exists(join(unpacked, asset.binary))) throw new CompileFailure("내려받은 파일 안에 arduino-cli가 없어요.", "cli_missing");
    await deps.rm(dir);
    await deps.mkdir(dir);
    await deps.rename(join(unpacked, asset.binary), cli);
    await deps.chmod(cli, 0o755);
  } finally {
    await deps.rm(staging);
  }
  const v = await deps.run(cli, ["version", ...base(deps)], { timeoutMs: TIMEOUTS.version });
  if (v.code !== 0) throw new CompileFailure(`arduino-cli를 내려받았지만 실행되지 않아요: ${tail(v)}`, "cli_broken");
  await deps.say("펌웨어를 만들 도구를 준비했어요.");
  return cli;
  });
}

/** `core list --format json`에서 그 코어의 설치된 버전. 없으면 null. 모양은 버전마다 조금 다르다(배열 또는 {platforms:[…]}) */
export function installedCoreVersion(stdout, core) {
  try {
    const parsed = JSON.parse(stdout || "null");
    const items = Array.isArray(parsed) ? parsed : parsed?.platforms ?? [];
    const found = items.find((p) => (p.id ?? p.ID) === core);
    const version = found?.installed_version ?? found?.installed ?? found?.Installed;
    return version ? String(version) : null;
  } catch { return null; }
}
export const coreInstalled = (stdout, core) => installedCoreVersion(stdout, core) !== null;

const urlArgs = (coreUrl) => (coreUrl ? ["--additional-urls", coreUrl] : []);
const CORE_SIZE = { "esp32:esp32": "ESP32는 약 1.3GB를 내려받고, 설치하면 4GB쯤 차지해요. 인터넷 속도에 따라 10~30분", "arduino:avr": "약 150MB, 몇 분", "rp2040:rp2040": "수백 MB, 5~15분" };

/**
 * 오래 걸리는 일을 하는 동안 몇 분마다 한 줄씩 소식을 보낸다. 서버는 마지막 소식 뒤 10분 조용하면 멈춘 것으로 본다.
 * text(분) → 보낼 글
 */
export async function withHeartbeat(deps, text, work) {
  const every = deps.heartbeatMs ?? 150_000;
  const started = Date.now();
  const timer = setInterval(() => { void Promise.resolve(deps.say(text(Math.max(1, Math.round((Date.now() - started) / 60_000))))).catch(() => {}); }, every);
  try { return await work; } finally { clearInterval(timer); }
}

/** 설치하는 동안의 소식: 얼마나 받았고 몇 분 지났는지. 받은 크기를 모르면 withHeartbeat와 같다 */
async function withInstallNews(deps, core, work) {
  if (!deps.stagedBytes) return withHeartbeat(deps, (m) => `보드 지원 파일을 설치하고 있어요. 10~30분 걸릴 수 있어요 (${m}분 지남).`, work);
  const total = core === "esp32:esp32" ? " / 약 1300MB" : "";
  const started = Date.now(); let before = -1; let busy = false;
  const timer = setInterval(async () => {
    if (busy) return; busy = true;
    try {
      const bytes = await deps.stagedBytes(); const mb = Math.round(bytes / 1e6);
      const minutes = Math.floor((Date.now() - started) / 60_000); const past = minutes ? `${minutes}분째` : "방금 시작";
      await deps.say(bytes > before ? `보드 도구를 내려받는 중 · ${mb}MB${total} · ${past}` : `보드 도구를 설치하는 중(푸는 중) · ${past}`);
      before = bytes;
    } catch { /* 소식일 뿐이다 */ } finally { busy = false; }
  }, deps.newsMs ?? 20_000);
  try { return await work; } finally { clearInterval(timer); }
}

/**
 * 보드 지원 파일(코어)이 온전히 설치돼 있게 한다. 새로 설치했으면 true.
 * 버전: job.coreVersion → 이 앱에 적힌 버전(PINNED_CORES) → 아무 버전. 화면의 올리기와 AI의 컴파일이 같은 버전을 쓴다.
 * 목록에는 있는데 파일이 빠졌으면(설치 중에 꺼짐, 백신) 지우고 다시 설치한다. repair: 파일이 있어 보여도 다시 설치
 */
export async function ensureCore(cli, job, deps, { repair = false } = {}) {
  const want = job.coreVersion ?? PINNED_CORES[job.core] ?? null;
  const look = async () => {
    const list = await deps.run(cli, ["core", "list", "--format", "json", ...urlArgs(job.coreUrl), ...base(deps)], { timeoutMs: TIMEOUTS.coreList });
    const installed = list.code === 0 ? installedCoreVersion(list.stdout, job.core) : null;
    const missing = installed ? (await deps.missingCore?.(job.core, installed)) ?? [] : [];
    return { installed, missing, ready: !!installed && (!want || installed === want) && !missing.length };
  };
  let now = await look();
  if (now.ready && !repair) return false;
  if (!(await deps.consent(deps.say))) throw new CompileFailure("보드 지원 파일 내려받기를 허락하지 않으셨어요. 쓰려면 'dalgrak-helper compile on'을 실행하고 다시 눌러 주세요.", "consent_denied");
  return installingTools(deps, async (waited) => {
    if (waited) { now = await look(); if (now.ready) return false; }
    const target = want ? `${job.core}@${want}` : job.core;
    const { installed } = now;
    const broken = !!installed && (repair || now.missing.length > 0);
    if (broken) {
      await deps.say(`보드 지원 파일(${job.core} ${installed})이 덜 깔려 있어서 다시 설치해요. 코드 문제가 아니에요.`);
      // 이 앱 전용 폴더다. 내려받아 둔 파일(staging)은 남겨서, 다시 받지 않아도 되는 것은 받지 않는다
      try { await deps.rm(join(deps.arduinoDir, "data", "packages", job.core.split(":")[0])); }
      catch (error) { throw new CompileFailure(`덜 깔린 보드 지원 파일을 지우지 못했어요(${error?.code ?? "사용 중"}). 연결 앱을 껐다 켠 뒤 다시 눌러 주세요.`, "core_repair_failed"); }
    }
    else if (installed) await deps.say(`이 펌웨어는 보드 지원 파일 ${job.core} ${want} 버전에 맞춰져 있어요. 지금 설치된 것은 ${installed} 버전이라 ${want} 버전으로 바꿔 설치해요(${CORE_SIZE[job.core] ?? "수백 MB, 몇 분"} 걸릴 수 있어요).`);
    else await deps.say(`보드 지원 파일(${target})이 없어서 처음 한 번 설치해요. 크기가 커요(${CORE_SIZE[job.core] ?? "수백 MB, 몇 분"} 걸려요). 연결 앱 창을 닫지 말고 기다려 주세요.`);
    const idx = await withHeartbeat(deps, (m) => `보드 목록을 받고 있어요 (${m}분 지남).`, deps.run(cli, ["core", "update-index", ...urlArgs(job.coreUrl), ...base(deps)], { timeoutMs: TIMEOUTS.updateIndex }));
    if (idx.code !== 0) throw new CompileFailure(`보드 목록을 받지 못했어요: ${tail(idx)}`, "index_failed");
    const inst = await withInstallNews(deps, job.core, deps.run(cli, ["core", "install", target, ...urlArgs(job.coreUrl), ...base(deps)], { timeoutMs: TIMEOUTS.coreInstall }));
    if (inst.code !== 0) throw new CompileFailure(inst.timedOut ? "보드 지원 파일 설치가 너무 오래 걸려 멈췄어요. 인터넷 연결을 확인하고 다시 눌러 주세요." : `보드 지원 파일을 설치하지 못했어요: ${tail(inst)}`, "core_install_failed");
    const left = want ? (await deps.missingCore?.(job.core, want)) ?? [] : [];
    if (left.length) throw new CompileFailure(`보드 지원 파일을 설치했는데 일부 파일이 없어요(${left.slice(0, 3).join(", ")}). 코드 문제가 아니에요. 백신이 파일을 지웠는지, 저장 공간이 5GB 넘게 남았는지 확인하고 다시 눌러 주세요.`, "core_incomplete");
    await deps.say("보드 지원 파일을 설치했어요. 다음부터는 바로 컴파일해요.");
    return true;
  });
}

/** 다시 설치는 연결 앱이 켜져 있는 동안 한 번만 한다(1GB가 넘는 일을 되풀이하지 않게) */
const repaired = new Set();
export const resetRepairs = () => repaired.clear();

/**
 * 코어를 갖추고 컴파일한다. 화면의 올리기와 AI의 작업대가 함께 쓰는 하나뿐인 길이다.
 * compile({ fresh }) → runCommand 결과. fresh면 남아 있던 빌드 폴더를 비우고 만든다.
 * 코어 쪽 파일을 못 찾았다는 오류면 한 번 비우고, 그래도 같으면 코어를 다시 설치해 한 번 더 한다.
 * 돌려주는 것: 결과 + coreHeader(끝내 못 찾은 코어 파일의 이름, 없으면 null)
 */
export async function compileWithCore(cli, job, deps, compile, { keepsBuild = false } = {}) {
  await ensureCore(cli, job, deps);
  const attempt = async (fresh) => {
    const r = await usingTools(deps, () => compile({ fresh }));
    return { ...r, coreHeader: job.core === "esp32:esp32" && r.code !== 0 && !r.timedOut ? missingCoreHeader(`${r.stdout}\n${r.stderr}`) : null };
  };
  let r = await attempt(false);
  if (r.coreHeader && keepsBuild) { await deps.say("남아 있던 빌드 파일을 비우고 다시 컴파일해요."); r = await attempt(true); }
  if (r.coreHeader && !repaired.has(deps.arduinoDir)) {
    repaired.add(deps.arduinoDir);
    await ensureCore(cli, job, deps, { repair: true });
    r = await attempt(true);
  }
  return r;
}
/** 다시 설치해도 코어의 파일을 못 찾을 때 사람에게 하는 말 */
export const coreHeaderText = (header) => `보드 지원 파일 쪽에서 ${header}를 찾지 못했어요. 코드 문제가 아니에요. 연결 앱을 껐다 켜고 다시 눌러 주세요. 또 그러면 백신이 연결 앱 폴더의 파일을 지우는지 확인해 주세요.`;

// ─── 결과 파일 ──────────────────────────────────────────────────────

/**
 * 컴파일 결과에서 올릴 파일을 고르고 주소를 붙인다.
 * ESP32 계열: 부트로더·파티션·boot_app0·앱 (Arduino IDE가 올리는 네 파일과 같은 배치).
 * 그 밖: .hex 또는 .uf2 하나 (브라우저 올리기는 아직 안 하지만 컴파일 확인용).
 */
export function collectImages(job, outFiles, bootApp0Path) {
  const name = job.sketchName;
  const pick = (suffix) => outFiles.find((f) => f.endsWith(`${name}.ino${suffix}`));
  if (ESP_CHIPS.has(job.chip) && job.layout) {
    const app = pick(".bin");
    const boot = pick(".bootloader.bin");
    const parts = pick(".partitions.bin");
    if (!app || !boot || !parts) throw new CompileFailure("컴파일은 됐는데 결과 파일(.bin)을 찾지 못했어요.", "no_output");
    return [
      { file: boot, name: `${name}.ino.bootloader.bin`, offset: job.layout.bootloader },
      { file: parts, name: `${name}.ino.partitions.bin`, offset: job.layout.partitions },
      ...(bootApp0Path ? [{ file: bootApp0Path, name: "boot_app0.bin", offset: job.layout.bootApp0 }] : []),
      { file: app, name: `${name}.ino.bin`, offset: job.layout.app }
    ];
  }
  const one = pick(".hex") ?? pick(".uf2");
  if (!one) throw new CompileFailure("컴파일은 됐는데 결과 파일을 찾지 못했어요.", "no_output");
  return [{ file: one, name: one.split(/[\\/]/).pop(), offset: 0 }];
}

/** boot_app0.bin: 빌드 폴더(코어 3.3.13 이후 복사해 둠) → 설치된 코어의 tools/partitions 순서로 찾는다 */
export async function findBootApp0(deps, buildDir, core) {
  const inBuild = join(buildDir, "boot_app0.bin");
  if (deps.exists(inBuild)) return inBuild;
  const [packager, arch] = core.split(":");
  const root = join(deps.arduinoDir, "data", "packages", packager, "hardware", arch);
  const versions = (await deps.listDir(root).catch(() => [])).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const v of versions) {
    const p = join(root, v, "tools", "partitions", "boot_app0.bin");
    if (deps.exists(p)) return p;
  }
  return null;
}

// ─── 컴파일 한 건 ───────────────────────────────────────────────────

const clip = (text) => (text.length > LIMITS.logChars ? `…(앞부분 생략)\n${text.slice(-LIMITS.logChars)}` : text);

/**
 * 컴파일 한 건. 돌려주는 것: 서버의 POST /api/helper/compile/<id> result 모양 { ok, log, images:[{name, offset, base64}] }
 * 임시 폴더는 성공·실패와 상관없이 지운다.
 */
export async function compileOne(rawJob, deps) {
  let work = null;
  try {
    if (deps.disabled?.()) throw new CompileFailure("이 컴퓨터의 연결 앱에서 펌웨어 만들기를 꺼 두셨어요. 켜려면 연결 앱 창에서 'dalgrak-helper compile on'을 실행해 주세요.", "disabled");
    const job = validateJob(rawJob);
    const cli = await ensureArduinoCli(deps);
    await deps.say("펌웨어를 보드가 알아듣는 파일로 바꾸고 있어요(컴파일). 처음에는 몇 분 걸릴 수 있어요.");
    work = await deps.mkdtemp();
    const sketchDir = join(work, job.sketchName);
    await deps.mkdir(sketchDir);
    for (const f of job.files) {
      const target = resolve(sketchDir, f.name);
      if (!target.startsWith(resolve(sketchDir) + sep)) throw new CompileFailure(`이상한 파일 이름이라 쓰지 않았어요: ${f.name}`, "bad_file_name");
      await deps.writeText(target, f.content);
    }
    const out = join(work, "out");
    const build = join(work, "build");
    // 라이브러리는 자동으로 설치하지 않는다(이름이 같은 다른 라이브러리를 잘못 받을 수 있어서). 없으면 오류를 그대로 돌려준다.
    const r = await compileWithCore(cli, job, deps, () => withHeartbeat(deps, (m) => `컴파일하고 있어요 (${m}분 지남).`, deps.run(cli, ["compile", `--fqbn=${job.fqbn}`, "--build-path", build, "--output-dir", out, ...urlArgs(job.coreUrl), ...base(deps), sketchDir], { timeoutMs: TIMEOUTS.compile, cwd: work })));
    const log = clip(`${r.stdout}\n${r.stderr}`.trim());
    if (r.timedOut) return { ok: false, log: clip(`error: 컴파일이 ${TIMEOUTS.compile / 60_000}분을 넘겨 멈췄어요.\n${log}`), images: [] };
    if (r.coreHeader) return { ok: false, log: clip(`error: ${coreHeaderText(r.coreHeader)}\n${log}`), images: [] };
    if (r.code !== 0) return { ok: false, log: toolTrouble(log) ? clip(`error: ${TOOL_TROUBLE_TEXT}\n${log}`) : log, images: [] };
    const bootApp0 = ESP_CHIPS.has(job.chip) ? await findBootApp0(deps, build, job.core) : null;
    if (ESP_CHIPS.has(job.chip) && !bootApp0) await deps.say("boot_app0.bin을 찾지 못해 빼고 올려요. 처음 올리는 보드면 괜찮아요.");
    const images = collectImages(job, await deps.listDir(out).then((names) => names.map((n) => join(out, n))), bootApp0);
    const encoded = [];
    let total = 0;
    for (const img of images) {
      const data = await deps.readBytes(img.file);
      total += data.byteLength;
      if (data.byteLength > LIMITS.imageBytes || total > LIMITS.totalImageBytes) throw new CompileFailure(`결과 파일이 너무 커서(${Math.round(total / 1024)}KB) 올릴 수 없어요. 달그락 대장간은 파일 하나 4MB, 모두 합쳐 6MB까지 받아요.`, "too_large");
      encoded.push({ name: img.name, offset: img.offset, base64: Buffer.from(data).toString("base64") });
    }
    return { ok: true, log, images: encoded };
  } catch (error) {
    return { ok: false, log: `error: ${error instanceof CompileFailure ? error.message : `연결 앱에서 예상하지 못한 문제가 났어요: ${error?.message ?? error}`}`, images: [] };
  } finally {
    if (work) await deps.rm(work).catch(() => {});
  }
}

// ─── 서버와 주고받기 ────────────────────────────────────────────────

const sleep = (ms, signal) => new Promise((resolve) => { const t = setTimeout(resolve, ms); signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true }); });

/**
 * 연결 앱이 켜져 있는 동안 도는 컴파일 고리. 대화 고리(/api/helper/poll)와 나란히 따로 돈다.
 * api.post(path, body, {signal}) → Response (연결 앱의 OAuth 토큰을 붙여 서버에 보낸다)
 */
export async function compileLoop(api, deps, { signal, log = () => {}, backoffMs = 1000, onBusy = () => {} } = {}) {
  let failures = 0;
  let named = true; // 이름표를 서버가 거절하면(옛 서버로 돌아감) 그 뒤로는 싣지 않는다
  while (!signal?.aborted) {
    onBusy(false);
    let job = null;
    try {
      // 이름표(device): 두 대가 켜져 있으면 서버가 맡은 컴퓨터에만 일을 준다. 서버가 받을 줄 알 때만 싣는다
      const device = named && session.features.includes("compile_device") ? session.device : null;
      const response = await api.post("/api/helper/compile/next", { ...(device ? { device } : {}), wait: true, arduinoCli: deps.exists(join(deps.arduinoDir, `arduino-cli-${ARDUINO_CLI_VERSION}`, arduinoCliAsset(deps.platform, deps.arch).binary)) ? ARDUINO_CLI_VERSION : null }, { signal });
      if (response.status === 404) { log("이 달그락 대장간 서버는 아직 펌웨어 만들기를 지원하지 않아요. 대화는 그대로 돼요."); return; }
      if (response.status === 400 && device) { named = false; continue; }
      if (!response.ok) throw new Error(`compile/next ${response.status}`);
      const answer = await response.json();
      yieldPort(answer?.portBusyMs ?? 0); // 화면이 보드를 쓰려고 한다: 작업대가 쥔 포트를 놓는다
      job = answer?.job ?? null;
      failures = 0;
    } catch (error) {
      if (signal?.aborted) return;
      if (error?.code === "signed_out") { log("펌웨어 만들기: 달그락 대장간에 다시 로그인해야 해요."); return; }
      failures++;
      await sleep(Math.min(60_000, backoffMs * 2 ** Math.min(failures, 6)), signal);
      continue;
    }
    if (!job) continue;
    const id = typeof job.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(job.id) ? job.id : null;
    if (!id) { log("펌웨어 만들기: 서버가 보낸 요청이 이상해서 건너뛰었어요."); continue; }
    onBusy(true); // 만들고 결과를 보낼 때까지. 그동안에는 새 버전으로 바꾸지 않는다
    log("펌웨어 만들기 요청이 왔어요.");
    const say = async (text) => { log(text); await api.post(`/api/helper/compile/${id}`, { status: [String(text).slice(0, 200)] }).catch(() => {}); };
    const result = await compileOne(job, { ...deps, say });
    log(result.ok ? `펌웨어를 만들었어요 (파일 ${result.images.length}개).` : "펌웨어를 만들지 못했어요. 화면에 이유를 보냈어요.");
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await api.post(`/api/helper/compile/${id}`, { result }).catch(() => null);
      if (response && (response.ok || response.status < 500)) {
        if (!response.ok) log(`펌웨어 결과를 달그락 대장간이 받지 않았어요 (${response.status}). 화면에서 다시 눌러 주세요.`);
        break;
      }
      await sleep(1000 * 2 ** attempt, signal);
    }
  }
}

// ─── 진짜 바깥 세계 ─────────────────────────────────────────────────

/**
 * 명령 하나를 실행한다. 셸을 거치지 않고(인자 배열 그대로) 실행하고, 시간이 넘으면 끝내며,
 * 출력은 끝부분 maxOutput 바이트만 붙든다.
 */
export function runCommand(cmd, args, { timeoutMs = 60_000, cwd, env = process.env, maxOutput = LIMITS.outputBytes } = {}) {
  return new Promise((resolvePromise) => {
    let child;
    try { child = spawn(cmd, args, { shell: false, windowsHide: true, cwd, env, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (error) { resolvePromise({ code: -1, stdout: "", stderr: String(error?.message ?? error), timedOut: false }); return; }
    const keep = { stdout: [], stderr: [] };
    const size = { stdout: 0, stderr: 0 };
    let truncated = false;
    const collect = (which) => (chunk) => {
      keep[which].push(chunk); size[which] += chunk.length;
      while (size[which] > maxOutput && keep[which].length > 1) { size[which] -= keep[which].shift().length; truncated = true; }
      if (size[which] > maxOutput) { const c = keep[which][0]; keep[which][0] = c.subarray(c.length - maxOutput); size[which] = maxOutput; truncated = true; }
    };
    child.stdout.on("data", collect("stdout"));
    child.stderr.on("data", collect("stderr"));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    const finish = (code, extra = "") => {
      clearTimeout(timer);
      const text = (which) => Buffer.concat(keep[which]).toString("utf8");
      resolvePromise({ code: timedOut ? null : code, stdout: text("stdout"), stderr: text("stderr") + extra, timedOut, truncated });
    };
    child.on("error", (error) => finish(-1, `\n${error.message}`));
    child.on("close", (code) => finish(code));
  });
}

/** 내려받아 파일로 쓰면서 SHA-256을 잰다. 크기 제한을 넘으면 멈춘다 */
export async function downloadFile(url, file, { maxBytes = LIMITS.cliDownloadBytes, timeoutMs = TIMEOUTS.download, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) throw new CompileFailure(`도구를 내려받지 못했어요 (${response.status}).`, "download_failed");
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > maxBytes) throw new CompileFailure("내려받을 파일이 예상보다 너무 커서 멈췄어요.", "download_too_large");
  const hash = createHash("sha256");
  let seen = 0;
  const source = Readable.fromWeb(response.body);
  source.on("data", (chunk) => {
    seen += chunk.length; hash.update(chunk);
    if (seen > maxBytes) source.destroy(new CompileFailure("내려받을 파일이 예상보다 너무 커서 멈췄어요.", "download_too_large"));
  });
  await pipeline(source, createWriteStream(file, { mode: 0o600 }));
  return hash.digest("hex");
}

async function fetchText(url, { maxBytes = 256 * 1024, timeoutMs = 60_000 } = {}) {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${response.status}`);
  const text = await response.text();
  if (text.length > maxBytes) throw new Error("too large");
  return text;
}

/** tar.gz와 zip을 운영체제에 들어 있는 tar로 푼다 (윈도 10 이후에는 System32\tar.exe가 zip도 푼다) */
export function extractCommand(archive, dir, { zip = false, platform = process.platform, env = process.env } = {}) {
  if (platform === "win32") return { cmd: join(env.SystemRoot || env.windir || "C:\\Windows", "System32", "tar.exe"), args: ["-xf", archive, "-C", dir] };
  return { cmd: "tar", args: [zip ? "-xf" : "-xzf", archive, "-C", dir] };
}

async function folderBytes(dir) {
  let sum = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) sum += await folderBytes(p);
    else sum += (await stat(p).catch(() => ({ size: 0 }))).size;
  }
  return sum;
}

/** 앱이 실제로 쓰는 deps. arduinoDir: 이 앱 전용 폴더(도구·코어·설정) */
export function realDeps({ arduinoDir, consent, log = () => {} }) {
  const env = { ...process.env, ARDUINO_UPDATER_ENABLE_NOTIFICATION: "false" };
  for (const k of Object.keys(env)) if (/^ARDUINO_(DIRECTORIES|BOARD_MANAGER|CONFIG_FILE|LIBRARY|NETWORK)/.test(k)) delete env[k];
  // 컴파일러와 올리는 도구는 임시 폴더에도 파일을 만든다. 윈도 사용자 이름이 한글이면 그 폴더도 못 쓰므로 도구 폴더 안으로 돌린다
  const temp = process.platform === "win32" && !plainPath(tmpdir()) ? join(arduinoDir, "t") : null;
  if (temp) { env.TEMP = env.TMP = temp; try { mkdirSync(temp, { recursive: true }); } catch { /* 폴더를 못 만들면 명령이 이유를 말한다 */ } }
  const buildRoot = join(arduinoDir, "b");
  return {
    toolEnv: env,
    platform: process.platform,
    arch: process.arch,
    arduinoDir,
    cliConfig: join(arduinoDir, "arduino-cli.yaml"),
    consent,
    log,
    say: async (text) => log(text),
    run: (cmd, args, options = {}) => runCommand(cmd, args, { ...options, env, cwd: options.cwd ?? arduinoDir }),
    download: (url, file) => downloadFile(url, file),
    fetchText,
    extract: async (archive, dir, { zip }) => {
      const { cmd, args } = extractCommand(archive, dir, { zip });
      const r = await runCommand(cmd, args, { timeoutMs: 120_000 });
      if (r.code !== 0) throw new CompileFailure(`내려받은 파일을 풀지 못했어요: ${tail(r)}`, "extract_failed");
    },
    exists: (p) => existsSync(p),
    readText: (p) => readFile(p, "utf8").catch(() => null),
    // 설치는 한 번에 하나만(다른 창의 연결 앱까지), 설치된 것은 파일이 다 있는지 본다 (toolbox.mjs)
    lockFile: () => lockFile(arduinoDir, { say: async (text) => log(text) }),
    missingCore: (core, version) => missingCoreFiles({ arduinoDir, exists: existsSync, listDir: (p) => readdir(p) }, core, version),
    stagedBytes: () => folderBytes(join(arduinoDir, "staging")),
    // 작업대의 빌드 자리. 짧고 영문인 경로여야 한다: 윈도의 컴파일러는 260자가 넘거나 한글이 든 경로에서 파일을 못 찾곤 한다
    buildRoot,
    mkdir: (p) => mkdir(p, { recursive: true, mode: 0o700 }).then(() => {}),
    rm: (p) => rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }),
    rename: (a, b) => rename(a, b),
    chmod: (p, mode) => (process.platform === "win32" ? Promise.resolve() : chmod(p, mode)),
    mkdtemp: async () => { await mkdir(buildRoot, { recursive: true, mode: 0o700 }); return mkdtemp(join(buildRoot, "j-")); },
    // 같은 내용이면 다시 쓰지 않는다: 다른 일이 컴파일하며 읽는 설정 파일을 잠깐이라도 비우지 않게.
    writeText: async (p, text) => { if (existsSync(p) && await readFile(p, "utf8").catch(() => null) === text) return; await writeFile(p, text, { mode: 0o600 }); },
    readBytes: async (p) => { const s = await stat(p); if (s.size > LIMITS.imageBytes) throw new CompileFailure(`결과 파일이 너무 커요(${Math.round(s.size / 1024)}KB).`, "too_large"); return new Uint8Array(await readFile(p)); },
    listDir: (p) => readdir(p)
  };
}

// ─── 처음 한 번 묻기 ────────────────────────────────────────────────

export const CONSENT_QUESTION = "펌웨어를 만들려면 도구를 내려받아야 해요. arduino-cli(약 20MB)와 보드 지원 파일(ESP32는 1GB 넘게)을 이 앱의 폴더에만 받아요. 받을까요? (y/n) ";

/**
 * 도구를 내려받기 전에 한 번 묻고 대답을 기억한다. read() → "on" | "off" | undefined, write(v), ask(question) → true | false | null(대답 없음)
 * 화면 없이 켜져 있어 물을 수 없으면 할 일을 알려 주는 CompileFailure를 던진다.
 */
export function makeConsent({ read, write, ask, interactive, web = () => false }) {
  let asking = null;
  return async (say = async () => {}) => {
    const value = read();
    if (value === "on") return true;
    if (value === "off") return false;
    if (!interactive()) throw new CompileFailure("펌웨어를 만들려면 도구를 내려받아야 하는데, 연결 앱이 창 없이 켜져 있어 여쭤볼 수 없었어요. 터미널에서 'npx github:1dyne/dalgrak-helper compile on'을 한 번 실행하고 다시 눌러 주세요.", "consent_needed");
    asking ??= (async () => {
      await say(web() ? "도구 내려받기 허락을 기다리는 중 (처음 한 번만 물어요)" : "컴퓨터의 연결 앱 창에서 도구 내려받기를 허락해 주세요(처음 한 번만 물어요).");
      const answer = await ask(CONSENT_QUESTION);
      if (answer === null) throw new CompileFailure(web() ? "허락이 없어서 도구를 내려받지 않았어요. 다시 누르면 한 번 더 여쭤봐요." : "연결 앱 창에서 대답이 없어서 도구를 내려받지 않았어요. 연결 앱 창에서 y를 누르고 다시 눌러 주세요.", "consent_timeout");
      // 화면에서 누른 "안 돼요"는 이번만이다: 화면만 보는 사람은 터미널에서 되돌릴 수 없다.
      if (!answer && web()) throw new CompileFailure("허락하지 않아서 도구를 내려받지 않았어요. 다시 누르면 한 번 더 여쭤봐요.", "consent_denied");
      write(answer ? "on" : "off");
      return answer;
    })().finally(() => { asking = null; });
    return asking;
  };
}
