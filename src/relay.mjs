import { randomUUID } from "node:crypto";
import { session } from "./session.mjs";
import { buildInstructions, friendly, listModels, nowText, runTurn, TurnError } from "./agent.mjs";
import { OPEN_TOOL } from "./bench.mjs";
import * as dalgrak from "./dalgrak.mjs";
import * as openai from "./openai-auth.mjs";
import { read, remove, write } from "./store.mjs";
import { checkHealth } from "./health.mjs";
import { runCodexTurn } from "./codex.mjs";
import { CLAUDE_MODELS, claudeAvailable, claudeLoggedIn, isClaudeModel, rememberAnswer, runClaudeTurn, TALK_RULE } from "./claude-code.mjs";
import { codingSetting, setCoding } from "./approvals.mjs";
import { createEar } from "./ear.mjs";
import { openCoding } from "./coding.mjs";
import { acquire, holder, tryAcquire } from "./locks.mjs";
import { createMailbox, removeMailbox, serveMailbox } from "./mailbox.mjs";
import { setWebAsk } from "./web-ask.mjs";
import { withHeartbeat } from "./compile.mjs";
import { handleShape3d, shape3dStatus } from "./shape3d.mjs";

// 달그락 서버에 "할 일 있나요?"를 계속 묻고, 일이 오면 이 컴퓨터에서 답을 만들어
// 조금씩 올려보낸다. 나가는 연결만 쓰므로 공유기 설정이나 포트 개방이 필요 없다.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 이 계정이 쓸 수 있는 모델 목록과, 따로 고르지 않았을 때 쓸 기본 모델 */
export async function loadModels({ hasChatgpt = openai.planEnabled(), hasClaude = claudeAvailable() && !(hasChatgpt && claudeLoggedIn() === false) } = {}) {
  // hasClaude: ChatGPT를 쓰는 사람에게 로그인하지 않은 Claude를 보여 주지 않는다(먼저 보이는 것이 기본이 되어 첫 말부터 실패한다)
  const preferred = process.env.DALGRAK_MODEL || read("settings.json")?.model;
  // ChatGPT 요금제와 Claude Code 가운데 이 컴퓨터에서 쓸 수 있는 것을 모두 보여준다.
  // Claude Code가 있으면 그쪽을 먼저 보여주고 기본으로 쓴다(로그인 증표를 이 앱이 맡지 않는 쪽이 먼저다).
  const models = [...(hasClaude ? CLAUDE_MODELS : []), ...(hasChatgpt ? await listModels(await openai.accessToken()) : [])];
  if (!models.length) throw new TurnError("no_models", "쓸 수 있는 AI가 없어요. ChatGPT에 로그인하거나 Claude Code를 설치해주세요.");
  return { models, model: (models.find((m) => m.slug === preferred) ?? models[0]).slug };
}
/** 아직 쓸 AI가 없어도 켜 둔다: 사람이 달그락 화면에서 고르면 그때 이어진다 */
export const modelsOrNone = (load = loadModels) => load().catch((error) => { if (error?.code === "no_models") return { models: [], model: null }; throw error; });
export const pickModel = async () => (await loadModels()).model;

/** 답을 만드는 방식. responses = 대화와 설계(기본), codex = 내 컴퓨터에서 코드·파일 작업 */
export const ENGINES = ["responses", "codex"];
export const engine = () => (ENGINES.includes(process.env.DALGRAK_ENGINE) ? process.env.DALGRAK_ENGINE : ENGINES.includes(read("settings.json")?.engine) ? read("settings.json").engine : "responses");
export const setEngine = (name) => write("settings.json", { ...(read("settings.json") ?? {}), engine: name });
export { codingSetting, setCoding };

const ROOM = { hw: "HW 달그락", sw: "SW 달그락", me: "ME 달그락", id: "ID 달그락", hwlead: "HW 달그락", main: "대장 달그락", chief: "대장 달그락" };
const whoOf = (job) => ({ name: ROOM[job.channel] ?? "다른 달그락", card: job.card?.title ?? null, background: !!job.background });
/** 작업 폴더를 다른 턴이 쓰고 있을 때 AI에게 전할 말. 못 한다고만 하지 않고, 누가 무엇을 하는지와 넘길 길을 알린다 */
const busyNote = (who) => `지금 이 프로젝트의 작업 폴더는 ${who?.name ?? "다른 달그락"}이 쓰고 있어요${who?.card ? ` (「${who.card}」)` : ""}. 두 곳에서 함께 고치면 서로의 코드를 덮어쓰므로, 이번 턴에는 파일과 명령을 쓰지 않아요. 사용자의 말에는 바로 답하고, 코드에서 할 일이 있으면 카드로 적어 그 방에 맡긴 뒤(set_work_board, update_work_card) 누가 이어서 하는지 사용자에게 사실대로 말해 주세요.`;
const OPEN_FAILED = "이번에는 이 컴퓨터의 작업 폴더를 열지 못해 파일을 만들거나 명령을 실행하지 않아요. 코드가 필요하면 그 사실을 사용자에게 알려 주세요.";

// 작업 폴더의 자리. 담당 달그락들은 저마다 제 자리만 잡아 함께 일한다: HW가 펌웨어를 쓰는 동안 SW는 앱을 만든다.
// 대장은 어느 파일이든 만질 수 있으므로 모든 자리를 잡는다. 같은 종류의 일이 두 방에 겹치는 것은 서버가 맡길 때 막는다.
const ROOMS = ["hw", "sw", "me", "id"];
const seatsOf = (job) => { const room = job.channel === "hwlead" ? "hw" : job.channel; return (ROOMS.includes(room) ? [room] : [...ROOMS, "main"]).map((seat) => `folder:${job.projectId}:${seat}`); };

