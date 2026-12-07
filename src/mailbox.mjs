import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./store.mjs";

// AI 쪽(Claude Code·Codex가 띄운 작은 도구 서버)과 연결 앱 본체 사이의 우체통.
// 도구 서버는 스스로 아무것도 실행하지 않는다. "이걸 해 주세요"라는 쪽지를 폴더에 놓고 기다릴 뿐이고,
// 컴파일·보드 올리기·SSH·사람에게 묻기는 모두 연결 앱 본체가 한다. 그래서
//   - 터미널에서 사람에게 묻는 일을 본체가 할 수 있고(도구 서버에는 창이 없다),
//   - 무엇을 했는지가 본체 한곳에 남고,
//   - 쪽지에는 정해진 일 이름과 인자만 들어 있어, 쪽지를 지어내도 정해진 일(그리고 그 안의 확인)밖에 못 한다.
// 포트를 열지 않는다. 폴더는 연결 앱의 설정 폴더 안(나만 읽고 쓰는 0700)에 턴마다 새로 만든다.

const ID = /^[A-Za-z0-9-]{8,64}$/;

export function createMailbox(root = join(configDir(), "mailbox")) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(root, "turn-"));
}
export const removeMailbox = (dir) => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 다음에 지워진다 */ } };

function writeJson(path, value) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  renameSync(temp, path);
}

/**
 * 쪽지를 받아 처리한다. handler(op, args) → 돌려줄 값. 멈추려면 stop().
 */
export function serveMailbox(dir, handler, { intervalMs = 100 } = {}) {
  const busy = new Set();
  const tick = () => {
    let names;
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const id = name.endsWith(".req.json") ? name.slice(0, -9) : null;
      if (!id || !ID.test(id) || busy.has(id)) continue;
      busy.add(id);
      let request = null;
      try { request = JSON.parse(readFileSync(join(dir, name), "utf8")); } catch { /* 깨진 쪽지 */ }
      try { rmSync(join(dir, name), { force: true }); } catch { /* 이미 없음 */ }
      Promise.resolve()
        .then(() => (request && typeof request.op === "string" ? handler(request.op, request.args && typeof request.args === "object" ? request.args : {}) : { ok: false, text: "요청을 읽지 못했어요." }))
        .catch((error) => ({ ok: false, text: `연결 앱에서 문제가 났어요: ${error?.message ?? error}` }))
        .then((result) => { try { writeJson(join(dir, `${id}.res.json`), result ?? { ok: false, text: "" }); } catch { /* 폴더가 지워짐 */ } });
    }
  };
  const timer = setInterval(tick, intervalMs);
  return { stop: () => clearInterval(timer), tick };
}

/** 쪽지를 놓고 답을 기다린다 (도구 서버 쪽) */
export async function requestMailbox(dir, op, args, { timeoutMs = 60 * 60_000, intervalMs = 100, onWait = () => {} } = {}) {
  const id = randomUUID();
  writeJson(join(dir, `${id}.req.json`), { op, args });
  const answer = join(dir, `${id}.res.json`);
  const started = Date.now();
  for (let n = 0; Date.now() - started < timeoutMs; n++) {
    try {
      const result = JSON.parse(readFileSync(answer, "utf8"));
      try { rmSync(answer, { force: true }); } catch { /* 그대로 둔다 */ }
      return result;
    } catch { /* 아직 */ }
    if (n % 100 === 99) onWait(Date.now() - started);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { ok: false, text: "연결 앱이 대답하지 않았어요. 연결 앱이 켜져 있는지 확인해 주세요." };
}
