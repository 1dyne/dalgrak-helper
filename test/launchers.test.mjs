import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { autostartCommands, autostartFile, hiddenStartScript, iconPath, makeShortcut, shortcutLink, removeFile, shortcutFile, uninstallFile, writeFile } from "../src/launchers.mjs";

const mac = { platform: "darwin", home: "/Users/da", node: "/usr/local/bin/node", bin: "/Users/da/app/bin/dalgrak-helper.mjs", env: {} };
const win = { platform: "win32", home: "C:\\Users\\da", node: "C:\\Program Files\\nodejs\\node.exe", bin: "C:\\app\\bin\\dalgrak-helper.mjs", env: { USERPROFILE: "C:\\Users\\da", APPDATA: "C:\\Users\\da\\AppData\\Roaming" } };
const linux = { platform: "linux", home: "/home/da", node: "/usr/bin/node", bin: "/opt/app/bin/dalgrak-helper.mjs", env: {} };

test("바탕화면 바로가기: 맥은 .command, 윈도우는 .bat, 리눅스는 .desktop", () => {
  const m = shortcutFile(mac);
  assert.equal(m.path, "/Users/da/Desktop/달그락 연결 앱.command");
  assert.equal(m.mode, 0o755);
  assert.match(m.content, /^#!\/bin\/bash\n/);
  assert.match(m.content, /"\/usr\/local\/bin\/node" "\/Users\/da\/app\/bin\/dalgrak-helper\.mjs" launch --open\n/);
  assert.match(m.content, /아무 키나 누르면/);
  const w = shortcutFile(win);
  assert.equal(w.path, "C:\\Users\\da\\Desktop\\달그락.bat");
  assert.match(w.content, /^@echo off\r\nchcp 65001 >nul\r\n/);
  assert.match(w.content, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\app\\bin\\dalgrak-helper\.mjs" launch --open\r\n/);
  assert.match(w.content, /pause >nul/);
  const l = shortcutFile(linux);
  assert.equal(l.path, "/home/da/Desktop/dalgrak-helper.desktop");
  assert.match(l.content, /Terminal=true/);
  assert.match(l.content, /Exec="\/usr\/bin\/node" "\/opt\/app\/bin\/dalgrak-helper\.mjs" launch\n/);
});

test("바로가기에 달그락 그림이 있다: 윈도우는 .lnk가 .bat을 부르고, 안 되면 예전 .bat으로 남는다", { skip: process.platform === "win32" }, () => {
  const link = shortcutLink({ ...win, configDir: "C:\\Users\\da\\.config\\dalgrak-helper" });
  assert.equal(link.path, "C:\\Users\\da\\Desktop\\달그락.lnk"); assert.deepEqual(link.old, ["달그락.bat", "달그락 연결 앱.lnk", "달그락 연결 앱.bat"].map((name) => `C:\\Users\\da\\Desktop\\${name}`));
  assert.match(link.script, /IconLocation = 'C:\\app\\assets\\dalgrak-app\.ico,0'/); assert.match(link.script, /TargetPath = 'C:\\Users\\da\\\.config\\dalgrak-helper\\dalgrak-launch\.bat'/); assert.equal(link.bat.content, shortcutFile(win).content);
  assert.match(shortcutFile(linux).content, /Icon=\/opt\/app\/assets\/dalgrak\.png\n/);
  for (const platform of ["win32", "darwin", "linux"]) assert.ok(statSync(iconPath({ platform: "linux" }).replace(/\.png$/, platform === "win32" ? "-app.ico" : platform === "darwin" ? ".icns" : ".png")).size > 1000);
  const home = mkdtempSync(join(tmpdir(), "dalgrak-icon-")), ran = []; const path = makeShortcut({ ...mac, home, run: (...a) => { ran.push(a); throw new Error("막힘"); } });
  assert.equal(ran[0][0], "osascript"); assert.equal(ran[0][1].at(-1), path); assert.match(ran[0][1].at(-2), /assets\/dalgrak\.icns$/); assert.ok(statSync(path).size);
});

test("로그인할 때 함께 켜기: 맥 LaunchAgent, 윈도우 시작프로그램, 리눅스 autostart", () => {
  const m = autostartFile({ ...mac, logDir: "/Users/da/.config/dalgrak-helper" });
  assert.equal(m.path, "/Users/da/Library/LaunchAgents/app.dalgrak.helper.plist");
  assert.match(m.content, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(m.content, /<string>\/usr\/local\/bin\/node<\/string><string>\/Users\/da\/app\/bin\/dalgrak-helper\.mjs<\/string><string>start<\/string>/);
  assert.match(m.content, /<key>KeepAlive<\/key><dict><key>SuccessfulExit<\/key><false\/><\/dict>/);
  assert.match(m.content, /<key>DALGRAK_BACKGROUND<\/key><string>1<\/string>/);
  // launchd는 PATH를 거의 주지 않는다. Claude Code가 깔리는 자리와 Node.js의 자리를 넣어 준다
  assert.match(m.content, /<key>PATH<\/key><string>\/usr\/local\/bin:\/Users\/da\/\.local\/bin:[^<]*\/opt\/homebrew\/bin[^<]*\/usr\/bin:\/bin/);
  const w = autostartFile(win);
  assert.equal(w.path, "C:\\Users\\da\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\달그락 연결 앱.bat");
  // 창 없이 켠다: PowerShell에 통째로 감싼 글을 넘긴다(따옴표가 깨지지 않게). 파일 안에는 영어·숫자만 있다
  const sent = /^@echo off\r\nstart "" \/min powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ([A-Za-z0-9+/=]+)\r\n$/.exec(w.content);
  assert.ok(sent, w.content);
  assert.equal(Buffer.from(sent[1], "base64").toString("utf16le"), hiddenStartScript({ node: win.node, bin: win.bin }));
  assert.equal(hiddenStartScript({ node: "C:\\it's\\node.exe", bin: "C:\\a b\\bin.mjs" }), `$env:DALGRAK_BACKGROUND='1'; Start-Process -WindowStyle Hidden -FilePath 'C:\\it''s\\node.exe' -ArgumentList '"C:\\a b\\bin.mjs" start'`);
  const l = autostartFile(linux);
  assert.equal(l.path, "/home/da/.config/autostart/dalgrak-helper.desktop");
  assert.match(l.content, /Exec=env DALGRAK_BACKGROUND=1 "\/usr\/bin\/node" "\/opt\/app\/bin\/dalgrak-helper\.mjs" start/);
});

test("함께 켜기를 켜고 끌 때: 맥은 launchd에 올리고 내린다, 그 밖은 시킬 일이 없다", () => {
  const m = autostartCommands({ platform: "darwin", uid: 501, path: "/Users/da/Library/LaunchAgents/app.dalgrak.helper.plist" });
  assert.deepEqual(m.on, [["launchctl", "bootout", "gui/501/app.dalgrak.helper"], ["launchctl", "bootstrap", "gui/501", "/Users/da/Library/LaunchAgents/app.dalgrak.helper.plist"]]);
  assert.deepEqual(m.off, [["launchctl", "bootout", "gui/501/app.dalgrak.helper"]]);
  assert.deepEqual(autostartCommands({ platform: "win32", path: "x" }), { on: [], off: [] });
});

test("지우기 파일: 설치 폴더에 두고, 두 번 누르면 uninstall을 부른다", () => {
  const m = uninstallFile({ platform: "darwin", root: "/Users/da/.dalgrak-helper", node: mac.node, bin: mac.bin });
  assert.equal(m.path, "/Users/da/.dalgrak-helper/달그락 지우기.command");
  assert.equal(m.mode, 0o755);
  assert.match(m.content, /^#!\/bin\/bash\n"\/usr\/local\/bin\/node" "\/Users\/da\/app\/bin\/dalgrak-helper\.mjs" uninstall\n/);
  const w = uninstallFile({ platform: "win32", root: "C:\\Users\\da\\AppData\\Local\\dalgrak-helper", node: win.node, bin: win.bin });
  assert.equal(w.path, "C:\\Users\\da\\AppData\\Local\\dalgrak-helper\\달그락 지우기.bat");
  assert.match(w.content, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\app\\bin\\dalgrak-helper\.mjs" uninstall\r\n/);
});

test("경로에 특수 문자가 있어도 plist가 깨지지 않는다", () => {
  assert.match(autostartFile({ ...mac, bin: "/Users/da/A&B <x>/bin.mjs" }).content, /<string>\/Users\/da\/A&amp;B &lt;x&gt;\/bin\.mjs<\/string>/);
});

test("쓰고 지운다", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "dalgrak-launch-"));
  const file = shortcutFile({ ...mac, home });
  const path = writeFile(file);
  assert.equal(readFileSync(path, "utf8"), file.content);
  assert.equal(statSync(path).mode & 0o777, 0o755);
  assert.equal(removeFile(file), true);
  assert.equal(removeFile(file), false);
});

test("저장소의 맥 실행 파일은 문법이 맞고 실행 권한이 있다", { skip: process.platform === "win32" }, () => {
  const file = fileURLToPath(new URL("../launch/달그락 연결 앱.command", import.meta.url));
  execFileSync("bash", ["-n", file]);
  assert.ok(statSync(file).mode & 0o100);
  const bat = readFileSync(fileURLToPath(new URL("../launch/달그락 연결 앱.bat", import.meta.url)), "utf8");
  assert.match(bat, /chcp 65001/); assert.match(bat, /\.\.\\bin\\dalgrak-helper\.mjs/); assert.ok(bat.includes("\r\n"));
});