/**
 * 작업 폴더를 연다(자리는 seatsOf).
 * 사람의 말이면 기다리지 않고 바로 알리고, 뒤에서 하는 일이면 차례를 기다린다.
 */
async function openFolder({ open, args, job, log, onStatus, signal }) {
  const who = whoOf(job); const taken = [];
  const release = () => { for (const free of taken.splice(0)) free(); };
  try {
    for (const name of seatsOf(job)) {
      const free = tryAcquire(name, who);
      if (!free && !job.background) { const now = holder(name); release(); return { off: busyNote(now), busy: true }; }
      taken.push(free ?? await acquire(name, { who, signal, onWait: (now) => onStatus(`${now?.name ?? "다른 달그락"}이 작업 폴더를 쓰고 있어 끝나기를 기다려요`) }));
    }
    const opened = await open(args);
    if (opened.off) { release(); return opened; }
    const close = opened.close;
    opened.close = () => { try { close?.call(opened); } finally { release(); } };
    return opened;
  } catch (error) {
    release();
    if (signal?.aborted) throw error;
    log(`코드 작업을 열지 못해 대화만 해요: ${error?.message ?? error}`);
    return { off: OPEN_FAILED };
  }
}

/**
 * 대장이 사람의 말에 답하다가 작업 폴더가 필요하다고 할 때, 그 일을 담당 달그락에게 넘긴다. 넘기면 바로 돌아와 사람과 이야기를 잇는다:
 * 컴파일이 안 되는 까닭을 대장이 직접 살피느라 사람을 몇 분씩 기다리게 하지 않는다.
 * 옛 서버이거나 뒤에서 일할 자리가 없으면 null이고, 그때는 이 턴에서 폴더를 연다(할 수 있는 일은 줄지 않는다).
 */
export async function handOver(job, args, call = dalgrak.call) {
  if (!job.delegate) return null;
  const text = (value, max) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
  try {
    const response = await call("/api/helper/handoff", { jobId: job.id, reason: text(args?.reason, 400) ?? "", title: text(args?.title, 80), owner: ["hw", "sw"].includes(args?.who) ? args.who : undefined }, { timeoutMs: 15_000 });
    const body = response.ok ? await response.json() : null;
    return body?.handed && typeof body.text === "string" ? body.text : null;
  } catch { return null; }
}

/**
 * 한 턴을 고른 엔진으로 한다. Codex가 없거나 아무 말도 하기 전에 실패하면, 그 턴만 일반 엔진으로 한다.
 * (이미 글이 흘러나온 뒤의 실패는 그대로 알린다 — 같은 말을 두 번 하게 하지 않는다.)
 *
 * 프로젝트가 열려 있고 Claude Code나 Codex가 답할 때는 코드 작업을 연다(coding.mjs): 사용자가 연결 앱에서
 * 코딩 권한을 허락했으면 프로젝트 작업 폴더에서 일하고, 아니면 지금까지처럼 대화와 설계만 한다.
 *
 * 서버가 '지금 상황'(job.now)을 함께 넘긴 사람의 말은 물음에 먼저 답한다: 설계를 내려놓거나 폴더를 훑지 않고 AI를 바로 부르고,
 * AI가 파일이나 명령이 필요하다고 할 때(open_workspace) 담당 달그락에게 넘기고(handOver), 넘길 수 없으면 그때 폴더를 열어 이어서 한다.
 */
