import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

// 코딩 권한의 울타리. 세 가지를 정한다.
//   1) 경로: 작업 폴더 안인가 (심볼릭 링크를 풀어서 본다)
//   2) 명령: 절대 하지 않는 것(block) / 사람에게 물어야 하는 것(confirm) / 그 밖
//   3) Claude Code에 넘길 권한 설정 (설치된 CLI 2.1.337의 `claude --help`와
//      code.claude.com/docs 의 cli-reference·permissions·permission-modes·sandboxing·settings-reference를 보고 썼다)
//
// 명령 글자를 보고 막는 규칙은 울타리가 아니다(Claude Code 문서도 그렇게 적는다: `sh -c 'rm …'`은
// `Bash(rm *)`에 걸리지 않는다). 진짜 울타리는 맥·리눅스에서는 Claude Code의 샌드박스(작업 폴더 밖 쓰기와
// 네트워크를 운영체제가 막음)이고, 샌드박스가 없는 곳(윈도우, bubblewrap이 없는 리눅스)에서는
// "읽기 전용이 아닌 모든 명령은 사람에게 묻는다"이다.

// ── 경로 ────────────────────────────────────────────────────────────────────

/** 링크를 모두 푼 진짜 경로. 맥의 /var는 /private/var의 링크다 */
export function real(path) {
  let current = resolve(path);
  const tail = [];
  // 아직 없는 파일은 가장 가까운 있는 폴더까지 올라가 그 폴더의 진짜 경로를 본다.
  while (!existsSync(current)) { const up = dirname(current); if (up === current) break; tail.unshift(current.slice(up.length).replace(/^[\\/]/, "")); current = up; }
  let base; try { base = realpathSync(current); } catch { base = current; }
  return tail.length ? resolve(base, ...tail) : base;
}
const norm = (path, platform) => (platform === "win32" ? path.toLowerCase() : path);

