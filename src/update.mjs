import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { binPath } from "./launchers.mjs";
import { read, write } from "./store.mjs";

// 스스로 새 버전으로 바꾸기.
//
// 설치 파일(install/)로 깐 연결 앱만 한다: <설치 폴더>/app 에 있고 <설치 폴더>/install.json 이 있을 때.
// git이나 npx로 켠 것은 건드리지 않는다(새 버전이 있다고 알리기만 한다).
//
// 믿는 곳은 하나다: 연결 앱 공식 공개 저장소(OFFICIAL)를 GitHub에서 HTTPS로, 다른 주소로 넘겨지지 않고 받는다.
// 다른 저장소에서 깐 것은 스스로 바꾸지 않는다. 서명은 따로 없다: 저장소와 GitHub의 HTTPS를 믿는다(설치할 때와 같다).
// 받은 것은 바로 쓰지 않는다: 끝까지 받았는지(크기와 gzip 검사값), 버전이 정말 더 높은지, 있어야 할 파일이 있는지, 새것이 켜지는지(help)를 보고 나서 자리를 바꾼다.
// 바꾼 뒤에도 옛것(app.old)을 두었다가, 새것이 달그락에 이어지면 그때 지운다. 켜지지 않으면 감시자(bin의 supervise)가 옛것으로 되돌리고
// 그 버전은 다시 받지 않는다. 끄려면: dalgrak-helper update off

export const OFFICIAL = "1dyne/dalgrak-helper";
// 시험할 때만 다른 곳에서 받는다. 이 컴퓨터 안의 주소(127.0.0.1)가 아니면 무시한다.
const testHost = (value) => (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(value ?? "") ? value : null);
const RAW = () => testHost(process.env.DALGRAK_UPDATE_RAW) ?? "https://raw.githubusercontent.com";
const CODELOAD = () => testHost(process.env.DALGRAK_UPDATE_CODELOAD) ?? "https://codeload.github.com";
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
    const repo = SAFE.test(info.repo ?? "") ? info.repo : OFFICIAL;
    const ref = SAFE.test(info.ref ?? "") && !info.ref.includes("..") ? info.ref : "main";
    return { root, repo, ref };
  } catch { return null; }
}
/** 설치 파일이 부른다: 어디서 받았는지 적어 둔다 */
export function writeInstallInfo({ bin = binPath(), repo = OFFICIAL, ref = "main" } = {}) {
  const root = dirname(dirname(dirname(bin)));
  writeFileSync(join(root, "install.json"), JSON.stringify({ repo, ref, installedAt: new Date().toISOString() }, null, 2));
  rmSync(join(root, "update.json"), { force: true }); // 새로 깔았으니 지난 바꾸기의 기록은 끝난 일이다
  return root;
}

export const updateSetting = () => (process.env.DALGRAK_UPDATE === "off" || read("settings.json")?.update === "off" ? "off" : "on");
export const setUpdate = (value) => write("settings.json", { ...(read("settings.json") ?? {}), update: value });

/** 저장소의 그 가지에 있는 버전. 읽지 못하면 null */
export async function latestVersion({ repo, ref, fetchImpl = fetch }) {
  try {
    const response = await fetchImpl(`${RAW()}/${repo}/${ref}/package.json`, { signal: AbortSignal.timeout(15_000), cache: "no-store", redirect: "error" });
    if (!response.ok) return null;
    const version = (await response.json())?.version;
    return parts(version) ? String(version) : null;
  } catch { return null; }
}

const extractTar = (file, into) => spawnSync("tar", ["-xzf", file, "-C", into, "--strip-components", "1"], { stdio: "ignore", timeout: 120_000, windowsHide: true }).status === 0;
const smoke = (node, bin) => spawnSync(node, [bin, "help"], { stdio: "ignore", timeout: 30_000, windowsHide: true, env: { ...process.env, DALGRAK_BACKGROUND: "" } }).status === 0;

// 윈도우에서는 백신이 방금 푼 파일을 잠깐 붙들고 있어 이름을 못 바꿀 때가 있다. 조금 기다렸다 몇 번 더 한다.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function move(from, to) {
  for (let i = 0; ; i++) {
    try { return renameSync(from, to); }
    catch (error) { if (i >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(error?.code)) throw error; pause(300 * (i + 1)); }
  }
}

// 바꾸는 중의 기록. trying = 자리를 바꿨고 아직 달그락에 이어지지 않았다, bad = 켜지지 않아 되돌린 버전
const NOTE = "update.json";
export const updateNote = (root) => { try { return JSON.parse(readFileSync(join(root, NOTE), "utf8")); } catch { return null; } };
const writeNote = (root, note) => { try { writeFileSync(join(root, NOTE), JSON.stringify(note, null, 2)); } catch { /* 다음에 */ } };

const NEEDED = ["package.json", "bin/dalgrak-helper.mjs", "src/relay.mjs", "src/store.mjs", "src/dalgrak.mjs"];
/** 끝까지 받은 gzip인가. 중간에 끊긴 파일은 끝의 검사값이 맞지 않는다 */
const whole = (bytes) => { try { gunzipSync(bytes); return true; } catch { return false; } };

/**
 * 새 버전을 받아 자리를 바꾼다. 켜져 있는 프로세스는 그대로 옛 코드로 돌고, 다시 켜면 새 코드가 돈다.
 * 옛것은 app.old로 남긴다(confirmUpdate가 지우거나 rollbackUpdate가 되돌린다).
 * @returns {Promise<{ ok: true, version: string } | { ok: false, why: string }>}
 */