export async function answer({ job, context, version, onDelta, onStatus, onActivity = () => {}, onApproval = () => {}, log = () => {}, which = engine(), codexTurn = runCodexTurn, responsesTurn = runTurn, claudeTurn = runClaudeTurn, open = openCoding, hand = handOver, benchBin, signal, ear = null }) {
  const model = context.models.some((m) => m.slug === job.model) ? job.model : context.model;
  if (!model) throw new TurnError("no_models", "그 컴퓨터에 답할 AI가 아직 없어요. Claude에 로그인하거나 ChatGPT를 연결해 주세요.");
  let instructions = buildInstructions({ serverInstructions: context.serverInstructions, guide: context.guide, job });
  const claude = isClaudeModel(model);
  // PDF는 Claude Code 방식만 읽는다. 다른 방식에서는 말없이 버리지 않고, 못 읽었다고 AI에게 알려 사용자에게 전하게 한다.
  if (!claude && (job.docs ?? []).length) job = { ...job, text: `${job.text}\n\n(사용자가 PDF를 함께 보냈지만 이 방식에서는 PDF를 읽을 수 없어요. 필요한 부분을 글로 붙여 달라고 해주세요.)` };
  const canCode = Boolean(job.projectId && (claude || which === "codex"));
  const openArgs = { job, engine: claude ? "claude" : "codex", onStatus, onApproval, tools: context.tools, log };
  const openNow = () => openFolder({ open, args: openArgs, job, log, onStatus, signal });
  const claudeBase = { model, server: dalgrak.server(), getDalgrakToken: dalgrak.accessToken, toolTitles: new Map(context.tools.map((t) => [t.name, t.title ?? t.name])), onDelta, onStatus, signal, ear };
  const shared = { model, instructions, getToken: openai.accessToken, callTool: (name, args) => dalgrak.mcp.callTool(name, args, job), onDelta, onStatus, signal, ear };

  let coding = null; let offNote = ""; let first = "";
  try {
    if (canCode && job.now && !job.background) {
      const asked = { reason: null };
      const onOpen = async (args) => {
        if (coding) return { ok: true, text: "작업 폴더가 열려 있어요. 여기서 말을 마치면 이어서 해요." };
        const handed = await hand(job, args);
        if (handed) { onStatus("담당 달그락에게 맡겼어요"); return { ok: true, text: handed }; }
        const opened = await openNow();
        if (opened.off) return { ok: false, text: opened.off };
        coding = opened; asked.reason = String(args?.reason ?? "").slice(0, 400);
        return { ok: true, text: "작업 폴더를 열었어요. 여기서는 더 하지 말고 말을 마치세요. 곧바로 파일과 명령을 쓸 수 있는 상태로 이어서 하게 돼요." };
      };
      try { first = await talk({ claude, job, model, instructions, context, claudeTurn, claudeBase, responsesTurn, shared, onOpen, benchBin }); }
      catch (error) {
        // 일반 방식으로 먼저 답하지 못했고(로그인이 없는 등) 아직 아무 말도 하지 않았으면, 지금까지의 길로 한다.
        if (claude || error?.streamed || signal?.aborted) throw error;
        log(`먼저 답하기를 하지 못해 지금까지의 방식으로 답해요: ${error?.code ?? "error"}`);
      }
      if (first && !coding) return first;
      if (coding) {
        if (first) onDelta("\n\n");
        const need = asked.reason || "이번 말에 필요한 파일·명령 일";
        job = { ...job, now: undefined, followUp: true, text: first
          ? `(아래 말에는 이미 답했어요. 다시 답하지 말고 '지금 할 일'만 해요.)\n${job.text}\n\n# 네가 방금 한 답 (사용자가 이미 읽었어요)\n${first.slice(-4000)}\n\n# 지금 할 일\n작업 폴더가 열렸어요: ${need}. 이미 한 답을 되풀이하지 말고, 새로 알게 된 것과 고칠 것만 짧게 적어요. 지난 턴에서 남은 다른 일은 하지 않아요.`
          : `${job.text}\n\n(달그락이 붙인 말: 작업 폴더가 열렸어요. 필요한 일: ${need}. 지난 턴에서 남은 다른 일은 하지 않아요.)` };
        // '이번 말에 먼저 답한다'는 지침은 앞부분의 것이다. 그대로 두면 같은 말에 처음부터 다시 답한다
        instructions = buildInstructions({ serverInstructions: context.serverInstructions, guide: context.guide, job: first ? job : { ...job, followUp: false } });
        shared.instructions = instructions;
      }
    }
    if (!coding && canCode) { const opened = await openNow(); if (opened.off) offNote = opened.off; else coding = opened; }
    const finish = async (text) => {
      const all = [first, text].filter(Boolean).join("\n\n");
      if (!coding) return all;
      if (claude && first) rememberAnswer(job, all);
      const done = await coding.finish(all); onActivity(done.data); return done.text;
    };
    const withOff = offNote ? `${instructions}\n\n# 코드 작업\n${offNote}` : instructions;
    // 화면에서 Claude를 골랐으면 이 컴퓨터의 Claude Code에게 맡긴다(사용자의 Claude 구독).
    if (claude) return await finish(await claudeTurn({ ...claudeBase, job, instructions: withOff, coding }));
    // Codex는 코딩 권한이 있을 때만 쓴다(프로젝트 없이 하는 말은 예전처럼 Codex의 기본 폴더에서 한다).
    if (which === "codex" && offNote) onStatus(offNote.startsWith("지금 이 프로젝트") ? "작업 폴더를 다른 달그락이 쓰고 있어 대화로 답해요" : "코딩 권한이 꺼져 있어 일반 방식으로 답해요");
    else if (which === "codex") {
      try { return await finish(await codexTurn({ ...shared, job, version, coding })); }
      catch (error) {
        if (error?.streamed || signal?.aborted) throw error;
        log(`Codex로 하지 못해 일반 방식으로 답해요: ${error?.code ?? "codex_error"}`);
        onStatus(error?.code === "codex_missing" ? "Codex가 없어 일반 방식으로 답해요" : "Codex가 답하지 못해 일반 방식으로 답해요");
      }
    }
    const text = await responsesTurn({ ...shared, job, instructions: which === "codex" ? withOff : instructions, tools: context.tools });
    return [first, text].filter(Boolean).join("\n\n");
  } finally { coding?.close(); }
}

/** 물음에 먼저 답하기. 작업 폴더를 여는 도구 하나를 더 준다 */
async function talk({ claude, job, instructions, context, claudeTurn, claudeBase, responsesTurn, shared, onOpen, benchBin }) {
  if (claude) {
    const mailbox = createMailbox();
    const server = serveMailbox(mailbox, (op, args) => (op === OPEN_TOOL.name ? onOpen(args) : { ok: false, text: "먼저 작업 폴더를 열어 주세요." }));
    try { return await claudeTurn({ ...claudeBase, job, instructions, coding: null, talk: { mailbox, benchBin } }); }
    finally { server.stop(); removeMailbox(mailbox); }
  }
  return responsesTurn({
    ...shared, job: { ...job, text: `${nowText(job)}\n\n# 사용자의 이번 말\n${job.text}` },
    instructions: `${instructions}\n\n# 이 대화의 작업 방식\n- ${TALK_RULE(OPEN_TOOL.name)}`,
    tools: [...context.tools, OPEN_TOOL], callTool: (name, args) => (name === OPEN_TOOL.name ? onOpen(args) : shared.callTool(name, args))
  });
}

export const setModel = (slug) => write("settings.json", { ...(read("settings.json") ?? {}), model: slug });

