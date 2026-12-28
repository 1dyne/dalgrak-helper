import { open, readFile, rm, stat, utimes, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

// 펌웨어 도구 상자(arduino 폴더)를 두 곳이 함께 쓴다: 화면의 '올리기'(compile.mjs)와 AI의 작업대(bench.mjs).
// 한쪽이 보드 지원 파일을 갈아 끼우는 동안 다른 쪽이 컴파일하면 "esp_event.h를 찾을 수 없음" 같은,
// 코드와 상관없는 오류가 난다. 그래서 설치는 혼자, 컴파일은 여럿이 함께 하되 둘이 겹치지 않게 한다.

/** 설치된 버전이 서로 달라 번갈아 지웠다 까는 일이 없게, 버전을 모르는 요청도 서버(firmware-shared.ts)와 같은 버전으로 맞춘다 */
export const PINNED_CORES = Object.freeze({ "esp32:esp32": "3.3.13" });

const boxes = new Map();
const boxOf = (dir) => { let b = boxes.get(dir); if (!b) boxes.set(dir, b = { using: 0, installing: false, line: [] }); return b; };
function step(b) {
  while (b.line.length) {
    const next = b.line[0];
    if (b.installing || (next.install && b.using)) return;
    b.line.shift();
    if (next.install) b.installing = true; else b.using++;
    next.go();
  }
}
async function enter(dir, install, onWait) {
  const b = boxOf(dir);
  let waiting = true; let waited = false;
  const turn = new Promise((go) => b.line.push({ install, go: () => { waiting = false; go(); } }));
  step(b);
  if (waiting) { waited = true; await onWait?.(); }
  await turn;
  return Object.assign(() => { if (install) b.installing = false; else b.using--; step(b); }, { waited });
}

/** 도구를 쓰는 동안(컴파일). 설치가 끝나기를 기다렸다가 시작한다 */
export async function usingTools(deps, work) {
  const leave = await enter(deps.arduinoDir, false, () => deps.say("다른 작업이 보드 도구를 설치하는 중이라, 끝나면 이어서 해요."));
  try { return await work(); } finally { leave(); }
}
/** 도구를 바꾸는 동안(내려받기·설치). 컴파일이 끝나기를 기다렸다가 혼자 한다. 다른 창의 연결 앱과도 겹치지 않는다. work(기다렸나): 기다렸으면 그사이 다른 쪽이 해 두었을 수 있다 */
export async function installingTools(deps, work) {
  const leave = await enter(deps.arduinoDir, true, () => deps.say("다른 작업이 보드 도구를 쓰는 중이라, 끝나면 이어서 해요."));
  let unlock = null;
  try { unlock = await deps.lockFile?.(); return await work(leave.waited || !!unlock?.waited); } finally { await unlock?.(); leave(); }
}

/** 잠금 파일. 가진 쪽이 살아 있는 동안 시각을 새로 적고, 3분 조용하면 꺼진 것으로 보고 넘겨받는다 */
export async function lockFile(dir, { say = async () => {}, staleMs = 180_000, everyMs = 1500, maxMs = 45 * 60_000 } = {}) {
  const path = join(dir, "install.lock");
  const mine = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  await mkdir(dirname(path), { recursive: true });
  const started = Date.now(); let told = false;
  for (;;) {
    try { const f = await open(path, "wx", 0o600); await f.writeFile(mine); await f.close(); break; }
    catch (error) {
      if (error?.code !== "EEXIST" && error?.code !== "EPERM" && error?.code !== "EBUSY") throw error;
      const s = await stat(path).catch(() => null);
      if (s && Date.now() - s.mtimeMs > staleMs) { await rm(path, { force: true }).catch(() => {}); continue; }
      if (Date.now() - started > maxMs) throw new Error("다른 연결 앱 창이 보드 도구를 설치하고 있어요. 그 창이 끝난 뒤 다시 눌러 주세요.");
      if (!told) { told = true; await say("다른 연결 앱 창이 보드 도구를 설치하는 중이라, 끝나면 이어서 해요."); }
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }
  const beat = setInterval(() => { const now = new Date(); utimes(path, now, now).catch(() => {}); }, 30_000);
  beat.unref?.();
  const unlock = async () => { clearInterval(beat); if ((await readFile(path, "utf8").catch(() => null)) === mine) await rm(path, { force: true }).catch(() => {}); };
  return Object.assign(unlock, { waited: told });
}

// ── 보드 지원 파일이 다 들어 있나 ───────────────────────────────────────────

const CHIPS = ["esp32", "esp32s3", "esp32c3"];
/**
 * 목록에는 '설치됨'인데 빠진 파일. 설치하다 창이 닫히거나 백신이 지우면 이렇게 된다.
 * 다 있거나 확인할 줄 모르는 코어면 빈 배열
 */
export async function missingCoreFiles({ arduinoDir, exists, listDir }, core, version) {
  if (core !== "esp32:esp32" || !version) return [];
  const root = join(arduinoDir, "data", "packages", "esp32");
  const missing = [];
  const need = (label, ok) => { if (!ok) missing.push(label); };
  const hw = join(root, "hardware", "esp32", version);
  for (const file of ["platform.txt", "boards.txt", join("cores", "esp32", "Arduino.h"), join("cores", "esp32", "esp_arduino_version.h"), join("tools", "partitions", "boot_app0.bin")]) need(file.split(/[\\/]/).pop(), exists(join(hw, file)));
  const versions = (tool) => listDir(join(root, "tools", tool)).catch(() => []);
  const event = join("include", "esp_event", "include", "esp_event.h");
  // 3.3.6부터 칩마다 따로(esp32s3-libs), 그 전에는 한 묶음(esp32-arduino-libs/<버전>/<칩>)이다
  const bundle = await versions("esp32-arduino-libs");
  for (const chip of CHIPS) {
    const own = await versions(`${chip}-libs`);
    need(`${chip} esp_event.h`, own.some((v) => exists(join(root, "tools", `${chip}-libs`, v, event))) || bundle.some((v) => exists(join(root, "tools", "esp32-arduino-libs", v, chip, event))));
  }
  return missing;
}

const CORE_HEADER = /fatal error: ((?:Arduino|pins_arduino|sdkconfig|esp32-hal(?:-[a-z0-9-]+)?|esp_arduino_version|esp_event|esp_err|esp_log|esp_system|esp_idf_version|freertos\/FreeRTOS)\.h): No such file/;
/** 컴파일 기록에서, 코드가 아니라 보드 지원 파일 쪽에서 못 찾은 파일의 이름. 없으면 null */
export const missingCoreHeader = (log) => String(log ?? "").match(CORE_HEADER)?.[1] ?? null;
