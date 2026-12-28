import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { win32 } from "node:path";

// 펌웨어 도구(arduino-cli·컴파일러)를 둘 자리를 고른다.
//
// 보통은 앱 폴더(~/.config/dalgrak-helper/arduino) 그대로다. 윈도에서 사용자 이름이 한글이면 그 경로에 한글이 들어가고,
// ESP32 컴파일러는 그런 경로에 결과 파일을 만들지 못한다("Invalid argument"). 너무 긴 경로(260자 제한)도 같다.
// 그때만 ProgramData 아래에 이 사용자만 쓰는 짧은 영문 폴더를 만들고, 받아 둔 도구가 있으면 옮긴다(1GB를 다시 받지 않게).
// 만들 수 없으면 윈도의 짧은 이름(8.3)을 쓴다. 그것도 없으면 원래 자리다: 그 뒤의 실패는 코드 탓으로 말하지 않는다(toolTrouble).

/** 컴파일러가 다룰 수 있는 경로인가 */
export const plainPath = (p, max = 60) => /^[\x20-\x7e]+$/.test(String(p)) && String(p).length <= max;

const spawnText = (cmd, args, options = {}) => { const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: 20_000, shell: false, ...options }); return r.status === 0 ? String(r.stdout ?? "") : null; };
const SYSTEM = "S-1-5-18";

/**
 * @param {{ base: string, platform?: string, env?: object, read?: () => string|undefined, remember?: (dir: string) => void, sys?: object }} o
 *   read/remember: 한 번 고른 자리를 기억한다. sys: 바깥 세계(테스트는 가짜를 넣는다)
 */
export function pickToolHome({ base, platform = process.platform, env = process.env, read = () => undefined, remember = () => {}, sys = {} }) {
  if (platform !== "win32" || plainPath(base)) return base;
  const { exists = existsSync, mkdir = mkdirSync, rename = renameSync, rm = rmSync, run = spawnText, name = () => `dalgrak-${randomBytes(4).toString("hex")}` } = sys;
  const known = read();
  if (known && plainPath(known) && exists(known)) return known;
  const system = win32.join(env.SystemRoot || env.windir || "C:\\Windows", "System32");
  const shared = env.ProgramData || "C:\\ProgramData";
  if (plainPath(shared, 40)) {
    const dir = win32.join(shared, name());
    let made = false;
    try {
      mkdir(dir); made = true; // 이미 있으면 실패한다: 남이 만들어 둔 폴더의 프로그램을 실행하지 않는다
      // ProgramData는 이 컴퓨터의 다른 사용자도 파일을 넣을 수 있다. 여기 든 것은 실행되므로 나와 시스템만 열 수 있게 잠근다
      const sid = run(win32.join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"])?.match(/S-1-[0-9-]+/)?.[0];
      if (!sid || run(win32.join(system, "icacls.exe"), [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, `*${SYSTEM}:(OI)(CI)F`]) === null) throw new Error("lock");
      for (const part of ["data", "staging", "user", "arduino-cli-1.6.0"]) { try { if (exists(win32.join(base, part))) rename(win32.join(base, part), win32.join(dir, part)); } catch { /* 쓰는 중이거나 다른 드라이브면 새로 받는다 */ } }
      remember(dir);
      return dir;
    } catch { if (made) try { rm(dir, { recursive: true, force: true }); } catch { /* 빈 폴더가 남을 뿐이다 */ } }
  }
  try {
    mkdir(base, { recursive: true });
    const short = run(env.ComSpec || win32.join(system, "cmd.exe"), ["/d", "/c", `for %I in ("${base}") do @echo %~sI`], { windowsVerbatimArguments: true })?.trim();
    if (short && plainPath(short) && exists(short)) return short;
  } catch { /* 짧은 이름을 안 만드는 드라이브 */ }
  return base;
}

/** 코드가 아니라 이 컴퓨터의 도구가 멈춘 글인가. 소스의 줄을 짚은 오류가 하나라도 있으면 코드 쪽으로 본다 */
export function toolTrouble(log) {
  const lines = String(log ?? "").split(/\r?\n/);
  const trouble = /Invalid argument|cannot create temporary|cannot open output file|opening (?:output|dependency) file|CreateProcess|No space left|Permission denied|Access is denied|cannot find the path|지정된 (?:경로|파일)/i;
  if (!lines.some((l) => trouble.test(l))) return false;
  return !lines.some((l) => /\.(?:ino|h|hpp|c|cc|cpp|S):\d+(?::\d+)?:.*error:/i.test(l) && !trouble.test(l));
}
export const TOOL_TROUBLE_TEXT = "이 컴퓨터의 컴파일 도구가 결과 파일을 만들지 못했어요. 코드 문제가 아니에요.";