// 답을 올리다 인터넷이 끊기면 버리지 않고 다시 보낸다. 서버는 소식이 15분 끊기면 그 턴을 닫으므로 그 안에서만 애쓴다.
// 잠깐 끊겼다 이어지면(와이파이 바뀜, 잠자기에서 깨어남) 그동안의 글과 답의 끝이 그대로 화면에 간다.
export const REPORT_GIVE_UP_MS = 12 * 60_000;
export async function report(jobId, events, { call = dalgrak.call, giveUpMs = REPORT_GIVE_UP_MS, baseMs = 500, now = () => Date.now(), wait = sleep } = {}) {
  if (!events.length) return true;
  const started = now();
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await call(`/api/helper/jobs/${jobId}`, { events });
      // 404·400: 서버가 그 일을 모르거나(다시 켜짐) 받지 않는다. 다시 보내도 같다.
      if (response.ok || response.status === 404 || response.status === 400) return response.ok;
    } catch (error) { if (error?.code === "signed_out") return false; }
    if (now() - started >= giveUpMs) return false;
    await wait(Math.min(15_000, baseMs * 2 ** Math.min(attempt, 5)));
  }
}

// 맡은 일들을 적어 둔다. 답하다가 연결 앱이 꺼지면(컴퓨터가 꺼짐, 새 버전으로 바뀜) 다시 켜졌을 때 서버에 "그 일은 끊겼어요"를 알려,
// 화면이 15분을 기다리지 않고 바로 "다시 보내기"를 보이게 한다. 적는 것은 일의 번호뿐이다(말의 내용은 적지 않는다).
const INFLIGHT_FILE = "inflight.json";
export const noteInflight = (ids) => { try { const list = [ids].flat().filter(Boolean); if (list.length) write(INFLIGHT_FILE, { id: list[0], ids: list, at: new Date().toISOString() }); else remove(INFLIGHT_FILE); } catch { /* 적지 못해도 일은 한다 */ } };
export async function closeInterrupted({ send = report, readImpl = () => read(INFLIGHT_FILE), log = () => {} } = {}) {
  const left = readImpl();
  const ids = [...new Set([left?.id, ...(Array.isArray(left?.ids) ? left.ids : [])])].filter((id) => typeof id === "string" && /^[0-9a-f-]{8,64}$/i.test(id)).slice(0, 12);
  if (!ids.length) return false;
  noteInflight(null);
  if (Date.now() - new Date(left.at ?? 0).getTime() > 75 * 60_000) return false;
  log("지난번에 답하다 꺼진 일이 있어, 화면에 알렸어요.");
  for (const id of ids) await send(id, [{ type: "error", code: "helper_restarted", message: "답하는 중에 연결 앱이 다시 켜졌어요. 한 번 더 보내 주세요." }], { giveUpMs: 20_000 });
  return true;
}

/** 서버가 받는다고 알려 준 기능인가 (일의 features). 옛 서버는 모르는 사건을 400으로 거절한다 */
const takes = (job, feature) => Array.isArray(job?.features) && job.features.includes(feature);

// 웹은 마지막 소식 뒤 15분 조용하면 멈춘 것으로 본다(절대 상한 75분). 긴 명령 하나나 긴 빌드처럼
// 아무 글도 나오지 않는 동안에도 몇 분마다 진행 글을 보낸다.
export const QUIET_MS = 4 * 60_000;
export const QUIET_CHECK_MS = 30_000;

export async function handle(job, context, log, { answerImpl = answer, send = report, quietMs = QUIET_MS, checkMs = QUIET_CHECK_MS, flushMs = 350, signal, ear = null } = {}) {
  let pending = [];
  let flushing = Promise.resolve();
  let lastNews = Date.now();
  let waiting = 0; let spoke = false;
  const flush = () => { const batch = pending; pending = []; flushing = flushing.then(() => send(job.id, batch)); return flushing; };
  const timer = setInterval(() => { if (pending.length) void flush(); }, flushMs);
  const push = (event) => {
    lastNews = Date.now();
    const last = pending.at(-1);
    if (event.type === "delta" && last?.type === "delta" && last.text.length < 4000) last.text += event.text;
    else pending.push(event);
    // 첫마디는 모으지 않고 바로 보낸다. 사람은 이것을 기다린다
    if (pending.length >= 40 || (event.type === "delta" && !spoke)) void flush();
    if (event.type === "delta") spoke = true;
  };
  ear?.told((id) => { push({ type: "heard", id }); void flush(); });
  // 조용한 동안의 소식. 사람의 대답을 기다리는 동안에는 보내지 않는다(화면의 "확인을 기다리고 있어요"를 지우지 않게).
  const beat = { heartbeatMs: checkMs, say: (text) => { if (!waiting && Date.now() - lastNews >= quietMs) push({ type: "status", text }); } };
  try {
    const text = await withHeartbeat(beat, (m) => `아직 하고 있어요 (${m}분째). 오래 걸리는 일이에요.`, answerImpl({
      job, context, version: context.version, log, signal, ear,
      onDelta: (delta) => push({ type: "delta", text: delta }),
      onStatus: (status) => push({ type: "status", text: status.slice(0, 200) }),
      // 무엇을 실행했고 어떤 파일이 바뀌었는지. 서버가 받는다고 알려 준 경우에만 사건으로 보낸다(그때는 답의 끝에 글로 붙이지 않는다).
      onActivity: (data) => { if (takes(job, "activity")) push({ type: "activity", commands: data.commands, ops: data.ops, denied: data.denied, files: data.files, removed: data.removed }); },
      // 연결 앱 창에서 사람의 확인을 기다린다 → 대답이 났다. 서버가 받는다고 알려 준 경우에만 보낸다.
      onApproval: (event) => {
        if (event.state === "waiting") waiting++; else if (event.state !== "no_window") waiting = Math.max(0, waiting - 1);
        if (takes(job, "approval")) { push({ type: "approval", state: event.state, kind: event.kind, label: String(event.label ?? "").slice(0, 300), ...(event.web && takes(job, "approval_web") ? { web: true } : {}) }); void flush(); }
      }
    }));
    push({ type: "done", text: (text || "답변이 비어 있어요. 다시 말씀해주세요.").slice(0, 20000) });
    log(`답변 완료 (${text.length}자)`);
    return { ok: true, code: null };
  } catch (error) {
    const code = error?.code ?? "helper_error";
    log(`답변 실패: ${code}`);
    push({ type: "error", code: String(code).slice(0, 80), message: friendly(code, error instanceof TurnError ? error.message : undefined).slice(0, 500) });
    return { ok: false, code: String(code) };
  } finally {
    clearInterval(timer);
    await flush();
  }
}