export async function applyUpdate({ info, current, fetchImpl = fetch, extract = extractTar, check = smoke, node = process.execPath }) {
  const temp = join(info.root, "tmp-update");
  const app = join(info.root, "app"); const old = join(info.root, "app.old"); const fresh = join(temp, "app");
  try {
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(fresh, { recursive: true });
    const response = await fetchImpl(`${CODELOAD()}/${info.repo}/tar.gz/${info.ref}`, { signal: AbortSignal.timeout(120_000), cache: "no-store", redirect: "error" });
    if (!response.ok) return { ok: false, why: `download_${response.status}` };
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 100 || bytes.length > 50 * 1024 * 1024) return { ok: false, why: "size" };
    const told = Number(response.headers?.get?.("content-length"));
    if ((told > 0 && told !== bytes.length && !response.headers.get("content-encoding")) || !whole(bytes)) return { ok: false, why: "cut" };
    writeFileSync(join(temp, "app.tar.gz"), bytes);
    if (!extract(join(temp, "app.tar.gz"), fresh)) return { ok: false, why: "extract" };
    if (!NEEDED.every((path) => existsSync(join(fresh, path)))) return { ok: false, why: "incomplete" };
    const version = JSON.parse(readFileSync(join(fresh, "package.json"), "utf8")).version;
    // 받은 것이 정말 더 새것일 때만 바꾼다(옛 버전으로 되돌리는 꾸러미를 받지 않는다).
    if (!newer(version, current)) return { ok: false, why: "not_newer" };
    if (!check(node, join(fresh, "bin", "dalgrak-helper.mjs"))) return { ok: false, why: "broken" };
    rmSync(old, { recursive: true, force: true });
    writeNote(info.root, { state: "trying", from: current, to: version, at: new Date().toISOString() });
    move(app, old);
    try { move(fresh, app); } catch (error) { move(old, app); writeNote(info.root, {}); throw error; }
    return { ok: true, version };
  } catch (error) {
    return { ok: false, why: String(error?.code ?? error?.message ?? "error").slice(0, 80) };
  } finally { try { rmSync(temp, { recursive: true, force: true }); } catch { /* 다음에 지운다 */ } }
}

/** 새 버전이 달그락에 이어졌다: 옛것을 지운다. 바꾼 지 얼마 안 됐으면 무엇에서 무엇으로 바뀌었는지 돌려준다 */
export function confirmUpdate({ info = installInfo(), version } = {}) {
  const note = info && updateNote(info.root);
  if (note?.state !== "trying" || note.to !== version) return null;
  try { rmSync(join(info.root, "app.old"), { recursive: true, force: true }); } catch { /* 다음 바꿀 때 지운다 */ }
  writeNote(info.root, { state: "done", from: note.from, to: note.to, at: note.at });
  return { from: note.from, to: note.to };
}

/** 새 버전이 켜지지 않는다: 옛것으로 되돌리고, 그 버전은 다시 받지 않게 적어 둔다. 되돌렸으면 true */
export function rollbackUpdate({ info = installInfo() } = {}) {
  const note = info && updateNote(info.root);
  const app = info && join(info.root, "app"); const old = info && join(info.root, "app.old"); const bad = info && join(info.root, "app.bad");
  if (note?.state !== "trying" || !existsSync(join(old, "bin", "dalgrak-helper.mjs"))) return false;
  try {
    rmSync(bad, { recursive: true, force: true });
    move(app, bad);
    try { move(old, app); } catch (error) { move(bad, app); throw error; }
    writeNote(info.root, { state: "bad", bad: note.to, from: note.from, at: new Date().toISOString() });
    try { rmSync(bad, { recursive: true, force: true }); } catch { /* 남아도 쓰이지 않는다 */ }
    return true;
  } catch { return false; }
}
/** 바꾼 새 버전이 아직 이어지지 않았는가 */
export const tryingUpdate = ({ info = installInfo() } = {}) => Boolean(info && updateNote(info.root)?.state === "trying");

/**
 * 가끔 부르는 확인 함수를 만든다. 한가할 때(일을 맡지 않았을 때)만 부른다.
 * @returns {() => Promise<{ updated: string } | { available: string } | null>} updated: 바꿨다(다시 켜야 한다). available: 새 버전이 있지만 스스로 바꾸지 않는다
 */
export function makeUpdater({ current, info = installInfo(), setting = updateSetting, latest = latestVersion, apply = applyUpdate, badVersion = () => { const note = info && updateNote(info.root); return note?.state === "bad" ? note.bad : null; }, now = () => Date.now(), everyMs = CHECK_EVERY_MS, firstDelayMs = Number(process.env.DALGRAK_UPDATE_FIRST_MS ?? 60_000), log = () => {} }) {
  let nextAt = now() + firstDelayMs;
  let told = null;
  // 공식 저장소에서 깐 것만 스스로 바꾼다
  const own = info?.repo === OFFICIAL;
  const source = own ? info : { repo: OFFICIAL, ref: "main" };
  return async () => {
    if (now() < nextAt) return null;
    nextAt = now() + everyMs;
    if (setting() === "off") return null;
    const version = await latest(source);
    if (!version || !newer(version, current)) return null;
    if (version === badVersion()) return null; // 지난번에 켜지지 않아 되돌린 버전
    if (!own) { if (told !== version) { told = version; return { available: version }; } return null; }
    log(`새 버전(${version})으로 바꾸고 있어요.`);
    const result = await apply({ info, current });
    if (result.ok) return { updated: result.version };
    log(`새 버전으로 바꾸지 못했어요(${result.why}). 지금 버전으로 계속 써요.`);
    // 실패하면 한 시간 뒤에 다시 본다
    nextAt = now() + Math.min(everyMs, 60 * 60_000);
    return null;
  };
}
