import { spawnSync } from "node:child_process";
import { encoded } from "./launchers.mjs";

// 이 컴퓨터에서 이미 돌고 있는 연결 앱을 모두 찾는다(다시 설치할 때 먼저 끈다).
// 0.6.5까지의 연결 앱은 켜져 있다는 표시(run.json)를 남기지 않아서, 프로세스의 명령 줄로 찾는다.
// 내 계정의 프로세스만 본다. 다른 사람의 프로세스는 읽지도 끄지도 못한다.

/** 명령 줄이 '켜져 있는 연결 앱'인가. status 같은 잠깐 쓰는 명령과 도구 서버는 아니다 */
export function isHelperRun(line) {
  const m = /^"?[^"]*?node(?:\.exe)?"?\s+.*?dalgrak-helper(?:\.mjs)?"?(?=\s|$)(.*)$/i.exec(String(line).trim());
  if (!m) return false;
  const words = m[1].trim().split(/\s+/).filter((w) => w && !w.startsWith("--"));
  return words.length === 0 || words[0] === "start";
}

/** 찾는 명령이 내놓은 글(한 줄에 "번호 명령 줄")에서 번호를 고른다 */
export function helperPids(text, { base64 = false, skip = [process.pid, process.ppid] } = {}) {
  return String(text ?? "").split(/\r?\n/).flatMap((line) => {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line); if (!m) return [];
    const pid = Number(m[1]); if (skip.includes(pid)) return [];
    const command = base64 ? Buffer.from(m[2].trim(), "base64").toString("utf8") : m[2];
    return isHelperRun(command) ? [pid] : [];
  });
}

// 윈도우: 한글 경로가 깨지지 않게 명령 줄을 base64로 받는다
const WIN_LIST = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine } | ForEach-Object { \"$($_.ProcessId) \" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.CommandLine)) }";
export function findRuns({ platform = process.platform, run = spawnSync, uid = process.getuid?.() } = {}) {
  try {
    const r = platform === "win32"
      ? run("powershell", encoded(WIN_LIST), { encoding: "utf8", timeout: 30_000, windowsHide: true })
      : run("ps", ["-u", String(uid), "-ww", "-o", "pid=,args="], { encoding: "utf8", timeout: 10_000 });
    return r.status === 0 ? helperPids(r.stdout, { base64: platform === "win32" }) : [];
  } catch { return []; }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** 돌고 있는 연결 앱을 모두 끄고, 꺼질 때까지 잠깐 기다린다. 끈 수를 돌려준다 */
export async function stopAll({ find = findRuns, kill = (pid, signal) => process.kill(pid, signal), isAlive = alive, waitMs = 12_000 } = {}) {
  const pids = find();
  for (const pid of pids) { try { kill(pid, "SIGTERM"); } catch { /* 이미 꺼짐 */ } }
  const until = Date.now() + waitMs;
  while (pids.some(isAlive) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 200));
  for (const pid of pids) if (isAlive(pid)) { try { kill(pid, "SIGKILL"); } catch { /* 그만 */ } }
  return pids.length;
}
