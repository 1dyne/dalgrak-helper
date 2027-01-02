import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

// 터미널 명령을 치지 않고 켜는 길: 바탕화면 바로가기와, 컴퓨터를 켤 때 함께 켜기.
// 무엇을 어디에 쓸지는 순수 함수가 정하고(테스트한다), 실제로 쓰는 일은 맨 아래 두 함수만 한다.

export const APP_NAME = "달그락 연결 앱";
/** 바탕화면 바로가기의 이름(윈도우·맥). 누르면 연결 앱을 켜고 달그락 화면을 연다. 0.8.4까지는 APP_NAME, 0.9.2까지는 "달그락"이었다 */
export const SHORTCUT_NAME = "달그락 대장간";
/** 그 이름을 다른 바로가기가 이미 쓰고 있을 때(브라우저에서 웹을 앱으로 설치하면 같은 이름이 생긴다): 덮어쓰지 않고 이 이름으로 둔다 */
const SPARE_NAME = "달그락 대장간 연결 앱";
const OLD_NAMES = ["달그락", APP_NAME];
const LABEL = "app.dalgrak.helper";
/** 달그락 그림. 윈도우 .ico, 맥 .icns, 리눅스 .png. 윈도우는 그림을 파일 이름으로 기억해 두므로, 그림이 바뀌면 이름도 바꾼다 */
export const iconPath = ({ platform = process.platform, bin = binPath() } = {}) => here(platform)(dirnameOf(platform)(dirnameOf(platform)(bin)), "assets", platform === "win32" ? "dalgrak-app.ico" : `dalgrak.${platform === "darwin" ? "icns" : "png"}`);
const dirnameOf = (platform) => (platform === "win32" ? win32.dirname : posix.dirname);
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

const here = (platform) => (platform === "win32" ? win32.join : posix.join);
const q = (text) => `"${String(text).replace(/"/g, '\\"')}"`;
const xml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * 바탕화면에 둘 바로가기. 두 번 누르면 창 없이 뒤에서 켠다(launch). 윈도우와 맥은 이어서 달그락 화면을 연다(--open).
 * 리눅스는 이미 켜져 있으면 지금 상태와 끄는 길을 보여 준다.
 * @returns {{ path: string, content: string, mode: number }}
 */
export function shortcutFile({ platform = process.platform, home = homedir(), node = process.execPath, bin = binPath(), env = process.env, desktopDir = null, name = SHORTCUT_NAME } = {}) {
  const j = here(platform);
  if (platform === "darwin") {
    return { path: j(desktopDir || j(home, "Desktop"), `${name}.command`), mode: 0o755, content: `#!/bin/bash
# ${SHORTCUT_NAME}: 두 번 누르면 켜지고 달그락 화면이 열려요. 켜진 뒤에는 이 창을 닫아도 돼요.
${q(node)} ${q(bin)} launch --open
code=$?
if [ $code -ne 0 ]; then
  echo
  read -n 1 -s -r -p "문제가 생겨 멈췄어요. 위 글을 확인한 뒤 아무 키나 누르면 창이 닫혀요."
fi
` };
  }
  if (platform === "win32") {
    const desktop = j(desktopDir || j(env.USERPROFILE || home, "Desktop"), `${name}.bat`);
    return { path: desktop, mode: 0o644, content: ["@echo off", "chcp 65001 >nul", `title ${SHORTCUT_NAME}`, `${q(node)} ${q(bin)} launch --open`, "if errorlevel 1 (", "  echo.", "  echo 문제가 생겨 멈췄어요. 위 글을 확인한 뒤 아무 키나 누르면 창이 닫혀요.", "  pause >nul", ")", ""].join("\r\n") };
  }
  const desktop = env.XDG_DESKTOP_DIR || j(home, "Desktop");
  return { path: j(desktop, "dalgrak-helper.desktop"), mode: 0o755, content: `[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=내 AI로 달그락 대장간 대화를 이어줘요
Exec=${q(node)} ${q(bin)} launch
Icon=${iconPath({ platform, bin })}
Terminal=true
` };
}