/** 뒤에서 함께 하는 일의 수. 사람의 말에 답하는 자리는 여기에 넣지 않는다 */
export const BACKGROUND_LANES = 2;

/** 코딩 권한 상태: "on" = 켜짐, "off" = 꺼짐, "ask" = 아직 묻지 않음(처음 코드 작업 때 연결 앱 창에서 묻는다) */
export const codingState = (setting = codingSetting()) => (setting === "on" || setting === "off" ? setting : "ask");

/**
 * 서버에 건네는 인사. coding(코딩 권한 상태)은 서버가 받는다고 알려 준(features에 "coding") 뒤부터만 싣는다:
 * 옛 서버는 모르는 항목이 있으면 인사 전체를 400으로 거절한다.
 */
/**
 * 이 연결 앱 한 대의 이름표. 같은 계정으로 연결 앱을 여러 대(노트북과 키링 등) 켜면 서버는 가장 나중에 켠 쪽에 일을 준다.
 * id는 켤 때마다 새로 만들고 저장하지 않는다. label은 운영체제와 칩 종류뿐이다(컴퓨터 이름은 보내지 않는다).
 */
const OS_NAME = { win32: "Windows", darwin: "macOS", linux: "Linux" };
export const newDevice = ({ now = Date.now(), platform = process.platform, arch = process.arch } = {}) => ({ id: randomUUID(), startedAt: now, label: `${OS_NAME[platform] ?? platform} ${arch}`.slice(0, 60) });

/** AI마다의 상태를 모르는 서버는 모르는 칸이 있는 인사를 통째로 거절한다 */
const withoutAis = ({ ais, ...home }) => home;
export function helloOf({ context, version, features = [], account = openai.account()?.email, coding = codingSetting(), shape3d = null, device = null, running = [], state = null, home = null }) {
  return {
    model: context.model, version,
    account: account ?? (context.models.some((m) => isClaudeModel(m.slug)) ? "Claude Code" : null),
    models: context.models.slice(0, 40).map((m) => ({ slug: String(m.slug).slice(0, 80), name: String(m.name).slice(0, 80) })),
    ...(Array.isArray(features) && features.includes("coding") ? { coding: codingState(coding) } : {}),
    ...(device && Array.isArray(features) && features.includes("device") ? { device } : {}),
    // 여러 일을 함께 할 수 있다: 사람의 말 한 자리는 늘 비워 두고, 뒤에서 하는 일은 여기 적은 수까지. running은 지금 맡고 있는 일들이다
    // (서버가 끊긴 일을 알아본다). 이것도 서버가 받는다고 한 뒤부터만 싣는다.
    ...(Array.isArray(features) && features.includes("lanes") ? { lanes: { background: BACKGROUND_LANES, running: running.slice(0, 12), ...(features.includes("say") ? { say: true } : {}) } } : {}),
    // 연결 앱의 상태 한 가지(health.mjs): ok · login · updating. 화면의 작은 표시가 이것을 읽는다.
    ...(state && Array.isArray(features) && features.includes("state") ? { state } : {}),
    // 이 컴퓨터(home.mjs): 여러 대 가운데 고를 수 있게 하는 이름, 함께 켜기와 AI 로그인의 상태.
    ...(home && Array.isArray(features) && features.includes("home") ? { home: features.includes("ais") ? home : withoutAis(home) } : {}),
    // 그림으로 외형 만들기를 이 컴퓨터에서 할 수 있는지. GPU는 이름과 메모리 크기만 싣는다. 이것도 서버가 받는다고 한 뒤부터만.
    ...(Array.isArray(features) && features.includes("shape3d") && shape3d?.state ? { shape3d: { state: shape3d.state, ...(shape3d.gpu ? { gpu: { name: String(shape3d.gpu.name).slice(0, 80), vramMb: shape3d.gpu.vramMb ?? null } } : {}), ...(shape3d.reason ? { reason: String(shape3d.reason).slice(0, 300) } : {}) } } : {})
  };
}

export async function prepare(version) {
  const init = await dalgrak.mcp.initialize(version);
  const tools = await dalgrak.mcp.listTools();
  // 긴 사용 규칙은 한 번 읽어 매 턴의 지침에 넣는다. 모델이 "읽으러 가는 것"에 기대지 않는다.
  const guide = tools.some((tool) => tool.name === "dalgeurak_guide") ? (await dalgrak.mcp.callTool("dalgeurak_guide", {})).text : "";
  return { serverInstructions: init.instructions ?? "", tools: tools.filter((tool) => tool.name !== "dalgeurak_guide"), guide, version, ...(await modelsOrNone()) };
}

