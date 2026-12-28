import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { autostartFile, binPath, writeFile } from "./launchers.mjs";
import { read, write } from "./store.mjs";
import { installInfo, newer } from "./update.mjs";

// 한 번 켜면 자리 잡기: 다음부터는 터미널을 열지 않아도 이어지게 한다.
//   1. 컴퓨터를 켤 때 함께 켜기를 기본으로 켠다. 사람이 끈 적이 있으면 다시 켜지 않는다.
//   2. npx로 켠 것은 설치 폴더에 옮겨 두고 바로가기와 화면의 '켜기'까지 만든다. 이번만 쓰려면 --once.
// 웹 페이지가 여는 dalgrak:// 주소는 이 일을 하지 않는다(launch가 아니라 start로 켠다).

/** 함께 켜기를 사람이 껐는지 적어 둔다 */
export const noteAutostart = (on) => write("settings.json", { ...(read("settings.json") ?? {}), autostart: on ? "on" : "off" });
export const autostartRefused = () => process.env.DALGRAK_AUTOSTART === "0" || read("settings.json")?.autostart === "off";

/** 설치 파일로 깐 연결 앱을 사람이 켰다(설치, 바로가기): 함께 켜기가 없으면 켠다. 새로 켰으면 true */
export function autostartByDefault({ info = installInfo(), file = autostartFile(), refused = autostartRefused } = {}) {
  if (!info || refused() || existsSync(file.path)) return false;
  try { writeFile(file); return true; } catch { return false; }
}

/** npx가 잠깐 받아 둔 폴더에서 켜졌는가. git으로 받은 폴더(개발)는 건드리지 않는다 */
export const fromNpx = (bin = binPath()) => /[\\/]_npx[\\/]/.test(bin);

/** 설치 파일(install/)과 같은 자리 */
export const installRoot = ({ platform = process.platform, env = process.env, home = homedir() } = {}) =>
  platform === "win32" ? join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "dalgrak-helper") : join(home, ".dalgrak-helper");

const versionIn = (app) => { try { return JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version; } catch { return null; } };

/**
 * npx로 켠 연결 앱을 설치 폴더에 옮긴다. 이미 같거나 더 새것이 깔려 있으면 그것을 쓴다.
 * @returns {string | null} 깔린 연결 앱의 실행 파일. 못 했으면 null(이 창에서 그대로 켠다)
 */
export function settle({ bin = binPath(), root = installRoot(), node = process.execPath, run = spawnSync } = {}) {
  const from = dirname(dirname(bin)); const app = join(root, "app"); const fresh = join(root, `tmp-npx-${process.pid}`); const old = join(root, "app.old");
  const installed = join(app, "bin", "dalgrak-helper.mjs");
  const call = (path, ...args) => run(node, [path, ...args], { stdio: "ignore", timeout: 60_000, windowsHide: true }).status === 0;
  try {
    const have = existsSync(join(root, "install.json")) && existsSync(installed) ? versionIn(app) : null;
    if (!have || newer(versionIn(from), have)) {
      mkdirSync(root, { recursive: true });
      cpSync(from, fresh, { recursive: true, filter: (path) => !path.slice(from.length).split(/[\\/]/).includes("node_modules") });
      if (!call(join(fresh, "bin", "dalgrak-helper.mjs"), "help")) return null;
      call(bin, "stop", "--all");
      rmSync(old, { recursive: true, force: true });
      if (existsSync(app)) renameSync(app, old);
      try { renameSync(fresh, app); } catch (error) { if (existsSync(old)) renameSync(old, app); throw error; }
      rmSync(old, { recursive: true, force: true });
      if (!call(installed, "note-install")) return null;
    }
    call(installed, "register-url");
    call(installed, "install-shortcut");
    return installed;
  } catch { return null; }
  finally { try { rmSync(fresh, { recursive: true, force: true }); } catch { /* 다음에 지운다 */ } }
}