/**
 * 윈도우의 바탕화면 바로가기(.lnk). .bat은 아이콘을 가질 수 없어서, 그림이 있는 바로가기가 설정 폴더의 .bat을 부르게 한다.
 * WScript.Shell은 영어 윈도우에서 한글 파일 이름을 못 쓰므로, 영어 이름으로 만든 뒤 옮긴다.
 * @returns {{ path: string, bat: {path:string,content:string,mode:number}, script: string }}
 */
export function shortcutLink({ configDir, ...options }) {
  const file = shortcutFile({ ...options, platform: "win32" }), bat = win32.join(configDir, "dalgrak-launch.bat"), made = win32.join(configDir, "dalgrak-new.lnk"), path = file.path.replace(/\.bat$/, ".lnk");
  return { path, bat: { ...file, path: bat }, script: `$ErrorActionPreference = 'Stop'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psq(made)})
$s.TargetPath = ${psq(bat)}; $s.WorkingDirectory = ${psq(configDir)}; $s.IconLocation = ${psq(`${iconPath({ platform: "win32", bin: options.bin ?? binPath() })},0`)}
$s.Save()
Move-Item -LiteralPath ${psq(made)} -Destination ${psq(path)} -Force` };
}

/** 이 연결 앱이 만든 바로가기인가. 이름만 보고 지우면 사람이나 브라우저가 만든 같은 이름의 것을 지울 수 있다 */
function ours(path) {
  try { const bytes = readFileSync(path); return ["dalgrak-launch.bat", "dalgrak-helper.mjs"].some((mark) => bytes.includes(mark) || bytes.includes(Buffer.from(mark, "utf16le"))); } catch { return false; }
}
/** 바탕화면에 있는, 이 연결 앱이 만든 바로가기들(옛 이름까지) */
export function shortcutsOn(desktop, { platform = process.platform, names = [SHORTCUT_NAME, SPARE_NAME, ...OLD_NAMES] } = {}) {
  const ends = platform === "win32" ? [".lnk", ".bat"] : platform === "darwin" ? [".command"] : [];
  return names.flatMap((name) => ends.map((end) => join(desktop, `${name}${end}`))).filter(ours);
}
const desktopOf = (options) => dirnameOf(options.platform)(shortcutFile(options).path);

/** 바탕화면 바로가기를 달그락 그림으로 만든다. 그림을 못 넣어도 바로가기는 남는다. 옛 이름의 것은 새것을 만든 뒤 지운다. 만든 곳을 돌려준다 */
export function makeShortcut({ platform = process.platform, configDir, desktopDir = null, run = spawnSync, ...options } = {}) {
  const all = { ...options, platform, desktopDir }, desktop = desktopOf(all);
  const taken = [".lnk", ".bat", ".command"].map((end) => join(desktop, `${SHORTCUT_NAME}${end}`)).some((path) => existsSync(path) && !ours(path));
  const before = shortcutsOn(desktop, { platform });
  const path = placeShortcut({ ...all, configDir, run, name: taken ? SPARE_NAME : SHORTCUT_NAME });
  for (const old of before) if (old !== path) removeFile({ path: old });
  return path;
}
function placeShortcut({ platform, configDir, run, ...options }) {
  if (platform === "win32") {
    const link = shortcutLink({ ...options, configDir });
    try {
      writeFile(link.bat);
      if (run("powershell", encoded(link.script), { stdio: "ignore", timeout: 20_000, windowsHide: true }).status === 0) return link.path;
    } catch { /* 회사 컴퓨터의 정책 등: 아래의 예전 바로가기로 */ }
    return writeFile(shortcutFile({ platform, ...options }));
  }
  const path = writeFile(shortcutFile({ platform, ...options }));
  if (platform === "darwin") { try { run("osascript", ["-l", "JavaScript", "-e", MAC_ICON, iconPath({ platform, ...(options.bin ? { bin: options.bin } : {}) }), path], { stdio: "ignore", timeout: 20_000 }); } catch { /* 그림 없이 */ } }
  return path;
}

