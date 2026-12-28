import { spawn } from "node:child_process";
import { withLock } from "./locks.mjs";
import { TOOL_TROUBLE_TEXT, toolTrouble } from "./toolhome.mjs";
import { installingTools } from "./toolbox.mjs";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { gate as realGate, sha256 } from "./approvals.mjs";
import { ALLOWED_CORES, ARDUINO_CLI_VERSION, CompileFailure, arduinoCliAsset, compileWithCore, coreHeaderText, ensureArduinoCli, runCommand, withHeartbeat } from "./compile.mjs";
import { classifyCommand, inside, relInside } from "./guard.mjs";
import { onYield, portBusyFor } from "./session.mjs";
import { slugOf } from "./workspace.mjs";

// 작업대(bench): AI가 청하면 연결 앱 본체가 대신 해 주는 정해진 일들.
//   펌웨어: 컴파일(arduino-cli · PlatformIO · ESP-IDF), 연결된 보드 찾기, 올리기, 시리얼 줄 읽기, 라이브러리 받기
//   리눅스 기기: SSH로 접속 확인, 작업 폴더의 linux/<기기>/ 를 올리고 install.sh 실행, 서비스 기록 보기
//   권한: Claude Code가 물어 온 "이 명령 해도 되나요"에 사람의 대답을 돌려주기
//
// AI가 고를 수 있는 것은 일의 이름과 인자뿐이다. 인자는 모두 다시 검사한다(작업 폴더 안의 경로인지,
// 보드 이름·포트·기기 주소가 허용한 글자인지). 셸을 거치지 않고 인자 배열로 실행한다.
// arduino-cli는 이 앱 전용(버전 고정·체크섬 확인, compile.mjs)을 쓴다. PlatformIO와 ESP-IDF는
// 이 컴퓨터에 이미 깔려 있을 때만 쓰고, 없으면 설치 안내를 돌려준다(대신 깔지 않는다).
// SSH는 운영체제의 ssh·scp를 BatchMode로 부른다: 사용자의 기존 키·~/.ssh/config·ssh-agent를 그대로 쓰고,
// 비밀번호를 묻지도 받지도 저장하지도 않는다.

