import { statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir, read } from "./store.mjs";

// 바탕화면의 '달그락 대장간'을 눌렀는데 연결 앱은 켜져 있고 달그락의 '허용'을 아직 안 했을 때, 켜져 있는 것에게 허용 화면을 다시 열라고 알린다.
//
// 허용 결과를 받는 것은 켜져 있는 연결 앱이라 바로가기가 대신 열 수 없다. 로그인 주소를 파일에 적어 두지도 않는다.
// 쪽지(login-open)에는 아무 뜻도 없다: 있으면 다시 열고, 읽은 쪽이 지운다. 이 컴퓨터의 내 계정만 쓸 수 있는 폴더에 둔다.

const note = () => join(configDir(), "login-open");
const drop = () => { try { unlinkSync(note()); return true; } catch { return false; } };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 허용 화면을 다시 열라고 알리고, 켜져 있는 것이 들었는지 본다. 듣지 않으면(인터넷이 없어 기다리는 중 등) false */
export async function askOpenLogin({ waitMs = 4000 } = {}) {
  try { read("settings.json"); writeFileSync(note(), "", { mode: 0o600 }); } catch { return false; }
  const until = Date.now() + waitMs;
  while (Date.now() < until) { await wait(100); try { statSync(note()); } catch { return true; } }
  return !drop();
}

/** 쪽지가 올 때마다 부른다. 보기 전부터 있던 묵은 쪽지는 버린다. @returns 그만 보기 */
export function onOpenLogin(run, { everyMs = 300 } = {}) {
  drop();
  const timer = setInterval(() => { if (drop()) run(); }, everyMs);
  return () => clearInterval(timer);
}

/** 기다리는 일(알림 창, 오래 쉬기)을 쪽지가 오면 바로 끝낸다 */
export async function untilOpenLogin(run) {
  const cancel = new AbortController(); const stop = onOpenLogin(() => cancel.abort());
  try { return await run(cancel.signal); } finally { stop(); }
}
