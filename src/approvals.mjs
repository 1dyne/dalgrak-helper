import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { read, write } from "./store.mjs";
import { dialogOn, nativeAsk } from "./dialog.mjs";

// 사람에게 묻는 일을 한곳에 모은다: 코딩 권한을 처음 열 때의 동의, 그리고 AI가 하려는
// 위험할 수 있는 일(허용 목록에 없는 명령, 보드에 올리기, 라이브러리 받기, 기기에 설치하기)의 확인.
//
// 원칙
//   - 대답은 이 컴퓨터의 연결 앱 창에서만 받는다. 달그락 서버나 AI가 대신 "예"라고 할 수 없다.
//   - 창이 없어(컴퓨터를 켤 때 함께 켜짐) 물을 수 없으면 하지 않고, 기다리는 요청으로 적어 둔다.
//     사람이 `dalgrak-helper approve`로 보고 허락하면 다음 턴부터 된다.
//   - "항상"으로 허락한 것은 프로젝트별로 정확히 그 일(명령 글자 그대로, 스크립트 내용의 지문)에만 통한다.

const APPROVALS_FILE = "approvals.json";
const PENDING_FILE = "pending-approvals.json";
const ASK_TIMEOUT_MS = 5 * 60_000;
const MAX_PENDING = 30;

export const sha256 = (text) => createHash("sha256").update(String(text)).digest("hex");

// ── 터미널에 묻기 ────────────────────────────────────────────────────────────

let asking = Promise.resolve();
/**
 * 터미널에 한 번 묻는다. 한 번에 하나씩만 묻는다(두 질문이 겹치면 줄을 선다).
 * @returns {Promise<string|null>} 사람이 친 글. 5분 안에 대답이 없으면 null
 */
export function askLine(question, { timeoutMs = ASK_TIMEOUT_MS, input = process.stdin, output = process.stdout } = {}) {
  const run = async () => {
    // 창 없이 뒤에서 도는 중이면 운영체제의 알림 창으로 묻는다(dialog.mjs). 고른 단추를 터미널에서 친 글자로 바꿔 돌려준다.
    if (input === process.stdin && !process.stdin.isTTY && dialogOn()) {
      const picked = await nativeAsk({ text: question, buttons: dialogButtons(question), timeoutSec: timeoutMs / 1000 });
      return picked === null ? null : ["n", "y", "a"][picked];
    }
    const rl = createInterface({ input, output });
    rl.on("SIGINT", () => { rl.close(); process.emit("SIGINT"); });
    try { return await rl.question(`\n${question}`, { signal: AbortSignal.timeout(timeoutMs) }); }
    catch { return null; }
    finally { rl.close(); }
  };
  const result = asking.then(run, run);
  asking = result.catch(() => {});
  return result;
}

/** 알림 창의 단추. 첫 단추(기본)는 언제나 거절이고, 순서는 n · y · a 다 */
export const dialogButtons = (question) => (/y = /.test(question) ? ["안 돼요", "이번만", ...(/a = /.test(question) ? ["항상"] : [])] : /\(y\/n\)/.test(question) ? ["아니요", "예"] : ["닫기", "확인"]);

export const isYes = (answer) => /^\s*(y|yes|네|예|응|ㅇ)\s*$/i.test(String(answer ?? ""));
export const isAlways = (answer) => /^\s*(a|always|항상)\s*$/i.test(String(answer ?? ""));
/** 예/아니오 질문. true | false | null(대답 없음) */
export async function askYesNo(question, options) {
  const answer = await askLine(question, options);
  return answer === null ? null : isYes(answer);
}
/** 사람에게 물을 수 있는가: 터미널 창이 있거나, 뒤에서 돌며 알림 창을 띄울 수 있거나 */
export const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY) || dialogOn();

// ── 코딩 권한(처음 한 번) ────────────────────────────────────────────────────

/** "on" = 허락함, "off" = 쓰지 않음, undefined = 아직 묻지 않음 */
export const codingSetting = () => (process.env.DALGRAK_CODING === "on" || process.env.DALGRAK_CODING === "off" ? process.env.DALGRAK_CODING : read("settings.json")?.coding);
export const setCoding = (value) => write("settings.json", { ...(read("settings.json") ?? {}), coding: value });

export const CODING_QUESTION = (root) => `달그락의 AI가 이 컴퓨터에서 코드를 만들고 돌려도 될까요?
  - 프로젝트마다 ${root} 아래의 폴더 하나에서만 파일을 만들고 고쳐요. 그 폴더 밖의 파일은 쓰지 않아요.
  - 그 폴더 안에서 실행·빌드·펌웨어 컴파일을 하고, 연결된 보드에 올릴 수 있어요.
  - 지우기·권한 바꾸기·인터넷으로 내보내기 같은 명령과 보드 올리기·기기 설치는 이 창에서 한 번 더 여쭤봐요.
  - 무엇을 실행했고 어떤 파일이 바뀌었는지는 답과 함께 알려 드려요.
허락할까요? (y/n) `;