const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const FOLDER = str("작업 폴더 안의 상대 경로. 예: firmware/esp32_devkit_v1");
export const BENCH_TOOLS = Object.freeze([
  { name: "bench_ports", title: "연결된 보드 찾기", description: "이 컴퓨터에 USB로 연결된 보드(시리얼 포트)를 찾아요.", inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "bench_compile", title: "펌웨어 컴파일", description: "작업 폴더의 펌웨어를 컴파일해요. 폴더 안의 파일로 도구를 골라요: .ino → arduino-cli(연결 앱이 준비해요), platformio.ini → PlatformIO, CMakeLists.txt + main/ → ESP-IDF. 오류가 나면 컴파일러의 글을 돌려줘요.", inputSchema: { type: "object", additionalProperties: false, required: ["folder"], properties: { folder: FOLDER, fqbn: str("Arduino 보드 이름(FQBN). 비우면 dalgrak/boards.json이나 sketch.yaml의 값을 써요") } } },
  { name: "bench_upload", title: "보드에 올리기", description: "컴파일한 펌웨어를 연결된 보드에 올려요. 사용자가 연결 앱 창에서 허락해야 돼요. 끝나면 연결 앱이 달그락에 올린 기록을 남겨요.", inputSchema: { type: "object", additionalProperties: false, required: ["folder"], properties: { folder: FOLDER, port: str("시리얼 포트. 예: /dev/ttyUSB0, /dev/cu.usbserial-10, COM3. 비우면 하나뿐일 때 그것을 써요"), fqbn: str("Arduino 보드 이름(FQBN)") } } },
  { name: "bench_serial", title: "시리얼 줄 읽기", description: "보드가 시리얼로 보내는 줄을 몇 초 동안 읽어요. 데이터 약속이 있으면 연결 앱이 그 줄을 달그락의 check_data_contract로 검사해 결과를 함께 돌려줘요.", inputSchema: { type: "object", additionalProperties: false, properties: { folder: FOLDER, port: str("시리얼 포트"), seconds: { type: "integer", minimum: 1, maximum: 60, description: "읽을 시간(초). 기본 8" }, baud: { type: "integer", description: "통신 속도. 비우면 데이터 약속·보드의 값" }, send: str("읽기 전에 보드로 보낼 한 줄 (선택)") } } },
  { name: "bench_library", title: "Arduino 라이브러리 받기", description: "Arduino 공식 라이브러리 목록에서 라이브러리를 이 앱의 폴더에 받아요. 이름은 목록의 정확한 이름이어야 하고, 사용자가 연결 앱 창에서 허락해야 돼요.", inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: str("라이브러리의 정확한 이름. 예: HX711"), version: str("버전. 예: 0.7.5") } } },
  { name: "device_check", title: "리눅스 기기 접속 확인", description: "같은 네트워크의 리눅스 기기(라즈베리 파이 등)에 SSH로 접속되는지 봐요. 사용자의 기존 SSH 키와 설정을 써요. 비밀번호는 쓰지 않아요.", inputSchema: { type: "object", additionalProperties: false, required: ["host"], properties: { host: str("사용자가 알려 준 SSH 주소. 예: pi@raspberrypi.local 또는 ~/.ssh/config의 이름") } } },
  { name: "device_install", title: "리눅스 기기에 올리고 설치 스크립트 실행", description: "작업 폴더의 linux/<기기>/ 폴더를 기기의 ~/dalgrak/<프로젝트>/<기기>/ 로 올리고 그 안의 설치 스크립트를 실행해요. 사용자가 연결 앱 창에서 스크립트 내용을 보고 허락해야 실행돼요.", inputSchema: { type: "object", additionalProperties: false, required: ["folder", "host"], properties: { folder: str("작업 폴더 안의 상대 경로. linux/ 로 시작해야 해요. 예: linux/raspberry_pi_5"), host: str("SSH 주소"), script: str("폴더 안의 설치 스크립트 이름. 기본 install.sh") } } },
  { name: "device_logs", title: "리눅스 기기의 서비스 상태와 기록", description: "기기에서 systemd 서비스의 상태와 최근 기록을 읽어요(읽기만 해요).", inputSchema: { type: "object", additionalProperties: false, required: ["host", "unit"], properties: { host: str("SSH 주소"), unit: str("서비스 이름. 예: dalgrak-camera.service"), lines: { type: "integer", minimum: 1, maximum: 200 } } } }
]);
/** Claude Code의 --permission-prompt-tool이 부르는 도구. 답은 { behavior: "allow" | "deny" } 한 덩어리 */
export const PERMISSION_TOOL = Object.freeze({ name: "ask_permission", title: "사용자에게 허락 받기", description: "Claude Code가 허락이 필요한 도구 호출을 사용자에게 확인받을 때 써요. 직접 부르지 마세요.", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" } } } });

/**
 * 작업 폴더 열기. 사용자의 물음에 답하는 첫 부분에는 이 도구만 있다(relay.mjs): 물음마다 설계를 내려놓고 폴더를 훑느라
 * 첫마디가 늦어지지 않게, 파일이나 명령이 정말 필요할 때만 부르게 한다. 부르면 파일·명령·컴파일 도구가 모두 있는 상태로 이어진다.
 */
export const OPEN_TOOL = Object.freeze({ name: "open_workspace", title: "작업 폴더 열기", description: "이 프로젝트의 작업 폴더를 열어요. 파일을 읽거나 고치고, 명령을 실행하고, 펌웨어 컴파일·보드에 올리기·시리얼 읽기·기기 설치를 하려면 먼저 불러요. 담당 달그락이 있으면 그 일은 담당에게 넘어가고 바로 돌아와요. 물음에 답하는 데는 필요 없어요. 부르기 전에 지금 답할 수 있는 말을 먼저 해요.", inputSchema: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", description: "할 일 한 줄. 어느 장치의 무엇이 어떻게 안 되는지까지" }, title: { type: "string", description: "할 일의 이름. 짧은 명사 2~3낱말" }, who: { type: "string", enum: ["hw", "sw"], description: "맡을 달그락: 보드 코드·회로는 hw, 앱·웹은 sw" } } } });
export const BENCH_TITLES = new Map([...BENCH_TOOLS, OPEN_TOOL].map((t) => [t.name, t.title]));
export const INSTALL_HINTS = {
  pio: "PlatformIO가 이 컴퓨터에 없어요. 연결 앱은 PlatformIO를 대신 깔지 않아요. 사용자에게 https://platformio.org/install/cli 의 안내대로 설치해 달라고 하거나, Arduino 스케치(.ino)로 만들면 연결 앱이 arduino-cli를 준비해 컴파일할 수 있어요.",
  idf: "ESP-IDF(idf.py)가 이 컴퓨터에 없거나 환경이 켜져 있지 않아요. 연결 앱은 ESP-IDF를 대신 깔지 않아요. 사용자에게 https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/ 의 안내대로 설치하고, ESP-IDF 환경을 켠 터미널에서 연결 앱을 다시 켜 달라고 해 주세요. 또는 Arduino 스케치(.ino)로 만들면 연결 앱이 arduino-cli를 준비해요.",
  ssh: "이 컴퓨터에 ssh가 없어요. 맥·리눅스에는 보통 들어 있어요. 윈도우는 설정 → 시스템 → 선택적 기능에서 'OpenSSH 클라이언트'를 추가해 달라고 사용자에게 안내해 주세요."
};

const PART = "[A-Za-z0-9][A-Za-z0-9_.-]*";
const FQBN = new RegExp(`^${PART}:${PART}:${PART}(?::${PART}=${PART}(?:,${PART}=${PART})*)?$`);
const PORT = /^(\/dev\/[A-Za-z0-9._\/-]{1,80}|COM\d{1,3})$/;
const HOST = /^(?:[A-Za-z_][A-Za-z0-9_.-]{0,31}@)?[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/;
const UNIT = /^[A-Za-z0-9@_.-]{1,80}$/;
const LIB = /^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,62}$/;
const VERSION = /^\d{1,4}\.\d{1,4}(\.\d{1,4})?$/;
const tail = (text, n = 4000) => { const s = String(text ?? "").trim(); return s.length > n ? `…(앞부분 생략)\n${s.slice(-n)}` : s; };
const TIME = { compile: 8 * 60_000, pio: 30 * 60_000, upload: 5 * 60_000, ssh: 20_000, copy: 5 * 60_000, install: 10 * 60_000, lib: 5 * 60_000 };
const DEVICE_LIMIT = { files: 200, bytes: 5 * 1024 * 1024 };

/** 폴더 안의 파일로 어떤 도구로 만들지 고른다 */
export function projectKind(folder) {
  let names; try { names = readdirSync(folder); } catch { return { kind: "none" }; }
  if (names.includes("platformio.ini")) return { kind: "pio" };
  if (names.includes("CMakeLists.txt") && (names.includes("main") || names.some((n) => n.startsWith("sdkconfig")))) return { kind: "idf" };
  const inos = names.filter((n) => n.toLowerCase().endsWith(".ino"));
  if (inos.length) { const main = inos.find((n) => n.slice(0, -4) === basename(folder)); return main ? { kind: "arduino", sketch: main } : { kind: "arduino", sketch: null, inos }; }
  return { kind: "none" };
}

/** sketch.yaml의 default_fqbn (있으면) */
export function sketchFqbn(folder) {
  try { return readFileSync(join(folder, "sketch.yaml"), "utf8").match(/^default_fqbn:\s*["']?([^\s"']+)/m)?.[1] ?? null; } catch { return null; }
}

/** 소스에서 #define FW_VERSION "x.y.z" 를 읽는다. 없으면 null */
export function firmwareVersion(folder) {
  const look = (dir, depth) => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      if (e.isFile() && /\.(ino|h|hpp|c|cpp)$/i.test(e.name)) { try { const m = readFileSync(join(dir, e.name), "utf8").match(/#define\s+FW_VERSION\s+"([^"\n]{1,32})"/); if (m) return m[1]; } catch { /* 읽지 못함 */ } }
    }
    if (depth > 0) for (const e of entries) if (e.isDirectory() && ["src", "main", "include"].includes(e.name)) { const v = look(join(dir, e.name), depth - 1); if (v) return v; }
    return null;
  };
  return look(folder, 1);
}

/** `arduino-cli board list --format json`에서 시리얼 포트만 고른다 (모양이 버전마다 조금 다르다) */
export function parsePorts(stdout) {
  try {
    const parsed = JSON.parse(stdout || "null");
    const items = Array.isArray(parsed) ? parsed : parsed?.detected_ports ?? [];
    return items.map((item) => {
      const port = item.port ?? item;
      return { address: port.address, protocol: port.protocol ?? "serial", label: port.protocol_label ?? port.label ?? "", board: item.matching_boards?.[0]?.name ?? null, fqbn: item.matching_boards?.[0]?.fqbn ?? null };
    }).filter((p) => typeof p.address === "string" && p.protocol === "serial" && PORT.test(p.address));
  } catch { return []; }
}

/** 올릴 폴더의 파일 목록과 지문. 심볼릭 링크와 숨김 폴더는 올리지 않는다 */
export function deviceManifest(folder) {
  const files = []; let bytes = 0;
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      const full = join(dir, name); const s = lstatSync(full);
      if (s.isSymbolicLink()) continue;
      if (s.isDirectory()) walk(full, `${rel}${name}/`);
      else if (s.isFile()) { bytes += s.size; if (files.length >= DEVICE_LIMIT.files || bytes > DEVICE_LIMIT.bytes) throw new CompileFailure(`기기에 올릴 폴더가 너무 커요 (파일 ${DEVICE_LIMIT.files}개, 5MB까지).`, "too_large"); files.push({ path: `${rel}${name}`, sha: sha256(readFileSync(full)) }); }
    }
  };
  walk(folder, "");
  return { files, hash: sha256(files.map((f) => `${f.sha} ${f.path}`).join("\n")) };
}

/** 이 컴퓨터의 도구가 안 될 때 갈 길. 사람에게 프로그램을 깔게 하지 않는다 */
const SERVER_WAY = "스케치를 고치지 마세요. 같은 코드를 달그락 코드 작업 공간에 두고 code_compile로 서버에서 컴파일하고, 되면 사람이 만들기 탭의 '올리기'로 올리게 해 주세요. 사람에게 Arduino IDE를 깔라고 하지 마세요.";

/** 몇 초 동안 프로그램의 출력을 모으고 끝낸다 (시리얼 읽기) */
export function listenFor(cmd, args, { seconds, send = null, env = process.env, cwd, maxBytes = 200_000, signal }) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { shell: false, windowsHide: true, env, cwd, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (error) { resolve({ code: -1, stdout: "", stderr: String(error?.message ?? error) }); return; }
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk) => { if (stdout.length < maxBytes) stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on("error", () => {});
    const sender = send ? setTimeout(() => { try { child.stdin.write(`${send}\n`); } catch { /* 닫힘 */ } }, 1500) : null;
    const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 꺼짐 */ } }, seconds * 1000);
    signal?.addEventListener("abort", () => { try { child.kill(); } catch { /* 이미 꺼짐 */ } }, { once: true });
    const done = (code, extra = "") => { clearTimeout(timer); clearTimeout(sender); resolve({ code, stdout, stderr: stderr + extra }); };
    child.on("error", (error) => done(-1, `\n${error.message}`));
    child.on("close", (code) => done(code));
  });
}

/**
 * 한 턴 동안의 작업대. handle(op, args) → { ok, text } (권한 확인은 { ok, decision })
 * @param {{ dir: string, job: object, boards: Array<object>, design: object|null, activity: object, onStatus?: (t: string) => void,
 *   callTool: (name: string, args: object) => Promise<{ok:boolean,text:string}>, cdeps: object, run?: Function, listen?: Function,
 *   gate?: Function, which?: (name: string) => Promise<boolean>, platform?: string,
 *   onApproval?: (event: { state: string, kind: string, label: string }) => void, flashMethod?: boolean }} options
 *   cdeps: compile.mjs의 deps(arduino-cli 준비와 도구 내려받기 동의)
 *   onApproval: 사람 확인을 기다리는 상태를 달그락 화면에 알린다(approvals.mjs의 gate가 부른다)
 *   flashMethod: 달그락의 record_firmware_flash가 method를 받을 때만 true (coding.mjs의 flashTakesMethod)
 */
export function createBench({ dir, job, boards = [], design = null, activity, onStatus = () => {}, onApproval = () => {}, flashMethod = false, callTool, cdeps, run = runCommand, listen = listenFor, gate = realGate, which, platform = process.platform }) {
  const ask = (kind, key, label, detail = "") => gate({ projectId: job.projectId ?? null, projectName: job.projectName ?? "", kind, key, label, detail, say: async (t) => onStatus(t), onApproval });
  const note = (op, ok, summary) => { activity.ops.push({ op, ok, summary }); return summary; };
  const fail = (op, text, summary = text) => { note(op, false, String(summary).split("\n")[0]); return { ok: false, text }; };
  const has = which ?? (async (name) => (await run(name, ["--version"], { timeoutMs: 20_000 })).code === 0);
  const cliArgs = () => ["--config-file", cdeps.cliConfig];
  const cliPath = () => join(cdeps.arduinoDir, `arduino-cli-${ARDUINO_CLI_VERSION}`, arduinoCliAsset(cdeps.platform, cdeps.arch).binary);
  const say = { ...cdeps, say: async (t) => { onStatus(String(t).slice(0, 200)); await cdeps.say?.(t); } };
  // 오래 걸릴 수 있는 일(올리기, 라이브러리 받기, 기기로 파일 보내기) 동안 몇 분마다 진행 글을 보낸다.
  // 웹은 마지막 소식 뒤 15분 조용하면 멈춘 것으로 본다. compile.mjs의 withHeartbeat를 그대로 쓴다.
  const beat = (doing, work) => withHeartbeat(say, (m) => `${doing} (${m}분 지남).`, work);

  function folderOf(op, value, { prefix = null } = {}) {
    const rel = relInside(dir, value, { platform });
    if (!rel || rel === ".") return { error: fail(op, `폴더가 작업 폴더(${dir}) 안에 있지 않아요: ${String(value).slice(0, 120)}. 작업 폴더 안의 상대 경로를 써 주세요.`) };
    if (prefix && !rel.startsWith(prefix)) return { error: fail(op, `이 일은 ${prefix} 로 시작하는 폴더에서만 해요: ${rel}`) };
    const full = join(dir, ...rel.split("/"));
    if (!existsSync(full)) return { error: fail(op, `폴더가 없어요: ${rel}`) };
    return { rel, full, board: boards.find((b) => b.folder === rel) ?? null };
  }

  function fqbnOf(op, folder, given) {
    const fqbn = given || sketchFqbn(folder.full) || folder.board?.fqbn || null;
    if (!fqbn) return { error: fail(op, `이 폴더의 보드 이름(FQBN)을 확인하지 못했어요. 지어내지 말고, 사용자에게 보드를 확인한 뒤 ${folder.rel}/sketch.yaml에 \`default_fqbn: <보드 이름>\`을 적거나 fqbn 인자로 넘겨 주세요.`) };
    if (fqbn.length > 200 || !FQBN.test(fqbn)) return { error: fail(op, `보드 이름(FQBN)이 이상해요: ${String(fqbn).slice(0, 80)}`) };
    const core = fqbn.split(":").slice(0, 2).join(":");
    if (!Object.hasOwn(ALLOWED_CORES, core)) return { error: fail(op, `이 보드 지원 파일(${core})은 연결 앱이 아직 설치하지 않아요. 쓸 수 있는 것: ${Object.keys(ALLOWED_CORES).join(", ")}. 다른 보드는 PlatformIO 프로젝트(platformio.ini)로 만들면 사용자의 PlatformIO로 컴파일할 수 있어요.`) };
    return { fqbn, core, coreUrl: ALLOWED_CORES[core], // 폴더로 보드를 못 찾아도 같은 코어의 버전을 따른다. 그래도 모르면 ensureCore가 이 앱에 적힌 버전으로 맞춘다
      coreVersion: [folder.board, ...boards].find((b) => b?.core === core && b.coreVersion)?.coreVersion ?? null };
  }

  const portWait = () => onStatus("다른 일이 이 보드를 쓰고 있어 기다려요");
  /**
   * 컴파일할 자리. 스케치를 짧은 영문 경로로 옮겨 만든다: 작업 폴더(~/Dalgrak/한글 이름/…)는 길고 한글이 들어 있어서
   * 윈도의 컴파일러가 코어의 파일까지 못 찾는 일이 있다. 빌드 폴더는 남겨 두어 다음 컴파일이 빠르다.
   */
  function buildPlace(folder, fresh) {
    const root = join(cdeps.buildRoot ?? join(dir, ".dalgrak", "b"), sha256(`${dir}\n${folder.rel}`).slice(0, 8));
    const name = basename(folder.full); const plain = /^[A-Za-z0-9_.-]+$/.test(name) ? name : "sketch"; // 스케치 이름은 결과 파일의 이름이 된다
    const src = join(root, plain); const build = join(root, "out");
    rmSync(src, { recursive: true, force: true });
    if (fresh) rmSync(build, { recursive: true, force: true });
    mkdirSync(build, { recursive: true });
    cpSync(folder.full, src, { recursive: true, preserveTimestamps: true, filter: (from) => from === folder.full || (!basename(from).startsWith(".") && !lstatSync(from).isSymbolicLink()) });
    if (plain !== name) renameSync(join(src, `${name}.ino`), join(src, `${plain}.ino`));
    return { src, build, main: plain !== name ? [`${plain}.ino`, `${name}.ino`] : null };
  }
  /** 컴파일러의 글에 나온 임시 경로를 작업 폴더의 경로로 바꾼다. AI와 사람이 아는 이름은 그쪽이다 */
  const readable = (text, place, folder) => String(text ?? "").replaceAll(place.src, folder.rel).replaceAll(...(place.main ?? ["", ""]));

  async function arduinoCli() {
    try { return { cli: await ensureArduinoCli(say) }; }
    catch (error) { return { error: error instanceof CompileFailure ? error.message : `arduino-cli를 준비하지 못했어요: ${error?.message ?? error}` }; }
  }

  async function compile(args, op = "bench_compile") {
    const folder = folderOf(op, args.folder); if (folder.error) return folder.error;
    const kind = projectKind(folder.full);
    if (kind.kind === "none") return fail(op, `${folder.rel} 에 펌웨어가 없어요. Arduino 스케치면 ${folder.rel}/${basename(folder.full)}.ino, PlatformIO면 platformio.ini, ESP-IDF면 CMakeLists.txt와 main/ 이 있어야 해요.`);
    if (kind.kind === "pio") {
      if (!(await has("pio"))) return fail(op, INSTALL_HINTS.pio, "PlatformIO가 없어 컴파일하지 못했어요");
      onStatus("PlatformIO로 컴파일하는 중");
      const r = await withHeartbeat(say, (m) => `PlatformIO로 컴파일하고 있어요 (${m}분 지남).`, run("pio", ["run", "-d", folder.full], { timeoutMs: TIME.pio, cwd: folder.full }));
      if (r.code !== 0) return fail(op, `컴파일이 실패했어요 (pio run).\n${tail(`${r.stdout}\n${r.stderr}`)}`, `컴파일 실패: pio run -d ${folder.rel}`);
      note(op, true, `컴파일: pio run -d ${folder.rel}`);
      return { ok: true, kind: "pio", folder, text: `컴파일됐어요 (PlatformIO, ${folder.rel}).\n${tail(r.stdout, 1500)}` };
    }
    if (kind.kind === "idf") {
      if (!(await has("idf.py"))) return fail(op, INSTALL_HINTS.idf, "ESP-IDF가 없어 컴파일하지 못했어요");
      onStatus("ESP-IDF로 컴파일하는 중");
      const r = await withHeartbeat(say, (m) => `ESP-IDF로 컴파일하고 있어요 (${m}분 지남).`, run("idf.py", ["-C", folder.full, "build"], { timeoutMs: TIME.pio, cwd: folder.full }));
      if (r.code !== 0) return fail(op, `컴파일이 실패했어요 (idf.py build).\n${tail(`${r.stdout}\n${r.stderr}`)}`, `컴파일 실패: idf.py -C ${folder.rel} build`);
      note(op, true, `컴파일: idf.py -C ${folder.rel} build`);
      return { ok: true, kind: "idf", folder, text: `컴파일됐어요 (ESP-IDF, ${folder.rel}).\n${tail(r.stdout, 1500)}` };
    }
    if (!kind.sketch) return fail(op, `Arduino 스케치는 폴더 이름과 같은 이름의 .ino가 있어야 해요. ${folder.rel}/ 에는 ${kind.inos.join(", ")} 만 있어요. ${basename(folder.full)}.ino 로 이름을 맞춰 주세요.`);
    const board = fqbnOf(op, folder, args.fqbn); if (board.error) return board.error;
    const ready = await arduinoCli(); if (ready.error) return fail(op, ready.error, "arduino-cli를 준비하지 못했어요");
    let place; let r;
    try {
      r = await compileWithCore(ready.cli, board, say, async ({ fresh }) => {
        onStatus("펌웨어를 컴파일하는 중");
        place = buildPlace(folder, fresh);
        return withHeartbeat(say, (m) => `컴파일하고 있어요 (${m}분 지남).`, run(ready.cli, ["compile", `--fqbn=${board.fqbn}`, "--build-path", place.build, ...(board.coreUrl ? ["--additional-urls", board.coreUrl] : []), ...cliArgs(), place.src], { timeoutMs: TIME.compile, cwd: place.src, env: cdeps.toolEnv }));
      }, { keepsBuild: true });
    } catch (error) { return fail(op, error instanceof CompileFailure ? error.message : `보드 지원 파일을 준비하지 못했어요: ${error?.message ?? error}`, "보드 지원 파일을 준비하지 못했어요"); }
    const log = readable(`${r.stdout}\n${r.stderr}`, place, folder);
    if (r.coreHeader) return fail(op, `${coreHeaderText(r.coreHeader)}\n${SERVER_WAY}\n${tail(log, 1500)}`, `컴파일 실패: 보드 지원 파일의 ${r.coreHeader}가 없음`);
    if (r.code !== 0 && toolTrouble(log)) return fail(op, `${TOOL_TROUBLE_TEXT}\n${SERVER_WAY}\n${tail(log, 1500)}`, "컴파일 실패: 이 컴퓨터의 컴파일 도구가 멈췄어요(코드 문제 아님)");
    if (r.code !== 0) {
      const missing = log.match(/fatal error: ([A-Za-z0-9_./-]+\.h): No such file or directory/)?.[1];
      return fail(op, `컴파일이 실패했어요${r.timedOut ? " (8분을 넘겨 멈췄어요)" : ""}.${missing ? ` ${missing} 를 찾지 못했어요. 라이브러리가 없으면 bench_library로 정확한 이름과 버전을 청해 주세요.` : ""}\n${tail(log)}`, `컴파일 실패: arduino-cli compile --fqbn=${board.fqbn} ${folder.rel}`);
    }
    note(op, true, `컴파일: arduino-cli compile --fqbn=${board.fqbn} ${folder.rel}`);
    return { ok: true, kind: "arduino", folder, board, cli: ready.cli, place, text: `컴파일됐어요 (arduino-cli, ${board.fqbn}, ${folder.rel}).\n${tail(r.stdout, 1500)}` };
  }

  async function ports(op = "bench_ports") {
    const ready = await arduinoCli(); if (ready.error) return { error: fail(op, ready.error, "arduino-cli를 준비하지 못했어요") };
    const r = await run(ready.cli, ["board", "list", "--format", "json", ...cliArgs()], { timeoutMs: 30_000, env: cdeps.toolEnv });
    if (r.code !== 0) return { error: fail(op, `연결된 보드를 찾지 못했어요: ${tail(`${r.stdout}\n${r.stderr}`, 400)}`, "연결된 보드를 찾지 못했어요") };
    return { cli: ready.cli, list: parsePorts(r.stdout) };
  }

  async function pickPort(op, given) {
    if (given !== undefined && given !== null && given !== "") {
      if (!PORT.test(String(given))) return { error: fail(op, `포트 이름이 이상해요: ${String(given).slice(0, 60)}. /dev/… 또는 COM숫자 모양이어야 해요.`) };
      return { port: String(given) };
    }
    const found = await ports(op); if (found.error) return found;
    if (!found.list.length) return { error: fail(op, "연결된 보드가 보이지 않아요. 사용자에게 USB 케이블(충전 전용이 아닌 데이터 케이블)로 보드를 꽂았는지 확인해 달라고 해 주세요.", "연결된 보드가 없어요") };
    if (found.list.length > 1) return { error: fail(op, `포트가 여러 개예요. 어느 것이 이 보드인지 사용자에게 물어 port를 정해 주세요: ${found.list.map((p) => `${p.address}${p.board ? ` (${p.board})` : ""}`).join(", ")}`, "포트가 여러 개라 고르지 못했어요") };
    return { port: found.list[0].address };
  }

  async function record(version, ok, how) {
    if (!job.projectId) return "";
    // method: "helper" = 연결 앱이 이 컴퓨터에서 올리고 사람이 연결 앱 창에서 허락함. 서버의 도구가 method를 받을 때만 싣는다
    // (옛 서버는 모르는 항목을 거절한다. 그때는 note의 첫머리로 알아본다).
    const result = await callTool("record_firmware_flash", { projectId: job.projectId, version: version ?? null, ok, note: `연결 앱이 이 컴퓨터에서 올렸어요 (${how})`.slice(0, 300), ...(flashMethod ? { method: "helper" } : {}) });
    return result.ok ? "달그락에 올린 기록을 남겼어요." : `달그락에 올린 기록을 남기지 못했어요: ${String(result.text).split("\n")[0].slice(0, 160)}`;
  }

  /** 화면이 같은 보드를 쓰는 중이면 비켜 준다. 포트는 한 번에 한 곳만 열 수 있다 */
  const portTaken = (op) => (portBusyFor() ? fail(op, `지금 화면에서 보드에 올리는 중이라 포트를 비켜 뒀어요. ${Math.max(10, Math.ceil(portBusyFor() / 1000))}초쯤 뒤에 다시 불러 주세요.`, "화면이 보드를 쓰는 중이라 기다렸어요") : null);

  async function upload(args) {
    const op = "bench_upload";
    const folder = folderOf(op, args.folder); if (folder.error) return folder.error;
    const taken = portTaken(op); if (taken) return taken;
    const allowed = await ask("upload", folder.rel, `${folder.rel} 의 펌웨어를 연결된 보드(${folder.board?.name ?? "보드"})에 올려요`, "보드에 들어 있던 프로그램은 새것으로 바뀌어요.");
    if (!allowed.ok) { activity.denied.push({ what: `보드에 올리기 (${folder.rel})`, why: allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요" }); return { ok: false, text: allowed.message }; }
    const built = await compile(args, op); if (!built.ok) return built;
    const late = portTaken(op); if (late) return late;
    const picked = await pickPort(op, args.port); if (picked.error) return picked.error;
    // 같은 보드(포트)에 두 일이 함께 올리거나 읽지 않는다.
    const { r, how, yielded } = await withLock(`port:${picked.port}`, async () => {
    if (portBusyFor()) return { yielded: true }; // 차례를 기다리는 사이 화면이 보드를 쓰기 시작했다
    onStatus("보드에 올리는 중");
    let r; let how;
    if (built.kind === "pio") { how = `pio run -t upload --upload-port ${picked.port}`; r = await beat("보드에 올리고 있어요", run("pio", ["run", "-d", folder.full, "-t", "upload", "--upload-port", picked.port], { timeoutMs: TIME.upload, cwd: folder.full })); }
    else if (built.kind === "idf") { how = `idf.py -p ${picked.port} flash`; r = await beat("보드에 올리고 있어요", run("idf.py", ["-C", folder.full, "-p", picked.port, "flash"], { timeoutMs: TIME.upload, cwd: folder.full })); }
    else { how = `arduino-cli upload -p ${picked.port} --fqbn ${built.board.fqbn}`; r = await beat("보드에 올리고 있어요", run(built.cli, ["upload", "-p", picked.port, `--fqbn=${built.board.fqbn}`, "--input-dir", built.place.build, ...cliArgs(), built.place.src], { timeoutMs: TIME.upload, cwd: built.place.src, env: cdeps.toolEnv })); }
    return { r, how };
    }, { onWait: portWait });
    if (yielded) return portTaken(op) ?? fail(op, "화면이 보드를 쓰는 중이라 올리지 않았어요. 잠시 뒤 다시 불러 주세요.");
    const version = firmwareVersion(folder.full);
    const ok = r.code === 0;
    const recorded = await record(version, ok, how);
    note(op, ok, `${ok ? "보드에 올림" : "보드에 올리기 실패"}: ${how} (${folder.rel}${version ? `, 버전 ${version}` : ""})`);
    if (!ok) return { ok: false, text: `보드에 올리지 못했어요.\n${tail(`${r.stdout}\n${r.stderr}`, 2500)}\n${recorded}\n흔한 원인: 다른 프로그램(시리얼 모니터)이 포트를 쓰고 있음, 충전 전용 케이블, 부트 버튼을 눌러야 하는 보드. 원인을 짐작으로 단정하지 말고 위 글을 사용자에게 알려 주세요.` };
    return { ok: true, text: `보드에 올렸어요 (${picked.port}, ${folder.rel}${version ? `, 버전 ${version}` : ", 버전은 소스에서 찾지 못했어요(#define FW_VERSION)"}). ${recorded}\n이제 bench_serial로 시리얼 줄을 읽어 실제로 도는지 확인하세요. 올라간 것과 제대로 도는 것은 달라요.` };
  }

  async function serial(args) {
    const op = "bench_serial";
    const folder = args.folder ? folderOf(op, args.folder) : null; if (folder?.error) return folder.error;
    const taken = portTaken(op); if (taken) return taken;
    const seconds = Math.min(60, Math.max(1, Number.isInteger(args.seconds) ? args.seconds : 8));
    const baud = Number.isInteger(args.baud) && args.baud >= 300 && args.baud <= 4_000_000 ? args.baud : design?.dataContract?.baud ?? folder?.board?.baud ?? 115200;
    const send = typeof args.send === "string" && args.send.length <= 200 && !/[\r\n]/.test(args.send) ? args.send : null;
    const picked = await pickPort(op, args.port); if (picked.error) return picked.error;
    const usePio = folder && projectKind(folder.full).kind === "pio" && !existsSync(cliPath());
    let ready = null;
    if (!usePio) { ready = await arduinoCli(); if (ready.error) return fail(op, ready.error, "arduino-cli를 준비하지 못했어요"); }
    const r = await withLock(`port:${picked.port}`, async () => {
    onStatus("시리얼 줄을 읽는 중");
    if (portBusyFor()) return { yielded: true, stdout: "", stderr: "" }; // 기다리는 사이 화면이 보드를 쓰기 시작했다
    const yielding = new AbortController(); const unwatch = onYield(() => yielding.abort()); const signal = yielding.signal;
    try {
      const heard = usePio ? await listen("pio", ["device", "monitor", "--port", picked.port, "--baud", String(baud), "--quiet"], { seconds, send, signal })
        : await listen(ready.cli, ["monitor", "-p", picked.port, "--config", `baudrate=${baud}`, "--quiet", ...cliArgs()], { seconds, send, signal, env: cdeps.toolEnv });
      return { ...heard, yielded: signal.aborted };
    } finally { unwatch(); }
    }, { onWait: portWait });
    const lines = String(r.stdout).split(/\r?\n/).map((l) => l.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trimEnd()).filter(Boolean).slice(0, 300);
    if (r.yielded && !lines.length) return portTaken(op) ?? fail(op, "화면이 보드를 쓰려고 해서 읽기를 멈췄어요. 잠시 뒤 다시 불러 주세요.");
    if (!lines.length) return fail(op, `${seconds}초 동안 ${picked.port} 에서 아무 줄도 오지 않았어요 (속도 ${baud}).${r.stderr.trim() ? `\n${tail(r.stderr, 600)}` : ""}\n확인할 것: 통신 속도가 펌웨어의 Serial.begin 숫자와 같은지, 다른 프로그램이 포트를 쓰고 있지 않은지, 펌웨어가 주기적으로 줄을 보내는지. 줄이 없는 것을 정상이라고 말하지 마세요.`, `시리얼: ${picked.port} 에서 ${seconds}초 동안 줄이 없었어요`);
    let checked = "데이터 약속이 아직 없어 검사하지 않았어요.";
    if (design?.dataContract && job.projectId) {
      const result = await callTool("check_data_contract", { projectId: job.projectId, lines: lines.join("\n").slice(0, 20_000), source: "device_log" });
      checked = `데이터 약속 검사(check_data_contract): ${String(result.text).split("\n다음:")[0].slice(0, 1500)}`;
    }
    note(op, true, `시리얼: ${picked.port} 에서 ${seconds}초 동안 ${lines.length}줄 읽음 (속도 ${baud})`);
    return { ok: true, text: `${picked.port} 에서 ${seconds}초 동안 읽은 줄 (${lines.length}줄, 속도 ${baud}):\n${tail(lines.join("\n"), 6000)}\n\n${checked}\n통과 여부는 사람이 정해요. 검사 결과와 줄을 사용자에게 보여 주세요.` };
  }

  async function library(args) {
    const op = "bench_library";
    if (typeof args.name !== "string" || !LIB.test(args.name)) return fail(op, "라이브러리 이름이 이상해요. Arduino 라이브러리 목록의 정확한 이름을 써 주세요.");
    if (args.version !== undefined && args.version !== null && args.version !== "" && !VERSION.test(String(args.version))) return fail(op, "버전은 숫자.숫자.숫자 모양이어야 해요.");
    const target = args.version ? `${args.name}@${args.version}` : args.name;
    const allowed = await ask("library", target, `Arduino 라이브러리 "${target}" 를 이 앱의 폴더에 받아요`, "Arduino 공식 라이브러리 목록에서 받아요. 이름이 정확한지 확인해 주세요(비슷한 이름의 다른 라이브러리가 있을 수 있어요).");
    if (!allowed.ok) { activity.denied.push({ what: `라이브러리 받기 (${target})`, why: allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요" }); return { ok: false, text: allowed.message }; }
    const ready = await arduinoCli(); if (ready.error) return fail(op, ready.error, "arduino-cli를 준비하지 못했어요");
    onStatus("라이브러리를 받는 중");
    const r = await withLock(`arduino:${cdeps.arduinoDir}`, () => installingTools(say, () => beat("라이브러리를 받고 있어요", run(ready.cli, ["lib", "install", target, ...cliArgs()], { timeoutMs: TIME.lib, env: cdeps.toolEnv }))), { onWait: () => onStatus("다른 일이 펌웨어 도구를 준비하고 있어 기다려요") });
    if (r.code !== 0) return fail(op, `라이브러리를 받지 못했어요: ${tail(`${r.stdout}\n${r.stderr}`, 800)}`, `라이브러리 받기 실패: ${target}`);
    note(op, true, `라이브러리 받음: arduino-cli lib install ${target}`);
    return { ok: true, text: `라이브러리 ${target} 를 받았어요. 다시 bench_compile 해 보세요.` };
  }

  const sshArgs = (host, command) => ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", host, command];
  function sshProblem(r) {
    const text = `${r.stderr}\n${r.stdout}`;
    if (r.code === -1 && /ENOENT|not found|not recognized/i.test(text)) return INSTALL_HINTS.ssh;
    if (/Permission denied/i.test(text)) return "기기가 이 컴퓨터의 SSH 키를 받아 주지 않았어요. 연결 앱은 비밀번호를 쓰지 않아요. 사용자에게 터미널에서 `ssh-copy-id <host>`(또는 기기의 ~/.ssh/authorized_keys에 공개 키 추가)로 키 로그인을 먼저 열어 달라고 안내해 주세요.";
    if (/Host key verification failed|authenticity of host/i.test(text)) return "이 기기에 처음 접속하는 것 같아요. 사용자에게 터미널에서 한 번 직접 `ssh <host>`로 접속해 기기의 지문을 확인하고 받아 달라고 안내해 주세요. 연결 앱이 대신 받아 주지 않아요.";
    if (/Could not resolve|Name or service not known|No route to host|timed out|Connection refused/i.test(text)) return "기기를 찾지 못했어요. 기기가 켜져 있고 같은 네트워크에 있는지, 주소가 맞는지, 기기에서 SSH가 켜져 있는지 사용자에게 확인해 달라고 해 주세요.";
    return `SSH 접속이 안 됐어요: ${tail(text, 400)}`;
  }
  function hostOf(op, value) {
    if (typeof value !== "string" || !HOST.test(value)) return { error: fail(op, "기기 주소가 이상해요. 사용자가 알려 준 SSH 주소(예: pi@raspberrypi.local)나 ~/.ssh/config의 이름만 써 주세요.") };
    return { host: value };
  }
  async function reach(op, host) {
    const allowed = await ask("device", `connect:${host}`, `같은 네트워크의 기기 ${host} 에 SSH로 접속해요`, "이 컴퓨터의 기존 SSH 키와 설정을 써요. 비밀번호는 쓰지 않아요.");
    if (!allowed.ok) { activity.denied.push({ what: `기기 접속 (${host})`, why: allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요" }); return { error: { ok: false, text: allowed.message } }; }
    return {};
  }

  async function deviceCheck(args) {
    const op = "device_check";
    const h = hostOf(op, args.host); if (h.error) return h.error;
    const go = await reach(op, h.host); if (go.error) return go.error;
    onStatus("기기에 접속해 보는 중");
    const r = await run("ssh", sshArgs(h.host, "uname -srm; head -n 2 /etc/os-release 2>/dev/null"), { timeoutMs: TIME.ssh });
    if (r.code !== 0) return fail(op, sshProblem(r), `기기 접속 실패: ssh ${h.host}`);
    note(op, true, `기기 접속 확인: ssh ${h.host}`);
    return { ok: true, text: `${h.host} 에 접속돼요.\n${tail(r.stdout, 400)}` };
  }

  async function deviceInstall(args) {
    const op = "device_install";
    const h = hostOf(op, args.host); if (h.error) return h.error;
    const folder = folderOf(op, args.folder, { prefix: "linux/" }); if (folder.error) return folder.error;
    const script = args.script ?? "install.sh";
    if (typeof script !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,60}$/.test(script) || !inside(folder.full, join(folder.full, script), { platform }) || !existsSync(join(folder.full, script))) return fail(op, `${folder.rel}/${String(script).slice(0, 60)} 가 없어요. 먼저 설치 스크립트를 만들어 주세요.`);
    let manifest; try { manifest = deviceManifest(folder.full); } catch (error) { return fail(op, error?.message ?? String(error)); }
    const body = readFileSync(join(folder.full, script), "utf8");
    const risky = classifyCommand(body);
    // 기기 쪽 폴더 이름은 영문·숫자로만 짓는다(따옴표 안에 넣어도 안전하게). 한글 이름의 프로젝트끼리 겹치지 않게 프로젝트 ID 앞자리를 붙인다.
    const named = slugOf(job.projectName ?? ""); const idPart = String(job.projectId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();
    const remote = `dalgrak/${[named === "board" ? "project" : named, idPart].filter(Boolean).join("-")}/${slugOf(basename(folder.full))}`;
    const allowed = await ask("device", `install:${h.host}:${folder.rel}:${script}:${manifest.hash}`, `${h.host} 에 ${folder.rel}/ 의 파일 ${manifest.files.length}개를 ~/${remote}/ 로 올리고 ${script} 를 실행해요`, `올릴 파일: ${manifest.files.slice(0, 20).map((f) => f.path).join(", ")}${manifest.files.length > 20 ? " …" : ""}\n${risky.level !== "plain" ? `주의: 스크립트에 '${risky.reason}'에 해당하는 명령이 있어요.\n` : ""}── ${script} ──\n${body.split("\n").slice(0, 80).join("\n")}${body.split("\n").length > 80 ? "\n… (뒤가 더 있어요. 작업 폴더에서 파일을 열어 끝까지 확인해 주세요)" : ""}`);
    if (!allowed.ok) { activity.denied.push({ what: `기기에 설치 (${h.host}, ${folder.rel}/${script})`, why: allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요" }); return { ok: false, text: allowed.message }; }
    onStatus("기기에 파일을 올리는 중");
    const made = await run("ssh", sshArgs(h.host, `mkdir -p '${remote}'`), { timeoutMs: TIME.ssh });
    if (made.code !== 0) return fail(op, sshProblem(made), `기기 접속 실패: ssh ${h.host}`);
    // 보낼 폴더를 현재 폴더로 두고 "."을 보낸다(윈도우의 C:\… 를 scp가 기기 주소로 읽지 않게).
    const copied = await beat("기기에 파일을 올리고 있어요", run("scp", ["-r", "-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", ".", `${h.host}:${remote}/`], { timeoutMs: TIME.copy, cwd: folder.full }));
    if (copied.code !== 0) return fail(op, `파일을 올리지 못했어요: ${tail(`${copied.stdout}\n${copied.stderr}`, 600)}`, `파일 올리기 실패: scp → ${h.host}:~/${remote}/`);
    onStatus("기기에서 설치 스크립트를 실행하는 중");
    const ran = await withHeartbeat(say, (m) => `기기에서 설치 스크립트를 실행하고 있어요 (${m}분 지남).`, run("ssh", sshArgs(h.host, `cd '${remote}' && sh './${script}'`), { timeoutMs: TIME.install }));
    const ok = ran.code === 0;
    note(op, ok, `${ok ? "기기에 설치함" : "기기 설치 실패"}: scp ${folder.rel}/ → ${h.host}:~/${remote}/ 그리고 ssh ${h.host} "cd ~/${remote} && sh ./${script}"${ok ? "" : ` (종료 코드 ${ran.code ?? "시간 초과"})`}`);
    return { ok, text: `${ok ? "설치 스크립트가 끝났어요" : `설치 스크립트가 실패했어요 (종료 코드 ${ran.code ?? "시간 초과"})`} (${h.host}:~/${remote}/${script}).\n${tail(`${ran.stdout}\n${ran.stderr}`, 3500)}\n${ok ? "스크립트가 끝난 것과 서비스가 제대로 도는 것은 달라요. device_logs로 서비스 상태를 확인하세요." : "sudo가 비밀번호를 물어 멈췄다면, 사용자가 기기에서 직접 실행해야 해요. 그 방법을 안내해 주세요."}` };
  }

  async function deviceLogs(args) {
    const op = "device_logs";
    const h = hostOf(op, args.host); if (h.error) return h.error;
    if (typeof args.unit !== "string" || !UNIT.test(args.unit)) return fail(op, "서비스 이름이 이상해요.");
    const go = await reach(op, h.host); if (go.error) return go.error;
    const n = Math.min(200, Math.max(1, Number.isInteger(args.lines) ? args.lines : 40));
    const r = await run("ssh", sshArgs(h.host, `systemctl status --no-pager -n 0 '${args.unit}'; journalctl -u '${args.unit}' -n ${n} --no-pager`), { timeoutMs: TIME.ssh });
    if (r.code === 255 || r.code === -1) return fail(op, sshProblem(r), `기기 접속 실패: ssh ${h.host}`);
    note(op, true, `기기의 서비스 기록 읽음: ssh ${h.host} (${args.unit})`);
    return { ok: true, text: tail(`${r.stdout}\n${r.stderr}`, 5000) || "아무 기록도 없어요." };
  }

  /** Claude Code가 물어 온 허락: 막을 것은 막고, 나머지는 연결 앱 창에서 사람에게 묻는다 */
  async function permission(args) {
    const tool = String(args.tool_name ?? ""); const input = args.input && typeof args.input === "object" ? args.input : {};
    const deny = (what, why, message) => { if (!activity.denied.some((d) => d.what === what)) activity.denied.push({ what, why }); return { ok: true, decision: { behavior: "deny", message } }; };
    if (tool === "Bash" || tool === "PowerShell") {
      const command = String(input.command ?? "");
      const seen = classifyCommand(command);
      if (seen.level === "block") return deny(command, `막은 명령이에요 (${seen.reason})`, `연결 앱이 막은 명령이에요 (${seen.reason}). 이 명령은 쓰지 않아요. 모양을 바꿔 다시 시도하지 말고 다른 방법을 찾거나 사용자에게 알려 주세요.`);
      const allowed = await ask("command", command, command, seen.level === "confirm" ? `확인이 필요한 이유: ${seen.reason}` : "허용 목록에 없는 명령이에요. 작업 폴더 밖을 건드리거나 인터넷으로 무언가를 보내지 않는지 봐 주세요.");
      if (!allowed.ok) return deny(command, allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요", allowed.message);
      return { ok: true, decision: { behavior: "allow", updatedInput: input } };
    }
    const path = input.file_path ?? input.path ?? input.notebook_path;
    if (typeof path === "string") {
      const where = inside(dir, path, { platform }) ? "보호된 파일(설정·깃·도구 설정)이라" : "작업 폴더 밖이라";
      return deny(`${tool} ${path}`, `${where} 하지 않았어요`, `${where} 연결 앱이 허락하지 않아요: ${path}. 작업 폴더(${dir}) 안의 보통 파일만 만들고 고쳐 주세요.`);
    }
    const label = `${tool} ${JSON.stringify(input).slice(0, 300)}`;
    const allowed = await ask("command", label, label, "Claude Code가 허락을 물어 온 일이에요.");
    if (!allowed.ok) return deny(label, allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요", allowed.message);
    return { ok: true, decision: { behavior: "allow", updatedInput: input } };
  }

  /**
   * Codex가 샌드박스 밖에서 실행하려고 허락을 물어 온 명령(codex.mjs의 codexApproval).
   * 막는 명령은 묻지 않고 거절하고, 나머지는 연결 앱 창에서 사람에게 묻는다. 허락하면 그 명령은 샌드박스 밖에서 돈다.
   * "항상"으로 허락한 것은 Claude Code의 명령 허락과 따로 기억한다(샌드박스 밖 실행이라 무게가 다르다).
   * 이 길은 우체통(AI가 부르는 도구)으로는 열리지 않는다. 연결 앱 본체만 부른다.
   */
  async function permitCommand(command, { reason = "", cwd = "" } = {}) {
    const text = String(command ?? "").trim();
    const refuse = (why) => { if (!activity.denied.some((d) => d.what === text)) activity.denied.push({ what: text, why }); return { allow: false }; };
    if (!text) return { allow: false };
    if (text.length > 4000) return refuse("명령이 너무 길어 확인할 수 없어 하지 않았어요");
    const seen = classifyCommand(text);
    if (seen.level === "block") return refuse(`막은 명령이에요 (${seen.reason})`);
    if (cwd && !inside(dir, cwd, { platform })) return refuse("작업 폴더 밖에서 실행하려는 명령이라 하지 않았어요");
    const why = String(reason).replace(/\s+/g, " ").trim().slice(0, 300);
    const allowed = await ask("command", `codex-outside-sandbox:${text}`, text, [
      "Codex가 샌드박스 밖에서 실행하려는 명령이에요. 허락하면 이 명령은 울타리 없이 돌아요(작업 폴더 밖 쓰기와 인터넷 연결이 될 수 있어요).",
      seen.level === "confirm" ? `확인이 필요한 이유: ${seen.reason}` : "",
      why ? `Codex가 적은 이유: ${why}` : ""
    ].filter(Boolean).join("\n"));
    if (!allowed.ok) return refuse(allowed.how === "denied" ? "사용자가 허락하지 않았어요" : "확인을 받지 못했어요");
    return { allow: true };
  }

  const strip = ({ ok, text }) => ({ ok, text });
  return {
    permitCommand,
    async handle(op, args) {
      if (op === PERMISSION_TOOL.name) return permission(args);
      if (op === "bench_ports") { const found = await ports(); if (found.error) return found.error; note(op, true, `연결된 보드 찾기: ${found.list.length}개`); return { ok: true, text: found.list.length ? `연결된 포트:\n${found.list.map((p) => `- ${p.address}${p.board ? ` · ${p.board}` : ""}${p.label ? ` · ${p.label}` : ""}`).join("\n")}` : "연결된 보드가 보이지 않아요. USB 데이터 케이블로 꽂혀 있는지 사용자에게 확인해 달라고 해 주세요." }; }
      if (op === "bench_compile") return strip(await compile(args));
      if (op === "bench_upload") return strip(await upload(args));
      if (op === "bench_serial") return strip(await serial(args));
      if (op === "bench_library") return strip(await library(args));
      if (op === "device_check") return strip(await deviceCheck(args));
      if (op === "device_install") return strip(await deviceInstall(args));
      if (op === "device_logs") return strip(await deviceLogs(args));
      return { ok: false, text: `모르는 일이에요: ${String(op).slice(0, 60)}` };
    }
  };
}