/** path가 dir 안(또는 dir 자신)인가. 상대 경로는 dir 기준 */
export function inside(dir, path, { platform = process.platform } = {}) {
  if (typeof path !== "string" || !path || path.includes("\0")) return false;
  const root = norm(real(dir), platform);
  const target = norm(real(isAbsolute(path) ? path : resolve(dir, path)), platform);
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** 작업 폴더 안의 상대 경로로 바꾼다. 밖이거나 이상하면 null */
export function relInside(dir, path, options) {
  if (typeof path !== "string" || !path.trim() || isAbsolute(path) && !inside(dir, path, options)) return null;
  if (!inside(dir, path, options)) return null;
  const root = real(dir); const target = real(isAbsolute(path) ? path : resolve(dir, path));
  return target === root ? "." : target.slice(root.length + 1).split(sep).join("/");
}

// ── 명령 ────────────────────────────────────────────────────────────────────

/** 절대 하지 않는 것: 관리자 권한, 디스크·전원, 자동 실행 등록, 밖으로 올리기 */
const BLOCK = {
  sudo: "관리자 권한으로 실행", su: "다른 사용자로 실행", doas: "관리자 권한으로 실행", runas: "관리자 권한으로 실행", pkexec: "관리자 권한으로 실행",
  mkfs: "디스크 포맷", dd: "디스크에 직접 쓰기", fdisk: "디스크 나누기", diskutil: "디스크 다루기", diskpart: "디스크 다루기", format: "디스크 포맷",
  shutdown: "컴퓨터 끄기", reboot: "컴퓨터 다시 켜기", halt: "컴퓨터 끄기", poweroff: "컴퓨터 끄기",
  crontab: "자동 실행 등록", launchctl: "자동 실행 등록", schtasks: "자동 실행 등록", systemctl: "이 컴퓨터의 서비스 바꾸기", reg: "레지스트리 바꾸기", defaults: "시스템 설정 바꾸기",
  passwd: "비밀번호 바꾸기", "ssh-keygen": "SSH 키 만들기·바꾸기", "ssh-add": "SSH 키 다루기", security: "키체인 다루기"
};
const BLOCK_PAIRS = [["git", "push", "코드를 밖으로 올리기"], ["npm", "publish", "패키지를 밖으로 올리기"], ["gh", "", "GitHub에 쓰기"], ["twine", "", "패키지를 밖으로 올리기"]];

/** 사람에게 묻는 것: 지우기, 권한, 네트워크, 프로세스 끄기, 안을 들여다볼 수 없는 실행 */
const CONFIRM = {
  rm: "지우기", rmdir: "지우기", del: "지우기", rd: "지우기", erase: "지우기", unlink: "지우기", shred: "지우기", "remove-item": "지우기", ri: "지우기",
  chmod: "권한 바꾸기", chown: "권한 바꾸기", chgrp: "권한 바꾸기", icacls: "권한 바꾸기", attrib: "권한 바꾸기", takeown: "권한 바꾸기",
  curl: "인터넷 연결", wget: "인터넷 연결", ssh: "다른 컴퓨터에 접속", scp: "다른 컴퓨터로 파일 보내기", sftp: "다른 컴퓨터로 파일 보내기", rsync: "다른 컴퓨터로 파일 보내기",
  nc: "인터넷 연결", ncat: "인터넷 연결", netcat: "인터넷 연결", telnet: "인터넷 연결", ftp: "인터넷 연결", "invoke-webrequest": "인터넷 연결", iwr: "인터넷 연결", "invoke-restmethod": "인터넷 연결", irm: "인터넷 연결",
  kill: "프로세스 끄기", pkill: "프로세스 끄기", killall: "프로세스 끄기", taskkill: "프로세스 끄기",
  eval: "안을 볼 수 없는 실행", xargs: "안을 볼 수 없는 실행", sh: "안을 볼 수 없는 실행", bash: "안을 볼 수 없는 실행", zsh: "안을 볼 수 없는 실행", cmd: "안을 볼 수 없는 실행", powershell: "안을 볼 수 없는 실행", pwsh: "안을 볼 수 없는 실행"
};
const CONFIRM_PAIRS = [["git", "clean", "지우기"], ["git", "reset", "되돌리기"], ["git", "clone", "인터넷 연결"], ["git", "fetch", "인터넷 연결"], ["git", "pull", "인터넷 연결"], ["pip", "install", "패키지 받기(인터넷)"], ["pip3", "install", "패키지 받기(인터넷)"], ["npm", "install", "패키지 받기(인터넷)"], ["npm", "i", "패키지 받기(인터넷)"], ["npx", "", "패키지 받아 실행(인터넷)"], ["find", "-delete", "지우기"], ["find", "-exec", "안을 볼 수 없는 실행"]];
const WRAPPERS = new Set(["timeout", "time", "nice", "nohup", "stdbuf", "command", "builtin", "noglob", "env"]);

/** 명령 줄을 하위 명령으로 나눈다(&&, ||, ;, |, 줄바꿈, $( ), 백틱). 따옴표 안은 나누지 않는다 */
export function splitCommands(command) {
  const parts = []; let current = ""; let quote = null;
  const text = String(command ?? "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { current += c; if (c === quote && text[i - 1] !== "\\") quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; current += c; continue; }
    if (c === "\n" || c === ";" || c === "|" || c === "&" || c === "`" || (c === "$" && text[i + 1] === "(") || c === "(" || c === ")" || c === "{" || c === "}") { if (current.trim()) parts.push(current.trim()); current = ""; continue; }
    current += c;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function words(sub) {
  const all = sub.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  let i = 0;
  // 앞의 변수 대입(FOO=bar)과 감싸는 명령(timeout 5, env)을 걷어 낸다.
  for (;;) {
    const w = all[i]; if (w === undefined) break;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue; }
    const base = w.replace(/^["']|["']$/g, "").split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
    if (WRAPPERS.has(base)) { i++; while (all[i] !== undefined && /^(-|\d)/.test(all[i])) i++; continue; }
    break;
  }
  return all.slice(i).map((w) => w.replace(/^["']|["']$/g, ""));
}

/**
 * 명령을 본다. { level: "block" | "confirm" | "plain", reason }
 * block = 물어보지도 않고 하지 않는다. confirm = 사람에게 묻는다. plain = 특별히 위험해 보이지 않는다
 * (그래도 샌드박스가 없으면 읽기 전용이 아닌 명령은 Claude Code가 물어 온다).
 */
export function classifyCommand(command) {
  let found = { level: "plain", reason: "" };
  for (const sub of splitCommands(command)) {
    const w = words(sub);
    if (!w.length) continue;
    const name = w[0].split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    const rest = w.slice(1).map((x) => x.toLowerCase());
    if (Object.hasOwn(BLOCK, name)) return { level: "block", reason: BLOCK[name] };
    if (name.startsWith("mkfs")) return { level: "block", reason: BLOCK.mkfs };
    for (const [a, b, why] of BLOCK_PAIRS) if (name === a && (!b || rest.includes(b))) return { level: "block", reason: why };
    if (Object.hasOwn(CONFIRM, name)) found = { level: "confirm", reason: CONFIRM[name] };
    for (const [a, b, why] of CONFIRM_PAIRS) if (name === a && (!b || rest.includes(b))) found = { level: "confirm", reason: why };
    if (/^(python3?|node|ruby|perl|php)$/.test(name) && rest.some((x) => x === "-c" || x === "-e")) found = { level: "confirm", reason: "안을 볼 수 없는 실행" };
  }
  if (found.level === "plain" && />\s*(\/dev\/(sd|disk|nvme)|~|\/etc|\/usr|\/bin|\/System|[A-Za-z]:\\Windows)/.test(String(command))) found = { level: "confirm", reason: "작업 폴더 밖에 쓰기" };
  return found;
}

// ── Claude Code에 넘길 권한 ─────────────────────────────────────────────────

const bashRule = (name, second) => `Bash(${name}${second ? ` ${second}` : ""} *)`;
/** deny 규칙: 흔한 모양을 일찍 막는다(방어의 한 겹일 뿐, 울타리는 샌드박스와 사람 확인이다) */
export const DENY_RULES = Object.freeze([
  ...Object.keys(BLOCK).map((name) => bashRule(name)),
  ...BLOCK_PAIRS.map(([a, b]) => bashRule(a, b)),
  // 로그인 정보와 열쇠는 읽지도 못하게 한다(파일 도구). 경로 규칙은 permissions 문서의 Read 규칙 문법: ~/ 는 홈 폴더.
  "Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(~/.config/dalgrak-helper/**)", "Read(~/.claude/.credentials.json)", "Read(~/.codex/**)", "Read(~/.gnupg/**)", "Read(~/.netrc)", "Read(~/.npmrc)", "Read(**/.env)", "Read(**/.env.*)"
]);
/** ask 규칙: 지우기·권한·네트워크는 샌드박스 안이어도, 자동 승인 모드여도 사람에게 묻는다 */
export const ASK_RULES = Object.freeze([
  ...Object.keys(CONFIRM).filter((name) => /^[a-z0-9-]+$/.test(name)).map((name) => bashRule(name)),
  ...CONFIRM_PAIRS.filter(([, b]) => b && !b.startsWith("-")).map(([a, b]) => bashRule(a, b)),
  "Bash(dangerouslyDisableSandbox:true)"
]);

/** 이 컴퓨터에서 Claude Code의 샌드박스를 쓸 수 있는가. 문서: 맥은 기본(Seatbelt), 리눅스·WSL2는 bubblewrap과 socat이 있어야 하고, 윈도우는 안 된다 */
export function sandboxAvailable({ platform = process.platform, has = (name) => spawnSync("which", [name], { stdio: "ignore", timeout: 5000 }).status === 0 } = {}) {
  if (process.env.DALGRAK_SANDBOX === "off") return false;
  if (platform === "darwin") return true;
  if (platform === "linux") { try { return has("bwrap") && has("socat"); } catch { return false; } }
  return false;
}

/**
 * `--settings`로 넘기는 설정. 키 이름은 settings-reference 문서에서 확인했다:
 * permissions.{ask,deny,blockReadsOutsideWorkingDirectories,blockWritesOutsideWorkingDirectories(v2.1.314+),disableBypassPermissionsMode},
 * sandbox.{enabled,autoAllowBashIfSandboxed,allowUnsandboxedCommands,failIfUnavailable}.
 */
export function claudeCodingSettings({ sandbox }) {
  return {
    permissions: {
      ask: [...ASK_RULES],
      deny: [...DENY_RULES],
      blockWritesOutsideWorkingDirectories: true,
      blockReadsOutsideWorkingDirectories: true,
      disableBypassPermissionsMode: "disable"
    },
    // 샌드박스 안의 명령은 묻지 않고 돌린다(작업 폴더 밖 쓰기·네트워크는 운영체제가 막는다). 샌드박스 밖 재시도는 끈다.
    ...(sandbox ? { sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, failIfUnavailable: true } } : {})
  };
}

/** 코딩 턴에서 Claude Code가 쓸 기본 도구. 맥·리눅스의 기본 묶음에는 Glob·Grep이 없다(문서 --tools 항목) */
export const codingTools = ({ platform = process.platform, web = "WebSearch" } = {}) => [...(platform === "win32" ? ["Read", "Write", "Edit", "Glob", "Grep", "Bash"] : ["Read", "Write", "Edit", "Bash"]), ...web.split(",")].join(",");

/** `claude --help`에 그 옵션이 있는가 (버전마다 다른 옵션을 지어내 넘기지 않기 위해) */
export function claudeFeatures(helpText) {
  const text = String(helpText ?? "");
  return { permissionPrompts: text.includes("--permission-prompts"), settings: text.includes("--settings"), settingSources: text.includes("--setting-sources"), resume: text.includes("--resume"), sessionId: text.includes("--session-id"), replay: text.includes("--replay-user-messages"), streamInput: text.includes("--input-format") };
}
