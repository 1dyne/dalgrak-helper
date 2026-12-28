// 여러 일을 함께 할 때 같은 것을 동시에 만지지 않게 하는 자물쇠(이 프로세스 안).
//   folder:<프로젝트>:<방>  작업 폴더에서 그 방이 하는 일. 담당 달그락들은 제 자리만 잡고 함께 일한다(HW는 펌웨어, SW는 앱).
//                      대장은 어느 파일이든 만질 수 있어 모든 자리를 잡는다.
//   port:<주소>        보드 하나. 올리는 중에 다른 일이 같은 포트를 열면 둘 다 실패한다.
//   arduino:<폴더>     arduino-cli·보드 지원 파일·라이브러리를 받는 일. 두 번 받지 않는다.

const held = new Map(); // 이름 → { who, waiting: [] }

/** 비어 있으면 잡고 푸는 함수를, 누가 쓰고 있으면 null을 돌려준다 */
export function tryAcquire(name, who = null) {
  if (held.has(name)) return null;
  held.set(name, { who, waiting: [] });
  return releaser(name);
}
/** 지금 누가 쓰고 있는가 (잡을 때 적은 값) */
export const holder = (name) => held.get(name)?.who ?? null;

function releaser(name) {
  let done = false;
  return () => {
    if (done) return; done = true;
    const lock = held.get(name); if (!lock) return;
    const next = lock.waiting.shift();
    if (!next) { held.delete(name); return; }
    lock.who = next.who; next.take(releaser(name));
  };
}

/** 차례를 기다려 잡는다. 기다려야 하면 onWait를 한 번 부른다. 멈추라는 신호가 오면 줄에서 빠지고 실패한다 */
export async function acquire(name, { who = null, onWait = () => {}, signal } = {}) {
  const now = tryAcquire(name, who); if (now) return now;
  onWait(holder(name));
  return new Promise((resolve, reject) => {
    const lock = held.get(name);
    if (!lock) return resolve(tryAcquire(name, who));
    const entry = { who, take: (release) => { signal?.removeEventListener("abort", quit); resolve(release); } };
    const quit = () => { const at = lock.waiting.indexOf(entry); if (at >= 0) lock.waiting.splice(at, 1); reject(Object.assign(new Error("연결 앱을 끄는 중이라 멈췄어요."), { code: "stopped" })); };
    if (signal?.aborted) return quit();
    signal?.addEventListener("abort", quit, { once: true });
    lock.waiting.push(entry);
  });
}

export async function withLock(name, work, options) {
  const release = await acquire(name, options);
  try { return await work(); } finally { release(); }
}