/**
 * 스스로 새 버전으로 바뀐 윈도우: 옛 이름의 바로가기를 새 이름으로 한 번만 바꾼다. 사람이 지운 바로가기는 다시 만들지 않는다.
 * 맥은 하지 않는다: 뒤에서 바탕화면을 만지면 접근 허락을 갑자기 묻는다. 다시 설치하면 바뀐다.
 */
export function renewShortcut({ configDir, findDesktop = windowsDesktop, ...options }) {
  const bat = shortcutLink({ ...options, configDir }).bat;
  try { if (readFileSync(bat.path, "utf8").includes(`title ${SHORTCUT_NAME}\r\n`)) return false; } catch { /* 아직 없다 */ }
  const all = { ...options, platform: "win32", desktopDir: findDesktop() };
  if (shortcutsOn(desktopOf(all), { platform: "win32" }).length) makeShortcut({ ...all, configDir }); else writeFile(bat);
  return true;
}
const MAC_ICON = 'ObjC.import("AppKit"); function run(a) { return $.NSWorkspace.sharedWorkspace.setIconForFileOptions($.NSImage.alloc.initWithContentsOfFile(a[0]), a[1], 0); }';

/** 창 없이 뒤에서 돌 때 프로그램을 찾을 길. launchd는 /usr/bin:/bin만 줘서 claude·codex를 못 찾는다 */
export function backgroundPath({ platform = process.platform, home = homedir(), node = process.execPath, env = process.env } = {}) {
  if (platform === "win32") return env.PATH ?? env.Path ?? "";
  const dirs = [dirname(node), posix.join(home, ".local", "bin"), posix.join(home, ".claude", "local"), posix.join(home, ".npm-global", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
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
export function autostartFile({ platform = process.platform, home = homedir(), node = process.execPath, bin = binPath(), env = process.env, logDir = here(platform)(home, ".config", "dalgrak-helper") } = {}) {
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

// ── 웹 화면의 "켜기" 단추 (dalgrak:// 주소) ──────────────────────────────────
//
// 브라우저는 컴퓨터의 프로그램을 바로 켤 수 없다. 운영체제에 "dalgrak:// 주소를 열면 이것을 켜라"를 내 계정에만 등록해 두면,
// 화면의 단추가 그 주소를 열어 연결 앱을 켤 수 있다(브라우저가 "열까요?"를 한 번 묻는다).
//
// 이 주소는 아무 웹 페이지나 열 수 있다. 그래서 할 수 있는 일을 하나로 못박는다: 이미 깔린 연결 앱을 켠다. 그것뿐이다.
//   - 등록하는 명령에 주소를 넣는 자리(%1, %u)를 두지 않는다. 주소에 무엇이 붙어 와도 연결 앱은 받지 않고, 읽지도 않는다.
//   - 윈도우는 주소를 명령 뒤에 덧붙여 줄 수 있어, 인자를 받지 않는 파일(start.ps1)을 -File로 부른다: 뒤에 온 것은 PowerShell의 옵션이 되지 못한다.
//   - 켜진 뒤의 일은 평소와 같다: 로그인한 내 계정에만 붙고, 위험한 일은 사람에게 묻는다. 이미 켜져 있으면 두 번째 것은 조용히 끝난다.

export const URL_SCHEME = "dalgrak";
const URL_KEY = `HKCU\\Software\\Classes\\${URL_SCHEME}`;
const shq = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
const osa = (text) => `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * dalgrak:// 를 등록하고 지울 때 할 일. 순수 함수(테스트한다). 관리자 권한을 쓰지 않는다.
 * @param {{ root: string }} options root: 설치 폴더(윈도우의 start.ps1이 놓일 곳)
 * @returns {{ files: {path:string,content:string,mode:number}[], on: string[][], off: string[][], remove: string[], check: string }} check: 이것이 있으면 등록된 것으로 본다
 */
export function urlScheme({ platform = process.platform, home = homedir(), node = process.execPath, bin = binPath(), env = process.env, root = dirname(dirname(dirname(bin))) } = {}) {
  const j = here(platform);
  if (platform === "win32") {
    const script = j(root, "start.ps1");
    const powershell = j(env.SystemRoot || env.windir || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const command = `"${powershell}" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}"`;
    return {
      // Windows PowerShell 5.1은 BOM이 없으면 한글 경로를 잘못 읽는다
      files: [{ path: script, mode: 0o644, content: `\ufeff# 달그락 화면의 "켜기"가 부르는 파일. 받은 인자는 쓰지 않고, 깔려 있는 연결 앱을 창 없이 켜기만 해요.\r\n${hiddenStartScript({ node, bin })}\r\n` }],
      on: [
        ["reg", "add", URL_KEY, "/ve", "/d", `URL:${APP_NAME}`, "/f"],
        ["reg", "add", URL_KEY, "/v", "URL Protocol", "/d", "", "/f"],
        ["reg", "add", `${URL_KEY}\\shell\\open\\command`, "/ve", "/d", command, "/f"]
      ],
      off: [["reg", "delete", URL_KEY, "/f"]], remove: [script], check: script
    };
  }
  if (platform === "darwin") {
    // 맥은 .app만 주소를 받을 수 있다. 맥에 들어 있는 osacompile로 아주 작은 앱을 만든다. 주소(theURL)는 받기만 하고 쓰지 않는다.
    const app = j(home, "Applications", "달그락 켜기.app");
    const plist = j(app, "Contents", "Info.plist");
    const start = `do shell script ${osa(`DALGRAK_BACKGROUND=1 PATH=${shq(backgroundPath({ platform, home, node, env }))} nohup ${shq(node)} ${shq(bin)} start >/dev/null 2>&1 &`)}`;
    const lines = ["on run", start, "end run", "on open location theURL", start, "end open location"];
    return {
      files: [],
      on: [
        ["mkdir", "-p", dirname(app)],
        ["osacompile", "-o", app, ...lines.flatMap((line) => ["-e", line])],
        ["cp", iconPath({ platform, bin }), j(app, "Contents", "Resources", "applet.icns")],
        ["plutil", "-replace", "CFBundleIdentifier", "-string", `${LABEL}.start`, plist],
        ["plutil", "-replace", "LSUIElement", "-bool", "true", plist],
        ["plutil", "-replace", "CFBundleURLTypes", "-json", JSON.stringify([{ CFBundleURLName: `${LABEL}.start`, CFBundleURLSchemes: [URL_SCHEME] }]), plist],
        ["codesign", "--force", "--sign", "-", app],
        ["/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", "-f", app]
      ],
      off: [["/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", "-u", app]], remove: [app], check: plist
    };
  }
  const name = "dalgrak-helper-start.desktop";
  const dir = j(env.XDG_DATA_HOME || j(home, ".local", "share"), "applications");
  return {
    files: [{ path: j(dir, name), mode: 0o644, content: `[Desktop Entry]
Type=Application
Name=${APP_NAME} 켜기
Exec=env DALGRAK_BACKGROUND=1 ${q(node)} ${q(bin)} start
Terminal=false
NoDisplay=true
MimeType=x-scheme-handler/${URL_SCHEME};
` }],
    on: [["xdg-mime", "default", name, `x-scheme-handler/${URL_SCHEME}`]],
    off: [], remove: [j(dir, name)], check: j(dir, name)
  };
}

/** 등록한다. 되면 true. 안 돼도(회사 컴퓨터의 정책 등) 바탕화면 바로가기로 켤 수 있다 */
export function registerUrl({ plan = urlScheme(), run = spawnSync } = {}) {
  try {
    for (const path of plan.remove) if (path.endsWith(".app")) rmSync(path, { recursive: true, force: true }); // 앱은 새로 만든다
    for (const file of plan.files) writeFile(file);
    return plan.on.every(([command, ...args]) => run(command, args, { stdio: "ignore", timeout: 30_000, windowsHide: true }).status === 0);
  } catch { return false; }
}
export function unregisterUrl({ plan = urlScheme(), run = spawnSync } = {}) {
  for (const [command, ...args] of plan.off) { try { run(command, args, { stdio: "ignore", timeout: 30_000, windowsHide: true }); } catch { /* 계속 지운다 */ } }
  for (const path of plan.remove) { try { rmSync(path, { recursive: true, force: true }); } catch { /* 계속 */ } }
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
