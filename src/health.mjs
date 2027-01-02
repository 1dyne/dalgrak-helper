import { appendFileSync, closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeAvailable, claudeLoggedIn } from "./claude-code.mjs";
import * as openai from "./openai-auth.mjs";
import { configDir, read, write } from "./store.mjs";

// 연결 앱의 상태 한 가지. 달그락 화면이 이것 하나만 보고 "연결됨 · 다시 연결 중 · 로그인 필요 · 업데이트 중"을 그린다.
//   ok        답할 수 있다
//   login     AI에 로그인돼 있지 않다(Claude Code 로그인이 풀렸고, ChatGPT 요금제도 연결돼 있지 않다)
//   updating  새 버전으로 바꾸고 다시 켜는 중
// "다시 연결 중"과 "꺼짐"은 서버가 정한다(연결 앱의 소식이 끊긴 것이므로 연결 앱이 알릴 수 없다).
// 이 컴퓨터의 status.json 에도 같은 것을 적는다(dalgrak-helper status, 바탕화면 바로가기가 읽는다). 로그인 정보는 적지 않는다.

export const STATES = ["ok", "login", "updating"];
const STATUS_FILE = "status.json";
const RUN_FILE = "run.json";
const LOG_FILE = "helper.log";
const LOG_MAX = 512 * 1024;

/**
 * 지금 답할 수 있는가. AI 하나라도 되면 ok다.
 * ais: AI마다의 상태. 화면의 마법사가 이것을 보고 "연결됨"을 그린다. claude: ok · login · missing(Claude Code가 없음), chatgpt: ok · login
 * @returns {{ state: "ok"|"login", what?: "claude"|"missing", ais: { claude: string, chatgpt: string } }}
 */
export function checkHealth({ hasClaude = claudeAvailable, loggedIn = claudeLoggedIn, hasChatgpt = () => openai.planEnabled() } = {}) {
  // 로그인 여부를 알 수 없으면(옛 Claude Code) 된다고 본다. 안 되면 그 턴의 실패가 알려 준다.
  const ais = { claude: !hasClaude() ? "missing" : loggedIn() === false ? "login" : "ok", chatgpt: hasChatgpt() ? "ok" : "login" };
  if (ais.chatgpt === "ok" || ais.claude === "ok") return { state: "ok", ais };
  // 답할 AI가 없다. 끄지 않고 켜 둔 채 화면이 할 일을 알리게 한다.
  return { state: "login", what: ais.claude === "missing" ? "missing" : "claude", ais };
}

/** link: connected(서버와 이어짐) · reconnecting(닿지 않아 다시 잇는 중) · signed_out(달그락 로그인이 풀림) */
export function writeStatus(patch) {
  try { write(STATUS_FILE, { ...(read(STATUS_FILE) ?? {}), ...patch, at: new Date().toISOString(), pid: process.pid }); } catch { /* 상태를 못 적어도 일은 한다 */ }
}
export const readStatus = () => read(STATUS_FILE);

// ── 한 대만 켜기 ─────────────────────────────────────────────────────────────
// 같은 컴퓨터에서 뒤에서 도는 것이 이미 있으면 또 켜지 않는다(바로가기를 또 눌렀을 때, 로그인할 때 두 번 불렸을 때).

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; } };
export const RUN_FRESH_MS = 2 * 60_000;
/** 이 컴퓨터에서 이미 돌고 있는 연결 앱. 없으면 null */
export function running({ now = Date.now(), isAlive = alive, self = process.pid } = {}) {
  const run = read(RUN_FILE);
  if (!run?.pid || run.pid === self || !isAlive(run.pid)) return null;
  if (now - new Date(run.beatAt ?? 0).getTime() > RUN_FRESH_MS) return null;
  return run;
}
export const writeRun = (patch = {}) => { try { write(RUN_FILE, { ...(read(RUN_FILE) ?? {}), pid: process.pid, ...patch, beatAt: new Date().toISOString() }); } catch { /* 다음에 */ } };
/**
 * 이 프로세스가 '켜져 있는 연결 앱'이 되겠다고 적는다. 두 번 눌러 거의 함께 뜬 둘이 서로를 못 보고 둘 다 켜지지 않게,
 * 보고 적는 짧은 동안은 한 프로세스만 들어온다(파일을 새로 만드는 데 성공한 쪽).
 * @returns {object|null} 이미 켜져 있는 것. null이면 이쪽이 맡았다
 */
export function claimRun(patch = {}, { waitMs = 5000 } = {}) {
  const lock = join(configDir(), "run.lock");
  const until = Date.now() + waitMs;
  let mine = false;
  read(RUN_FILE); // 폴더가 없으면 만든다
  while (!mine && Date.now() < until) {
    try { closeSync(openSync(lock, "wx")); mine = true; }
    catch {
      // 잠근 채 죽은 것이 남긴 잠금은 치운다(잠그는 동안은 몇 밀리초다)
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { force: true }); } catch { /* 방금 풀렸다 */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    const other = running();
    if (!other) write(RUN_FILE, { pid: process.pid, child: null, ...patch, beatAt: new Date().toISOString() });
    return other;
  } finally { if (mine) { try { rmSync(lock, { force: true }); } catch { /* 다음에 치운다 */ } } }
}
/** 살아 있지만 소식이 멈춘 것(방금 잠에서 깨어난 컴퓨터). 다음 소식까지 기다려 볼 만하다 */
export function sleepy({ isAlive = alive, self = process.pid } = {}) {
  const run = read(RUN_FILE);
  return Boolean(run?.pid && run.pid !== self && isAlive(run.pid));
}
export const clearRun = () => { try { const run = read(RUN_FILE); if (run?.pid === process.pid) write(RUN_FILE, {}); } catch { /* 그만 */ } };

// ── 뒤에서 돌 때의 기록 ──────────────────────────────────────────────────────

export const logPath = () => join(configDir(), LOG_FILE);
/** 뒤에서 돌 때는 창이 없으니 파일에 적는다. 커지면 하나만 남기고 넘긴다. 로그인 정보는 애초에 찍지 않는다 */
export function appendLog(line) {
  try {
    const path = logPath();
    if (existsSync(path) && statSync(path).size > LOG_MAX) renameSync(path, `${path}.1`);
    appendFileSync(path, `${line}\n`, { mode: 0o600 });
  } catch { /* 기록을 못 해도 일은 한다 */ }
}
export function logTail(lines = 12) {
  try { return readFileSync(logPath(), "utf8").trimEnd().split("\n").slice(-lines); } catch { return []; }
}