/**
 * 달그락 화면에 "연결 앱 창에서 확인을 기다리고 있어요"를 알리는 사건(approval)을 보낸다.
 * 알림일 뿐이다: 허락은 이 컴퓨터의 창에서만 받고, 알리지 못해도 묻는 일은 그대로 한다.
 * 모양은 달그락 서버의 docs/HELPER-CODING.md 3절: { state, kind, label }. label은 300자까지.
 * @param {(event: { state: "waiting"|"allowed"|"denied"|"no_answer"|"no_window", kind: string, label: string }) => void|Promise<void>} onApproval
 */
export const APPROVAL_LABEL_MAX = 300;
const tell = async (onApproval, state, kind, label) => { try { await onApproval?.({ state, kind, label: String(label ?? "").replace(/\s+/g, " ").trim().slice(0, APPROVAL_LABEL_MAX) }); } catch { /* 알림이 안 가도 묻는 일은 한다 */ } };
const CODING_LABEL = "이 컴퓨터에서 코드를 만들고 돌리기 (처음 한 번만 물어요)";

/**
 * 코딩 권한을 쓸 수 있는지. 처음이면 한 번 묻고 기억한다.
 * 부를 때: consent(say, onApproval). onApproval에는 묻기 직전(waiting)과 대답 뒤(allowed·denied·no_answer),
 * 창이 없어 묻지 못했을 때(no_window)를 알린다.
 * @returns {Promise<{ on: boolean, why: string }>} why: on | off | no_window | no_answer
 */
export function makeCodingConsent({ get = codingSetting, set = setCoding, ask = askYesNo, canAsk = interactive, root }) {
  let pending = null;
  return async (say = async () => {}, onApproval = async () => {}) => {
    const value = get();
    if (value === "on") return { on: true, why: "on" };
    if (value === "off") return { on: false, why: "off" };
    if (!canAsk()) { await tell(onApproval, "no_window", "coding", CODING_LABEL); return { on: false, why: "no_window" }; }
    pending ??= (async () => {
      await say("컴퓨터의 연결 앱 창에서 코딩 권한을 허락해 주세요 (처음 한 번만 물어요)");
      await tell(onApproval, "waiting", "coding", CODING_LABEL);
      // 묻다가 문제가 나도 화면이 "기다리는 중"에 머물지 않게, 결과는 꼭 알린다.
      let state = "no_answer";
      try {
        const answer = await ask(CODING_QUESTION(root));
        if (answer === null) return { on: false, why: "no_answer" };
        set(answer ? "on" : "off");
        state = answer ? "allowed" : "denied";
        return { on: answer, why: answer ? "on" : "off" };
      } finally { await tell(onApproval, state, "coding", CODING_LABEL); }
    })().finally(() => { pending = null; });
    return pending;
  };
}

export const CODING_OFF_NOTE = {
  off: "이 컴퓨터의 연결 앱에서 코딩 권한을 꺼 두셨어요. 그래서 파일을 만들거나 명령을 실행하지 않고 대화와 설계만 해요. 켜려면 연결 앱 창에서 `dalgrak-helper coding on`을 실행해 주세요.",
  no_window: "연결 앱이 창 없이 켜져 있어 코딩 권한을 여쭤볼 수 없었어요. 그래서 이번에는 대화와 설계만 해요. 터미널에서 `dalgrak-helper coding on`을 한 번 실행하면 다음부터 코드 작업을 해요.",
  no_answer: "연결 앱 창에서 대답이 없어서 이번에는 파일을 만들거나 명령을 실행하지 않았어요. 연결 앱 창에서 y를 누른 뒤 다시 말해 주세요."
};

// ── 일마다 확인(게이트) ──────────────────────────────────────────────────────

const approvals = () => read(APPROVALS_FILE) ?? {};
const keyOf = (kind, key) => `${kind}:${sha256(key).slice(0, 32)}`;
export const approved = (projectId, kind, key) => approvals()[projectId ?? "none"]?.[keyOf(kind, key)] != null;
export function approve(projectId, kind, key, label = "") {
  const all = approvals();
  const mine = all[projectId ?? "none"] ?? {};
  mine[keyOf(kind, key)] = { kind, label: String(label).slice(0, 300), at: new Date().toISOString() };
  all[projectId ?? "none"] = mine;
  write(APPROVALS_FILE, all);
}
export function revokeAll(projectId) {
  const all = approvals();
  if (projectId) delete all[projectId]; else for (const k of Object.keys(all)) delete all[k];
  write(APPROVALS_FILE, all);
}
export const listApprovals = () => Object.entries(approvals()).flatMap(([projectId, items]) => Object.values(items).map((item) => ({ projectId, ...item })));