/** 끌 때, 하던 일이 스스로 멈추기를 기다리는 시간 */
const STOP_MS = 10_000;

/**
 * 맡은 일들을 함께 돌린다. 서버가 자리를 보고 일을 주지만, 여기서도 한 번 더 지킨다:
 *   - 같은 프로젝트의 같은 방은 한 번에 하나 - 뒤에서 하는 일은 BACKGROUND_LANES개까지 - 사람의 말은 뒤에서 하는 일 때문에 기다리지 않는다
 * 자리가 없으면 버리지 않고 자리가 날 때 시작한다. 한 일이 잘못돼도 다른 일은 그대로 간다.
 */
export function createLanes({ background = BACKGROUND_LANES, log = () => {} } = {}) {
  const idle = [];
  const all = new Map(); // 일 번호 → { key, background, shape3d, started, run }
  const keyOf = (job) => (job.kind === "shape3d" ? "shape3d" : `${job.projectId ?? "none"}:${job.channel ?? "main"}${job.background && (job.channel ?? "main") === "main" ? ":behind" : ""}`);
  const pump = () => {
    for (const lane of all.values()) {
      if (lane.started) continue;
      const now = [...all.values()].filter((l) => l.started);
      if (now.some((l) => l.key === lane.key)) continue;
      if (lane.background && now.filter((l) => l.background).length >= background) continue;
      lane.started = true;
      void lane.run();
    }
  };
  return {
    ids: () => [...all.keys()],
    size: () => all.size,
    /** 일을 맡는다. 같은 일이 두 번 오면 한 번만 한다 */
    add(job, work) {
      if (all.has(job.id)) return;
      all.set(job.id, { key: keyOf(job), background: !!job.background, started: false, run: async () => {
        try { await work(); } catch (error) { log(`하던 일 하나가 멈췄어요: ${error?.message ?? error}`); }
        finally { all.delete(job.id); pump(); for (const f of idle.splice(0)) f(); }
      } });
      pump();
    },
    /** 모두 끝날 때까지 (또는 ms까지) 기다린다 */
    async settle(ms = Infinity) {
      const until = Date.now() + ms;
      while (all.size && Date.now() < until) {
        let timer;
        await Promise.race([new Promise((resolve) => idle.push(resolve)), ...(ms === Infinity ? [] : [new Promise((resolve) => { timer = setTimeout(resolve, until - Date.now()); })])]);
        clearTimeout(timer);
      }
    }
  };
}

const jitter = (ms) => Math.round(ms * (0.8 + Math.random() * 0.4));
/** 서버에 닿지 않을 때 다음 시도까지 기다릴 시간: 2초에서 시작해 30초까지 늘린다 */
export const retryDelay = (failures) => Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));

/**
 * @param {object} options
 * @param {() => { state: "ok"|"login", what?: string }} [options.healthImpl] 지금 답할 수 있는가(health.mjs)
 * @param {(() => Promise<{ updated?: string, available?: string } | null>) | null} [options.updater] 한가할 때 새 버전을 본다(update.mjs)
 * @param {(link: "connected"|"reconnecting", state: string) => void} [options.onLink] 서버와의 연결이 바뀔 때
 * @param {(health: object) => void} [options.onNeedLogin] AI 로그인이 필요해졌을 때(한 번)
 * @param {(() => object|null)} [options.homeImpl] 이 컴퓨터의 이름과 상태(home.mjs의 homeOf)
 * @param {((wish: { id: string, kind: string }) => Promise<void>|void) | null} [options.onWish] 사람이 달그락 화면에서 누른 부탁(함께 켜기, 로그인, 코딩 권한, 끄기)
 * @param {() => boolean} [options.busyImpl] 대화 말고 다른 일(펌웨어 만들기)을 하는 중인가. 그동안에는 새 버전으로 바꾸지 않는다
 */
