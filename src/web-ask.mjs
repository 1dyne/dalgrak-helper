import * as dalgrak from "./dalgrak.mjs";

// 사람에게 묻는 일을 달그락 화면의 단추로 받는다. 비개발자는 이 앱의 검은 창을 보지 않는다.
//
//   - 서버가 받는다고 알려 준(features의 "approval_web") 뒤에만 쓴다. 옛 서버에서는 지금까지처럼 창에서만 묻는다.
//   - 화면에서 답할 수 있는 사람은 같은 달그락 계정으로 로그인한 본인뿐이다. 이 앱의 증표나 AI의 도구로는 답할 수 없다(서버가 막는다).
//   - 물음 하나에 답은 한 번이고, 물음마다 새 번호를 쓴다. 답이 없으면 하지 않는다.
//   - 화면에서 허락하지 못하게 하려면 DALGRAK_WEB_APPROVAL=off (그러면 이 앱의 창에서만 묻는다).

export const WEB_ASK_MS = 9 * 60_000;
const ANSWERS = { once: "y", always: "a", no: "n" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let on = false;
/** 서버가 화면 허락을 받는지. relay가 인사 응답을 볼 때마다 알려 준다 */
export const setWebAsk = (value) => { on = Boolean(value); };
export const webAskOn = () => on && process.env.DALGRAK_WEB_APPROVAL !== "off";

// 길이를 넘는 명령은 잘린 채로 허락받지 않게, 잘렸다고 적는다.
const cut = (text, max) => { const s = String(text ?? ""); return s.length > max ? `${s.slice(0, max - 40)}\n…(길어서 뒤 ${s.length - max + 40}자는 보이지 않아요)` : s; };

/**
 * 달그락 화면에 묻고 답을 기다린다.
 * @param {{ kind: string, label: string, detail?: string, always?: boolean, projectId?: string|null, projectName?: string }} what
 * @returns {Promise<"y"|"a"|"n"|null>} 답이 없거나 물을 수 없으면 null
 */
export async function askWeb(what, { call = dalgrak.call, signal, timeoutMs = WEB_ASK_MS, retryMs = 1500 } = {}) {
  const post = async (body, ms) => {
    const response = await call("/api/helper/asks", body, { timeoutMs: ms });
    if (response.status === 404 || response.status === 400) return { gone: true };
    if (!response.ok) throw new Error(`asks ${response.status}`);
    return response.json();
  };
  const until = Date.now() + timeoutMs;
  const open = { open: { kind: what.kind, label: cut(what.label, 4000), detail: cut(what.detail, 4000), always: Boolean(what.always), projectId: what.projectId ?? null, projectName: String(what.projectName ?? "").slice(0, 200) } };
  let id = null;
  let result = null;
  while (Date.now() < until && !signal?.aborted) {
    try {
      const reply = await post(id ? { wait: id } : open, 40_000);
      if (reply.gone) { if (!id) return null; id = null; continue; } // 서버가 다시 켜져 물음을 잊었다: 다시 올린다
      if (!id) { id = reply.id ?? null; if (!id) return null; continue; }
      if (ANSWERS[reply.answer]) { result = ANSWERS[reply.answer]; break; }
    } catch { await sleep(retryMs); }
  }
  // 답이 났거나(창에서 먼저 답함) 시간이 지났으면 화면의 물음을 거둔다.
  if (id && result === null) await post({ close: id }, 10_000).catch(() => null);
  return signal?.aborted ? null : result;
}
