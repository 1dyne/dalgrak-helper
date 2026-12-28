import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";

// 터미널 명령을 치지 않고 켜는 길: 바탕화면 바로가기와, 컴퓨터를 켤 때 함께 켜기.
// 무엇을 어디에 쓸지는 순수 함수가 정하고(테스트한다), 실제로 쓰는 일은 맨 아래 두 함수만 한다.

export const APP_NAME = "달그락 연결 앱";
const LABEL = "app.dalgrak.helper";
export const binPath = () => fileURLToPath(new URL("../bin/dalgrak-helper.mjs", import.meta.url));

// ── 윈도우에서 .cmd로 깔린 프로그램(claude, codex) 실행 ─────────────────────
// npm으로 깐 CLI는 윈도우에서 .cmd 묶음이라 셸(cmd.exe)을 거쳐야 실행된다. 셸을 거칠 때는 명령과 인자를
// 한 줄로 만들어 넘긴다(인자를 따로 주면 Node가 경고를 찍는다). 맥·리눅스에서는 셸 없이 인자 배열로 실행한다.

/** 윈도우 명령줄의 한 칸. 빈 값·공백·따옴표·셸 기호가 있으면 따옴표로 싸고, 따옴표 앞과 끝의 역슬래시는 두 배로 적는다 */
export function winArg(arg) {
  const text = String(arg);
  if (text !== "" && !/[\s"&|<>^()]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * 프로그램을 띄울 때 spawn에 넘길 것.
 * @returns {{ command: string, args: string[], shell: boolean }} 윈도우: 한 줄 명령과 shell: true. 그 밖: 그대로
 */
export function shellLaunch(command, args = [], platform = process.platform) {
  if (platform !== "win32") return { command, args, shell: false };
  return { command: [/\s/.test(command) ? `"${command}"` : command, ...args.map(winArg)].join(" "), args: [], shell: true };
}

/** 윈도우 PowerShell에 넘길 글. 따옴표가 깨지지 않게 통째로 감싼다(-EncodedCommand) */
export const encoded = (script) => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];

/**
 * 윈도우의 진짜 바탕화면 폴더. OneDrive 백업을 켠 컴퓨터는 바탕화면이 OneDrive 안에 있어서,
 * 내 폴더\\Desktop에 만든 바로가기는 화면에 보이지 않는다. 알아내지 못하면 null.
 */
export function windowsDesktop(spawnSyncImpl = spawnSync) {
  try {
    // 폴더 이름이 한글("바탕 화면")일 수 있어 글자 방식에 상관없는 base64로 받는다
    const r = spawnSyncImpl("powershell", encoded("[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Environment]::GetFolderPath('Desktop')))"), { encoding: "utf8", timeout: 20_000, windowsHide: true });
    const path = r.status === 0 ? Buffer.from(String(r.stdout).trim(), "base64").toString("utf8") : "";
    return /^([A-Za-z]:\\|\\\\)/.test(path) ? path : null;
  } catch { return null; }
}

/**
 * 윈도우의 옛 명령 창은 안을 한 번 누르기만 해도 '선택' 상태가 되어 프로그램이 멈춘다(빠른 편집).
 * 연결 앱이 멈춘 것처럼 보이고 실제로 연결도 끊긴다. 이 창에서만 끈다. 안 되면 그대로 둔다.
 */
export function calmConsole({ platform = process.platform, tty = Boolean(process.stdin.isTTY), spawnSyncImpl = spawnSync } = {}) {
  if (platform !== "win32" || !tty) return false;
  const script = `$k = Add-Type -PassThru -Namespace Dalgrak -Name Con -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
$h = $k::GetStdHandle(-10); $m = [uint32]0
if (-not $k::GetConsoleMode($h, [ref]$m)) { exit 1 }
if (-not $k::SetConsoleMode($h, ($m -band (-bnot [uint32]0x40)) -bor [uint32]0x80)) { exit 1 }`;
  try { return spawnSyncImpl("powershell", encoded(script), { stdio: ["inherit", "ignore", "ignore"], timeout: 20_000 }).status === 0; } catch { return false; }
}

const here = (platform) => (platform === "win32" ? win32.join : join);
const q = (text) => `"${String(text).replace(/"/g, '\\"')}"`;
const xml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** @returns {{ path: string, content: string, mode: number }} 바탕화면에 둘 바로가기 */
export function shortcutFile({ platform = process.platform, home = homedir(), node = process.execPath, bin = binPath(), env = process.env, desktopDir = null } = {}) {
  const j = here(platform);
  if (platform === "darwin") {
    return { path: j(home, "Desktop", `${APP_NAME}.command`), mode: 0o755, content: `#!/bin/bash
# ${APP_NAME}: 두 번 누르면 켜져요. 이 창을 닫으면 꺼져요.
${q(node)} ${q(bin)}
code=$?
if [ $code -ne 0 ]; then
  echo
  read -n 1 -s -r -p "문제가 생겨 멈췄어요. 위 글을 확인한 뒤 아무 키나 누르면 창이 닫혀요."
fi
` };
  }
  if (platform === "win32") {
    const desktop = j(desktopDir || j(env.USERPROFILE || home, "Desktop"), `${APP_NAME}.bat`);
    return { path: desktop, mode: 0o644, content: ["@echo off", "chcp 65001 >nul", `title ${APP_NAME}`, `${q(node)} ${q(bin)}`, "if errorlevel 1 (", "  echo.", "  echo 문제가 생겨 멈췄어요. 위 글을 확인한 뒤 아무 키나 누르면 창이 닫혀요.", "  pause >nul", ")", ""].join("\r\n") };
  }
  const desktop = env.XDG_DESKTOP_DIR || j(home, "Desktop");
  return { path: j(desktop, "dalgrak-helper.desktop"), mode: 0o755, content: `[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=내 ChatGPT 요금제로 달그락 대장간 대화를 이어줘요
Exec=${q(node)} ${q(bin)}
Terminal=true
` };
}

/** 창 없이 뒤에서 돌 때 프로그램을 찾을 길. launchd는 /usr/bin:/bin만 줘서 claude·codex를 못 찾는다 */
export function backgroundPath({ platform = process.platform, home = homedir(), node = process.execPath, env = process.env } = {}) {
  if (platform === "win32") return env.PATH ?? env.Path ?? "";
  const dirs = [dirname(node), join(home, ".local", "bin"), join(home, ".claude", "local"), join(home, ".npm-global", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...new Set(dirs)].join(":");
}

const psq = (text) => `'${String(text).replace(/'/g, "''")}'`;
/** 윈도우에서 창 없이 켜는 PowerShell 글 (시작프로그램 파일이 부른다) */
export const hiddenStartScript = ({ node, bin }) => `$env:DALGRAK_BACKGROUND='1'; Start-Process -WindowStyle Hidden -FilePath ${psq(node)} -ArgumentList ${psq(`"${bin}" start`)}`;

/**
 * 로그인할 때 함께 켜지게 하는 파일. 창 없이 뒤에서 돈다(DALGRAK_BACKGROUND=1): 사람에게 물을 일은 운영체제의 알림 창으로 묻는다(dialog.mjs).
 * 맥: LaunchAgent. 비정상 종료면 launchd가 다시 켠다(정상 종료는 그대로 둔다).
 * 윈도우: 시작프로그램 폴더의 .bat이 PowerShell로 창 없이 띄운다. 죽으면 안쪽 감시자(bin의 supervise)가 다시 켠다.
 * @returns {{ path: string, content: string, mode: number }}
 */
export function autostartFile({ platform = process.platform, home = homedir(), node = process.execPath, bin = binPath(), env = process.env, logDir = join(home, ".config", "dalgrak-helper") } = {}) {
  const j = here(platform);
  if (platform === "darwin") {
    return { path: j(home, "Library", "LaunchAgents", `${LABEL}.plist`), mode: 0o644, content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(bin)}</string><string>start</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>DALGRAK_BACKGROUND</key><string>1</string><key>PATH</key><string>${xml(backgroundPath({ platform, home, node, env }))}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${xml(j(logDir, "autostart.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(j(logDir, "autostart.log"))}</string>
</dict>
</plist>
` };
  }
  if (platform === "win32") {
    const appData = env.APPDATA || j(env.USERPROFILE || home, "AppData", "Roaming");
    return { path: j(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${APP_NAME}.bat`), mode: 0o644, content: ["@echo off", `start "" /min powershell ${encoded(hiddenStartScript({ node, bin })).join(" ")}`, ""].join("\r\n") };
  }
  const config = env.XDG_CONFIG_HOME || j(home, ".config");
  return { path: j(config, "autostart", "dalgrak-helper.desktop"), mode: 0o644, content: `[Desktop Entry]
Type=Application
Name=${APP_NAME}
Exec=env DALGRAK_BACKGROUND=1 ${q(node)} ${q(bin)} start
Terminal=false
X-GNOME-Autostart-enabled=true
` };
}

/**
 * 함께 켜기를 켜고 끌 때 운영체제에 시킬 일. 맥만 있다(launchd에 올리고 내린다: 올리면 바로 켜진다).
 * 윈도우·리눅스는 파일만 두면 되고, 지금 바로 켜는 일은 bin이 창 없는 프로세스를 띄워서 한다.
 * @returns {{ on: string[][], off: string[][] }} on의 첫 줄(옛것 내리기)은 실패해도 된다
 */
export function autostartCommands({ platform = process.platform, uid = process.getuid?.() ?? 0, path } = {}) {
  if (platform !== "darwin") return { on: [], off: [] };
  const off = [["launchctl", "bootout", `gui/${uid}/${LABEL}`]];
  return { on: [...off, ["launchctl", "bootstrap", `gui/${uid}`, path]], off };
}

/** 설치 폴더에 두는 "지우기" 파일. 두 번 누르면 함께 켜기·바로가기·로그인 정보·설치 폴더를 지운다 */
export function uninstallFile({ platform = process.platform, root, node = process.execPath, bin = binPath() } = {}) {
  const j = here(platform);
  if (platform === "win32") return { path: j(root, "달그락 지우기.bat"), mode: 0o644, content: ["@echo off", "chcp 65001 >nul", `${q(node)} ${q(bin)} uninstall`, "pause >nul", ""].join("\r\n") };
  return { path: j(root, platform === "darwin" ? "달그락 지우기.command" : "dalgrak-uninstall.sh"), mode: 0o755, content: `#!/bin/bash\n${q(node)} ${q(bin)} uninstall\nread -n 1 -s -r -p "아무 키나 누르면 창이 닫혀요."\n` };
}

export function writeFile({ path, content, mode }) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode });
  try { chmodSync(path, mode); } catch { /* Windows */ }
  return path;
}
export function removeFile({ path }) {
  try { rmSync(path); return true; } catch { return false; }
}