export async function serve({ version, log = console.log, signal, call = dalgrak.call, prepareImpl = prepare, handleImpl = handle, shape3dStatusImpl = shape3dStatus, shape3dImpl = handleShape3d, device = newDevice(), stopMs = STOP_MS, healthImpl = checkHealth, updater = null, onLink = () => {}, onNeedLogin = () => {}, closeInterruptedImpl = closeInterrupted, homeImpl = () => null, onWish = null, busyImpl = () => false, wait = sleep }) {
  let context = await prepareImpl(version);
  let preparedAt = Date.now();
  log(`준비됐어요. 모델: ${context.model ?? "아직 없음"} · 달그락 도구 ${context.tools.length}개${engine() === "codex" ? " · Codex로 코드·파일 작업" : ""} · 코딩 권한: ${codingSetting() === "on" ? "켜짐" : codingSetting() === "off" ? "꺼짐" : "처음 쓸 때 물어요"}`);
  await closeInterruptedImpl({ log }).catch(() => {});
  let failures = 0;
  let announced = null;
  // 서버가 알려 준 기능. 첫 인사는 옛 모양으로 하고, 응답에서 본 뒤부터 새 항목을 싣는다.
  let features = [];
  // 첫 인사는 기능만 알아보고 바로 돌아온다. 여기서 25초를 붙들리면 켜자마자 물은 말이 옛 방식(한 번에 하나, 설계를 다 읽고 답하기)으로 오고, 뒤에서 할 일도 그만큼 늦게 시작한다.
  let greeted = false;
  // 다른 컴퓨터의 연결 앱이 일을 맡고 있어 이쪽은 기다리는 중인가
  let waiting = false;
  const lanes = createLanes({ log });
  // 일마다의 귀: 하위 달그락이 일하는 도중에 사람이 그 채팅에 직접 한 말을 받는다(ear.mjs)
  const ears = new Map();
  const listenFor = (says) => { for (const say of Array.isArray(says) ? says : []) ears.get(say?.jobId)?.push(say); };
  // 이 앱을 끄거나 로그인이 풀려 고리를 나갈 때, 함께 돌던 일들에게도 멈추라고 알린다.
  const stop = new AbortController();
  const quit = () => stop.abort();
  if (signal?.aborted) quit(); else signal?.addEventListener("abort", quit, { once: true });
  // 끄라고 하면 25초 붙들린 인사가 끝나기를 기다리지 않는다
  const halted = new Promise((resolve) => stop.signal.addEventListener("abort", () => resolve(null), { once: true }));
  let refreshing = null;
  const refresh = () => (refreshing ??= prepareImpl(version).then((next) => { context = next; preparedAt = Date.now(); }, () => { /* 이전 것을 쓴다 */ }).finally(() => { refreshing = null; }));

  let health = { state: "ok" }; let healthAt = 0;
  const look = () => {
    const before = health.state; const had = health.ais;
    try { health = healthImpl() ?? { state: "ok" }; } catch { health = { state: "ok" }; }
    healthAt = Date.now();
    if (health.state === "login" && before !== "login") { log("AI에 로그인돼 있지 않아요. 로그인하면 바로 이어져요."); try { onNeedLogin(health); } catch { /* 알리지 못해도 계속 */ } }
    if (health.state === "ok" && before === "login") { log("로그인됐어요."); void refresh(); }
    // 이미 쓰던 AI가 있는데 하나를 더 연결했다(또는 풀렸다): 모델 목록을 다시 읽는다
    else if (had && health.ais && ["claude", "chatgpt"].some((key) => (had[key] === "ok") !== (health.ais[key] === "ok"))) void refresh();
  };
  look();

  // 함께 도는 일들의 번호를 적어 둔다(끊기면 다시 켜졌을 때 알린다).
  const working = (job) => noteInflight([...new Set([...lanes.ids(), job.id])]);
  const doneWith = (job) => noteInflight(lanes.ids().filter((id) => id !== job.id));
  const shape3dWork = async (job, workSignal) => { working(job); try { await shape3dImpl(job, { log, signal: workSignal }); } finally { doneWith(job); } };
  const talkWork = async (job, now, options) => {
    working(job);
    let result;
    try { result = await handleImpl(job, now, log, ...(options ? [options] : [])); }
    finally { doneWith(job); }
    // 로그인이 풀려서 실패했으면 상태를 바로 다시 본다(화면의 표시가 "로그인 필요"로 바뀐다).
    if (result?.code === "claude_signed_out") look();
  };
  /** 일 하나를 맡는다. 여러 일을 함께 하기로 한 서버에서는 맡기고 바로 돌아온다: 그래야 펌웨어를 쓰는 동안에도 사람의 말을 받는다 */
  const take = async (job) => {
    const together = features.includes("lanes");
    if (!together) await lanes.settle();
    // 그림으로 외형 만들기: AI를 거치지 않고 이 컴퓨터의 GPU로 한다(shape3d.mjs). 화면에서 사람이 누른 일만 온다.
    if (job.kind === "shape3d") {
      log(`그림으로 외형 만들기 (${job.projectName ?? "프로젝트"})`);
      if (together) lanes.add(job, () => shape3dWork(job, stop.signal)); else await shape3dWork(job, signal);
      return;
    }
    // 서버의 도구나 규칙이 바뀌었을 수 있으니 가끔 다시 읽는다. 함께 할 때는 답을 기다리게 하지 않고 옆에서 읽는다.
    if (Date.now() - preparedAt > 30 * 60_000) { if (together) void refresh(); else await refresh(); }
    if (!context.models.length) await refresh(); // 방금 첫 AI를 연결했다
    log(`${job.background ? `뒤에서 할 일${job.card?.title ? ` 「${job.card.title}」` : ""}` : "새 메시지"} (${job.projectName ?? "새 프로젝트"})`);
    if (together) { const now = context; const ear = (job.background || job.direct) && takes(job, "say") ? createEar() : null; if (ear) ears.set(job.id, ear);
      lanes.add(job, () => talkWork(job, now, { signal: stop.signal, ...(ear ? { ear } : {}) }).finally(() => ears.delete(job.id))); }
    else await talkWork(job, context);
  };
  // 사람이 화면에서 누른 부탁. 기다리지 않는다(묻는 동안에도 말에 답한다). 끝나면 상태를 다시 본다.
  let lastWish = null; let loggingIn = 0;
  const wishFor = (wish) => {
    if (!onWish || !wish?.id || wish.id === lastWish) return;
    lastWish = wish.id;
    const login = /^login_/.test(wish.kind); if (login) loggingIn++;
    void (async () => { try { await onWish(wish); } catch (error) { log(`화면에서 누른 일을 하지 못했어요: ${error?.message ?? error}`); } if (login) { loggingIn--; look(); } })();
  };

  try {
    while (!signal?.aborted) {
      try {
        // 로그인이 필요한 동안에는 1분마다 다시 본다. 사람이 로그인하면 저절로 풀린다.
        // 화면에서 로그인을 눌러 둔 동안에는 더 자주 본다(로그인은 됐는데 연 프로그램이 안 끝나는 일이 있다).
        if ((health.state === "login" || loggingIn) && Date.now() - healthAt > (loggingIn ? 10_000 : 60_000)) look();
        const shape3d = features.includes("shape3d") ? await Promise.resolve(shape3dStatusImpl()).catch(() => ({ state: "unknown" })) : null;
        const greeting = (state, now) => helloOf({ context, version, features, shape3d, device, running: now, state, home: features.includes("home") ? homeImpl(health) : null });
        const hello = { ...greeting(health.state, lanes.ids()), ...(greeted ? {} : { wait: false }) };
        const told = !!hello.device;
        const asking = Promise.resolve(call("/api/helper/poll", hello, { timeoutMs: 40_000 }));
        asking.catch(() => {});
        const response = await Promise.race([asking, halted]);
        if (!response) break;
        if (response.status === 404) throw Object.assign(new Error("이 달그락 대장간 서버는 아직 화면 안 대화를 지원하지 않아요. 서버가 업데이트된 뒤 다시 켜주세요."), { code: "unsupported_server" });
        // 새 항목을 실은 인사를 서버가 거절하면(서버가 옛것으로 돌아감) 다음 인사는 옛 모양으로 한다.
        if (response.status === 400) features = [];
        if (!response.ok) throw new Error(`poll ${response.status}`);
        if (failures) log("다시 연결됐어요.");
        failures = 0; greeted = true;
        onLink("connected", health.state);
        const { job, account, features: offered, standby, wish, says } = await response.json();
        features = Array.isArray(offered) ? offered : [];
        Object.assign(session, { device, features }); // 컴파일 고리도 같은 이름표를 쓴다
        setWebAsk(features.includes("approval_web"));
        // 기기 이름표를 싣기 전의 첫 인사에 온 '대기'는 방금 꺼진 내 옛 프로세스 때문일 수 있다. 이름표를 실은 뒤의 답만 믿는다.
        if (told && !!standby !== waiting) {
          waiting = !!standby;
          log(waiting ? `같은 계정의 다른 연결 앱${standby.lead ? `(${standby.lead})` : ""}이 켜져 있어 그쪽이 일을 맡고 있어요. 달그락 화면에서 이 컴퓨터를 고르거나, 그쪽이 꺼지면 이 컴퓨터가 이어받아요.` : "이제 이 컴퓨터가 일을 맡아요.");
        }
        // 어느 달그락 계정에 붙어 있는지 한 번 알려 준다. 브라우저의 계정과 다르면 화면에는 꺼진 것으로 보인다.
        if (account && account !== announced) { announced = account; log(`달그락 계정: ${account} · 브라우저에서 다른 계정으로 로그인했다면 화면에 연결이 보이지 않아요. 그때는 'dalgrak-helper logout' 뒤에 다시 켜 주세요.`); }
        wishFor(wish);
        listenFor(says);
        if (job) { await take(job); continue; }
        // 한가할 때만 새 버전을 본다: 맡은 일이 하나도 없고, 펌웨어를 만드는 중도 아닐 때. 바꿨으면 화면에 "업데이트 중"을 알리고 다시 켠다.
        const news = updater && !lanes.size() && !busyImpl() ? await updater().catch(() => null) : null;
        if (news?.available) log(`새 버전(${news.available})이 있어요. 달그락 화면의 '다시 설치'로 받을 수 있어요.`);
        if (news?.updated) {
          log(`새 버전(${news.updated})으로 바꿨어요. 다시 켜요.`);
          // 마지막 인사: 화면에 "업데이트 중"으로 보이게 한다. 그사이 일이 왔으면 그 일은 하고 나서 다시 켠다.
          const bye = await call("/api/helper/poll", { ...greeting("updating", []), wait: false }, { timeoutMs: 15_000 }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
          if (bye?.job) { await take(bye.job); await lanes.settle(); }
          while (busyImpl() && !signal?.aborted) await wait(1000);
          throw Object.assign(new Error("restart"), { code: "restart" });
        }
      } catch (error) {
        if (signal?.aborted) break;
        if (error?.code === "restart") throw error;
        if (error?.code === "unsupported_server") { log(error.message); throw error; }
        if (error?.code === "signed_out") {
          // 도구 연결은 되는데 여기서만 거절되면, 로그인이 아니라 서버가 아직 이 기능을 모르는 것이다.
          const toolsStillWork = await dalgrak.mcp.listTools().then(() => true, () => false);
          const message = toolsStillWork ? "이 달그락 대장간 서버는 아직 화면 안 대화를 지원하지 않아요. 서버가 업데이트된 뒤 다시 켜주세요." : error.message;
          log(message); throw Object.assign(new Error(message), { code: toolsStillWork ? "unsupported_server" : "signed_out" });
        }
        failures++;
        if (failures === 1) log("달그락 대장간에 닿지 않아요. 다시 연결하고 있어요.");
        onLink("reconnecting", health.state);
        await wait(jitter(retryDelay(failures)));
      }
    }
  } finally {
    quit();
    signal?.removeEventListener("abort", quit);
    // 사람이 껐으면 화면이 몇 분 동안 "다시 연결 중"으로 헷갈리지 않게, 꺼진다고 한마디 남긴다
    const goodbye = signal?.aborted && features.includes("home") && homeImpl(health);
    if (goodbye) await Promise.race([Promise.resolve(call("/api/helper/poll", { ...helloOf({ context, version, features, device, state: health.state, home: { ...goodbye, bye: true } }), wait: false }, { timeoutMs: 3000 })).catch(() => {}), sleep(3000)]);
    if (lanes.size()) await lanes.settle(stopMs);
  }
}
