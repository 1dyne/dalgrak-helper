import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { binPath } from "./launchers.mjs";
import { read, write } from "./store.mjs";

// 스스로 새 버전으로 바꾸기.
//
// 설치 파일(install/)로 깐 연결 앱만 한다: <설치 폴더>/app 에 있고 <설치 폴더>/install.json 이 있을 때.
// git이나 npx로 켠 것은 건드리지 않는다(새 버전이 있다고 알리기만 한다).
//
// 믿는 곳은 설치할 때와 같다: 연결 앱 공개 저장소의 그 가지(main)를 GitHub에서 HTTPS로 받는다.
// 받은 것은 바로 쓰지 않는다: 버전이 정말 더 높은지, 실행 파일이 있는지, 새것이 켜지는지(help)를 보고 나서 자리를 바꾼다.
// 바꾸다 실패하면 옛것을 되돌린다. 끄려면: dalgrak-helper update off

const RAW = () => (process.env.DALGRAK_UPDATE_RAW || "https://raw.githubusercontent.com").replace(/\/+$/, "");
const CODELOAD = () => (process.env.DALGRAK_UPDATE_CODELOAD || "https://codeload.github.com").replace(/\/+$/, "");
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
const SAFE = /^[A-Za-z0-9._/-]{1,100}$/;

const parts = (version) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? "")); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
/** a가 b보다 새 버전인가. 읽을 수 없는 버전은 새것으로 보지 않는다 */
export function newer(a, b) {
  const x = parts(a); const y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * 설치 파일로 깐 것이면 그 설치 정보. 아니면 null.
 * @returns {{ root: string, repo: string, ref: string } | null}
 */
export function installInfo({ bin = binPath(), exists = existsSync, readText = (path) => readFileSync(path, "utf8") } = {}) {
  const app = dirname(dirname(bin));
  const root = dirname(app);
  if (app !== join(root, "app") || !exists(join(root, "install.json"))) return null;
  try {
    const info = JSON.parse(readText(join(root, "install.json")));
    const repo = SAFE.test(info.repo ?? "") ? info.repo : "1dyne/dalgrak-helper";
    const ref = SAFE.test(info.ref ?? "") ? info.ref : "main";
    return { root, repo, ref };
  } catch { return null; }
}
/** 설치 파일이 부른다: 어디서 받았는지 적어 둔다 */
export function writeInstallInfo({ bin = binPath(), repo = "1dyne/dalgrak-helper", ref = "main" } = {}) {
  const root = dirname(dirname(dirname(bin)));
  writeFileSync(join(root, "install.json"), JSON.stringify({ repo, ref, installedAt: new Date().toISOString() }, null, 2));
  return root;
}

export const updateSetting = () => (process.env.DALGRAK_UPDATE === "off" || read("settings.json")?.update === "off" ? "off" : "on");
export const setUpdate = (value) => write("settings.json", { ...(read("settings.json") ?? {}), update: value });

/** 저장소의 그 가지에 있는 버전. 읽지 못하면 null */
export async function latestVersion({ repo, ref, fetchImpl = fetch }) {
  try {
    const response = await fetchImpl(`${RAW()}/${repo}/${ref}/package.json`, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
    if (!response.ok) return null;
    const version = (await response.json())?.version;
    return parts(version) ? String(version) : null;
  } catch { return null; }
}

const extractTar = (file, into) => spawnSync("tar", ["-xzf", file, "-C", into, "--strip-components", "1"], { stdio: "ignore", timeout: 120_000, windowsHide: true }).status === 0;
const smoke = (node, bin) => spawnSync(node, [bin, "help"], { stdio: "ignore", timeout: 30_000, windowsHide: true, env: { ...process.env, DALGRAK_BACKGROUND: "" } }).status === 0;

/**
 * 새 버전을 받아 자리를 바꾼다. 켜져 있는 프로세스는 그대로 옛 코드로 돌고, 다시 켜면 새 코드가 돈다.
 * @returns {Promise<{ ok: true, version: string } | { ok: false, why: string }>}
 */
export async function applyUpdate({ info, current, fetchImpl = fetch, extract = extractTar, check = smoke, node = process.execPath }) {
  const temp = join(info.root, "tmp-update");
  const app = join(info.root, "app"); const old = join(info.root, "app.old"); const fresh = join(temp, "app");
  try {
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(fresh, { recursive: true });
    const response = await fetchImpl(`${CODELOAD()}/${info.repo}/tar.gz/${info.ref}`, { signal: AbortSignal.timeout(120_000), cache: "no-store" });
    if (!response.ok) return { ok: false, why: `download_${response.status}` };
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 100 || bytes.length > 50 * 1024 * 1024) return { ok: false, why: "size" };
    writeFileSync(join(temp, "app.tar.gz"), bytes);
    if (!extract(join(temp, "app.tar.gz"), fresh)) return { ok: false, why: "extract" };
    const freshBin = join(fresh, "bin", "dalgrak-helper.mjs");
    if (!existsSync(freshBin)) return { ok: false, why: "incomplete" };
    const version = JSON.parse(readFileSync(join(fresh, "package.json"), "utf8")).version;
    // 받은 것이 정말 더 새것일 때만 바꾼다(옛 버전으로 되돌리는 꾸러미를 받지 않는다).
    if (!newer(version, current)) return { ok: false, why: "not_newer" };
    if (!check(node, freshBin)) return { ok: false, why: "broken" };
    rmSync(old, { recursive: true, force: true });
    renameSync(app, old);
    try { renameSync(fresh, app); } catch (error) { renameSync(old, app); throw error; }
    rmSync(old, { recursive: true, force: true });
    return { ok: true, version };
  } catch (error) {
    return { ok: false, why: String(error?.code ?? error?.message ?? "error").slice(0, 80) };
  } finally { try { rmSync(temp, { recursive: true, force: true }); } catch { /* 다음에 지운다 */ } }
}

/**
 * 가끔 부르는 확인 함수를 만든다. 한가할 때(일을 맡지 않았을 때)만 부른다.
 * @returns {() => Promise<{ updated: string } | { available: string } | null>} updated: 바꿨다(다시 켜야 한다). available: 새 버전이 있지만 스스로 바꾸지 않는다
 */
export function makeUpdater({ current, info = installInfo(), setting = updateSetting, latest = latestVersion, apply = applyUpdate, now = () => Date.now(), everyMs = CHECK_EVERY_MS, firstDelayMs = 60_000, log = () => {} }) {
  let nextAt = now() + firstDelayMs;
  let told = null;
  const source = info ?? { repo: "1dyne/dalgrak-helper", ref: "main" };
  return async () => {
    if (now() < nextAt) return null;
    nextAt = now() + everyMs;
    if (setting() === "off") return null;
    const version = await latest(source);
    if (!version || !newer(version, current)) return null;
    if (!info) { if (told !== version) { told = version; return { available: version }; } return null; }
    log(`새 버전(${version})으로 바꾸고 있어요.`);
    const result = await apply({ info, current });
    if (result.ok) return { updated: result.version };
    log(`새 버전으로 바꾸지 못했어요(${result.why}). 지금 버전으로 계속 써요.`);
    // 실패하면 한 시간 뒤에 다시 본다
    nextAt = now() + Math.min(everyMs, 60 * 60_000);
    return null;
  };
}