export const pending = () => read(PENDING_FILE) ?? [];
function addPending(entry) {
  const list = pending().filter((p) => !(p.projectId === entry.projectId && p.kind === entry.kind && p.keyHash === entry.keyHash));
  list.push(entry);
  write(PENDING_FILE, list.slice(-MAX_PENDING));
}
export const clearPending = (keep = () => false) => write(PENDING_FILE, pending().filter(keep));
/** 기다리는 요청 하나를 허락한다 (dalgrak-helper approve) */
export function approvePending(entry) {
  const all = approvals();
  const mine = all[entry.projectId ?? "none"] ?? {};
  mine[`${entry.kind}:${entry.keyHash}`] = { kind: entry.kind, label: entry.label, at: new Date().toISOString() };
  all[entry.projectId ?? "none"] = mine;
  write(APPROVALS_FILE, all);
  clearPending((p) => !(p.projectId === entry.projectId && p.kind === entry.kind && p.keyHash === entry.keyHash));
}

export const KIND_LABEL = { command: "명령 실행", upload: "보드에 펌웨어 올리기", library: "Arduino 라이브러리 받기", device: "같은 네트워크의 기기에 설치·실행", network: "인터넷 연결" };

/**
 * 사람 확인을 거치는 문. 이미 "항상"으로 허락한 일이면 통과, 창이 있으면 묻고, 없으면 기다리는 요청으로 남긴다.
 * @param {{ projectId: string|null, projectName?: string, kind: string, key: string, label: string, detail?: string,
 *   ask?: (q: string) => Promise<string|null>, canAsk?: () => boolean, say?: (t: string) => void|Promise<void>, allowAlways?: boolean,
 *   onApproval?: (event: { state: string, kind: string, label: string }) => void|Promise<void> }} options
 *   onApproval: 묻기 직전(waiting)과 대답 뒤(allowed·denied·no_answer), 창이 없어 묻지 못했을 때(no_window)를 달그락 화면에 알린다.
 *   이미 "항상"으로 허락해 둔 일은 묻지 않으므로 알리지도 않는다.
 * @returns {Promise<{ ok: boolean, how: "remembered"|"once"|"always"|"denied"|"no_answer"|"no_window", message: string }>}
 */
export async function gate({ projectId, projectName = "", kind, key, label, detail = "", ask = askLine, canAsk = interactive, say = async () => {}, allowAlways = true, onApproval = async () => {} }) {
  if (approved(projectId, kind, key)) return { ok: true, how: "remembered", message: "" };
  const what = KIND_LABEL[kind] ?? kind;
  if (!canAsk()) {
    addPending({ projectId: projectId ?? null, projectName, kind, keyHash: sha256(key).slice(0, 32), label: String(label).slice(0, 300), detail: String(detail).slice(0, 2000), at: new Date().toISOString() });
    await tell(onApproval, "no_window", kind, label);
    return { ok: false, how: "no_window", message: `사람 확인이 필요한 일(${what})인데 연결 앱이 창 없이 켜져 있어 여쭤볼 수 없었어요. 하지 않았어요. 사용자에게 터미널에서 \`dalgrak-helper approve\`를 실행해 이 요청을 확인해 달라고 안내해 주세요. 허락하면 다음에 다시 시도할 수 있어요.` };
  }
  await say(`컴퓨터의 연결 앱 창에서 확인해 주세요: ${what}`);
  await tell(onApproval, "waiting", kind, label);
  // 묻다가 문제가 나도 화면이 "기다리는 중"에 머물지 않게, 결과는 꼭 알린다.
  let state = "no_answer";
  try {
    const answer = await ask(`[확인] ${projectName ? `「${projectName}」에서 ` : ""}AI가 이 일을 하려고 해요: ${what}\n  ${String(label).replace(/\n/g, "\n  ")}${detail ? `\n${String(detail).split("\n").map((l) => `  │ ${l}`).join("\n")}` : ""}\n해도 될까요? (y = 이번만${allowAlways ? ", a = 이 프로젝트에서 항상" : ""}, n = 안 돼요) `);
    if (answer === null) return { ok: false, how: "no_answer", message: `연결 앱 창에서 5분 동안 대답이 없어 하지 않았어요 (${what}). 사용자에게 연결 앱 창을 봐 달라고 말해 주세요.` };
    if (allowAlways && isAlways(answer)) { approve(projectId, kind, key, label); state = "allowed"; return { ok: true, how: "always", message: "" }; }
    if (isYes(answer)) { state = "allowed"; return { ok: true, how: "once", message: "" }; }
    state = "denied";
    return { ok: false, how: "denied", message: `사용자가 연결 앱 창에서 허락하지 않았어요 (${what}). 같은 일을 다시 시도하지 말고, 다른 방법을 제안하거나 사용자에게 물어봐 주세요.` };
  } finally { await tell(onApproval, state, kind, label); }
}
