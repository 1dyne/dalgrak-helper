import { randomUUID } from "node:crypto";
import { session } from "./session.mjs";
import { buildInstructions, friendly, listModels, runTurn, TurnError } from "./agent.mjs";
import * as dalgrak from "./dalgrak.mjs";
import * as openai from "./openai-auth.mjs";
import { read, write } from "./store.mjs";
import { runCodexTurn } from "./codex.mjs";
import { CLAUDE_MODELS, claudeAvailable, isClaudeModel, runClaudeTurn } from "./claude-code.mjs";
import { codingSetting, setCoding } from "./approvals.mjs";
import { openCoding } from "./coding.mjs";
import { setWebAsk } from "./web-ask.mjs";
import { withHeartbeat } from "./compile.mjs";
import { handleShape3d, shape3dStatus } from "./shape3d.mjs";

// 달그락 서버에 "할 일 있나요?"를 계속 묻고, 일이 오면 이 컴퓨터에서 답을 만들어
// 조금씩 올려보낸다. 나가는 연결만 쓰므로 공유기 설정이나 포트 개방이 필요 없다.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 이 계정이 쓸 수 있는 모델 목록과, 따로 고르지 않았을 때 쓸 기본 모델 */
export async function loadModels({ hasClaude = claudeAvailable(), hasChatgpt = openai.planEnabled() } = {}) {
  const preferred = process.env.DALGRAK_MODEL || read("settings.json")?.model;
  // ChatGPT 요금제와 Claude Code 가운데 이 컴퓨터에서 쓸 수 있는 것을 모두 보여준다.
  // Claude Code가 있으면 그쪽을 먼저 보여주고 기본으로 쓴다(로그인 증표를 이 앱이 맡지 않는 쪽이 먼저다).
  const models = [...(hasClaude ? CLAUDE_MODELS : []), ...(hasChatgpt ? await listModels(await openai.accessToken()) : [])];
  if (!models.length) throw new TurnError("no_models", "쓸 수 있는 AI가 없어요. ChatGPT에 로그인하거나 Claude Code를 설치해주세요.");
  return { models, model: (models.find((m) => m.slug === preferred) ?? models[0]).slug };
}
export const pickModel = async () => (await loadModels()).model;

/** 답을 만드는 방식. responses = 대화와 설계(기본), codex = 내 컴퓨터에서 코드·파일 작업 */
export const ENGINES = ["responses", "codex"];
export const engine = () => (ENGINES.includes(process.env.DALGRAK_ENGINE) ? process.env.DALGRAK_ENGINE : ENGINES.includes(read("settings.json")?.engine) ? read("settings.json").engine : "responses");
export const setEngine = (name) => write("settings.json", { ...(read("settings.json") ?? {}), engine: name });
export { codingSetting, setCoding };

/**
 * 한 턴을 고른 엔진으로 한다. Codex가 없거나 아무 말도 하기 전에 실패하면, 그 턴만 일반 엔진으로 한다.
 * (이미 글이 흘러나온 뒤의 실패는 그대로 알린다 — 같은 말을 두 번 하게 하지 않는다.)
 *
 * 프로젝트가 열려 있고 Claude Code나 Codex가 답할 때는 코드 작업을 연다(coding.mjs): 사용자가 연결 앱에서
 * 코딩 권한을 허락했으면 프로젝트 작업 폴더에서 일하고, 아니면 지금까지처럼 대화와 설계만 한다.
 */
export async function answer({ job, context, version, onDelta, onStatus, onActivity = () => {}, onApproval = () => {}, log = () => {}, which = engine(), codexTurn = runCodexTurn, responsesTurn = runTurn, claudeTurn = runClaudeTurn, open = openCoding }) {
  const model = context.models.some((m) => m.slug === job.model) ? job.model : context.model;
  const instructions = buildInstructions({ serverInstructions: context.serverInstructions, guide: context.guide, job });
  const claude = isClaudeModel(model);
  // PDF는 Claude Code 방식만 읽는다. 다른 방식에서는 말없이 버리지 않고, 못 읽었다고 AI에게 알려 사용자에게 전하게 한다.
  if (!claude && (job.docs ?? []).length) job = { ...job, text: `${job.text}\n\n(사용자가 PDF를 함께 보냈지만 이 방식에서는 PDF를 읽을 수 없어요. 필요한 부분을 글로 붙여 달라고 해주세요.)` };
  let coding = null; let offNote = "";
  if (job.projectId && (claude || which === "codex")) {
    try { const opened = await open({ job, engine: claude ? "claude" : "codex", onStatus, onApproval, tools: context.tools, log }); if (opened.off) offNote = opened.off; else coding = opened; }
    catch (error) { log(`코드 작업을 열지 못해 대화만 해요: ${error?.message ?? error}`); offNote = "이번에는 이 컴퓨터의 작업 폴더를 열지 못해 파일을 만들거나 명령을 실행하지 않아요. 코드가 필요하면 그 사실을 사용자에게 알려 주세요."; }
  }
  const finish = async (text) => { if (!coding) return text; const done = await coding.finish(text); onActivity(done.data); return done.text; };
  try {
    // 화면에서 Claude를 골랐으면 이 컴퓨터의 Claude Code에게 맡긴다(사용자의 Claude 구독).
    if (claude) return await finish(await claudeTurn({ job, model, instructions: offNote ? `${instructions}\n\n# 코드 작업\n${offNote}` : instructions, server: dalgrak.server(), getDalgrakToken: dalgrak.accessToken, toolTitles: new Map(context.tools.map((t) => [t.name, t.title ?? t.name])), onDelta, onStatus, coding }));
    const shared = { job, model, instructions, getToken: openai.accessToken, callTool: dalgrak.mcp.callTool, onDelta, onStatus };
    // Codex는 코딩 권한이 있을 때만 쓴다(프로젝트 없이 하는 말은 예전처럼 Codex의 기본 폴더에서 한다).
    if (which === "codex" && offNote) onStatus("코딩 권한이 꺼져 있어 일반 방식으로 답해요");
    else if (which === "codex") {
      try { return await finish(await codexTurn({ ...shared, version, coding })); }
      catch (error) {
        if (error?.streamed) throw error;
        log(`Codex로 하지 못해 일반 방식으로 답해요: ${error?.code ?? "codex_error"}`);
        onStatus(error?.code === "codex_missing" ? "Codex가 없어 일반 방식으로 답해요" : "Codex가 답하지 못해 일반 방식으로 답해요");
      }
    }
    return await responsesTurn({ ...shared, instructions: offNote && which === "codex" ? `${instructions}\n\n# 코드 작업\n${offNote}` : instructions, tools: context.tools });
  } finally { coding?.close(); }
}

export const setModel = (slug) => write("settings.json", { ...(read("settings.json") ?? {}), model: slug });

async function report(jobId, events) {
  if (!events.length) return;
  // 답의 끝(done)이 전달되지 않으면 화면이 계속 기다린다. 몇 번 더 보낸다.
  for (let attempt = 0; attempt < 4; attempt++) {
    try { const response = await dalgrak.call(`/api/helper/jobs/${jobId}`, { events }); if (response.ok || response.status === 404 || response.status === 400) return; } catch { /* 다시 */ }
    await sleep(500 * 2 ** attempt);
  }
}

/** 서버가 받는다고 알려 준 기능인가 (일의 features). 옛 서버는 모르는 사건을 400으로 거절한다 */
const takes = (job, feature) => Array.isArray(job?.features) && job.features.includes(feature);

// 웹은 마지막 소식 뒤 15분 조용하면 멈춘 것으로 본다(절대 상한 75분). 긴 명령 하나나 긴 빌드처럼
// 아무 글도 나오지 않는 동안에도 몇 분마다 진행 글을 보낸다.
export const QUIET_MS = 4 * 60_000;
export const QUIET_CHECK_MS = 30_000;

export async function handle(job, context, log, { answerImpl = answer, send = report, quietMs = QUIET_MS, checkMs = QUIET_CHECK_MS, flushMs = 350 } = {}) {
  let pending = [];
  let flushing = Promise.resolve();
  let lastNews = Date.now();
  let waiting = 0;
  const flush = () => { const batch = pending; pending = []; flushing = flushing.then(() => send(job.id, batch)); return flushing; };
  const timer = setInterval(() => { if (pending.length) void flush(); }, flushMs);
  const push = (event) => {
    lastNews = Date.now();
    const last = pending.at(-1);
    if (event.type === "delta" && last?.type === "delta" && last.text.length < 4000) last.text += event.text;
    else pending.push(event);
    if (pending.length >= 40) void flush();
  };
  // 조용한 동안의 소식. 사람의 대답을 기다리는 동안에는 보내지 않는다(화면의 "확인을 기다리고 있어요"를 지우지 않게).
  const beat = { heartbeatMs: checkMs, say: (text) => { if (!waiting && Date.now() - lastNews >= quietMs) push({ type: "status", text }); } };
  try {
    const text = await withHeartbeat(beat, (m) => `아직 하고 있어요 (${m}분째). 오래 걸리는 일이에요.`, answerImpl({
      job, context, version: context.version, log,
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
  } catch (error) {
    const code = error?.code ?? "helper_error";
    log(`답변 실패: ${code}`);
    push({ type: "error", code: String(code).slice(0, 80), message: friendly(code, error instanceof TurnError ? error.message : undefined).slice(0, 500) });
  } finally {
    clearInterval(timer);
    await flush();
  }
}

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

export function helloOf({ context, version, features = [], account = openai.account()?.email, coding = codingSetting(), shape3d = null, device = null }) {
  return {
    model: context.model, version,
    account: account ?? (context.models.some((m) => isClaudeModel(m.slug)) ? "Claude Code" : null),
    models: context.models.slice(0, 40).map((m) => ({ slug: String(m.slug).slice(0, 80), name: String(m.name).slice(0, 80) })),
    ...(Array.isArray(features) && features.includes("coding") ? { coding: codingState(coding) } : {}),
    ...(device && Array.isArray(features) && features.includes("device") ? { device } : {}),
    // 그림으로 외형 만들기를 이 컴퓨터에서 할 수 있는지. GPU는 이름과 메모리 크기만 싣는다. 이것도 서버가 받는다고 한 뒤부터만.
    ...(Array.isArray(features) && features.includes("shape3d") && shape3d?.state ? { shape3d: { state: shape3d.state, ...(shape3d.gpu ? { gpu: { name: String(shape3d.gpu.name).slice(0, 80), vramMb: shape3d.gpu.vramMb ?? null } } : {}), ...(shape3d.reason ? { reason: String(shape3d.reason).slice(0, 300) } : {}) } } : {})
  };
}

export async function prepare(version) {
  const init = await dalgrak.mcp.initialize(version);
  const tools = await dalgrak.mcp.listTools();
  // 긴 사용 규칙은 한 번 읽어 매 턴의 지침에 넣는다. 모델이 "읽으러 가는 것"에 기대지 않는다.
  const guide = tools.some((tool) => tool.name === "dalgeurak_guide") ? (await dalgrak.mcp.callTool("dalgeurak_guide", {})).text : "";
  return { serverInstructions: init.instructions ?? "", tools: tools.filter((tool) => tool.name !== "dalgeurak_guide"), guide, version, ...(await loadModels()) };
}

export async function serve({ version, log = console.log, signal, call = dalgrak.call, prepareImpl = prepare, handleImpl = handle, shape3dStatusImpl = shape3dStatus, shape3dImpl = handleShape3d, device = newDevice() }) {
  let context = await prepareImpl(version);
  let preparedAt = Date.now();
  log(`준비됐어요. 모델: ${context.model} · 달그락 도구 ${context.tools.length}개${engine() === "codex" ? " · Codex로 코드·파일 작업" : ""} · 코딩 권한: ${codingSetting() === "on" ? "켜짐" : codingSetting() === "off" ? "꺼짐" : "처음 쓸 때 물어요"}`);
  log("이 창을 켜 둔 동안 달그락 대장간(어느 기기에서든)에서 대화할 수 있어요.");
  let failures = 0;
  let announced = null;
  // 서버가 알려 준 기능. 첫 인사는 옛 모양으로 하고, 응답에서 본 뒤부터 새 항목을 싣는다.
  let features = [];
  // 다른 컴퓨터의 연결 앱이 일을 맡고 있어 이쪽은 기다리는 중인가
  let waiting = false;
  while (!signal?.aborted) {
    try {
      const shape3d = features.includes("shape3d") ? await Promise.resolve(shape3dStatusImpl()).catch(() => ({ state: "unknown" })) : null;
      const hello = helloOf({ context, version, features, shape3d, device });
      const response = await call("/api/helper/poll", hello, { timeoutMs: 40_000 });
      if (response.status === 404) throw Object.assign(new Error("이 달그락 대장간 서버는 아직 화면 안 대화를 지원하지 않아요. 서버가 업데이트된 뒤 다시 켜주세요."), { code: "unsupported_server" });
      // 새 항목을 실은 인사를 서버가 거절하면(서버가 옛것으로 돌아감) 다음 인사는 옛 모양으로 한다.
      if (response.status === 400) features = [];
      if (!response.ok) throw new Error(`poll ${response.status}`);
      failures = 0;
      const { job, account, features: offered, standby } = await response.json();
      features = Array.isArray(offered) ? offered : [];
      Object.assign(session, { device, features }); // 컴파일 고리도 같은 이름표를 쓴다
      setWebAsk(features.includes("approval_web"));
      if (!!standby !== waiting) {
        waiting = !!standby;
        log(waiting ? `같은 계정의 다른 연결 앱${standby.lead ? `(${standby.lead})` : ""}이 더 나중에 켜져서 그쪽이 일을 맡고 있어요. 그쪽이 꺼지면 이 컴퓨터가 이어받아요. 이 컴퓨터로 받으려면 이 창을 닫고 다시 켜 주세요.` : "이제 이 컴퓨터가 일을 맡아요.");
      }
      // 어느 달그락 계정에 붙어 있는지 한 번 알려 준다. 브라우저의 계정과 다르면 화면에는 꺼진 것으로 보인다.
      if (account && account !== announced) { announced = account; log(`달그락 계정: ${account} · 브라우저에서 다른 계정으로 로그인했다면 화면에 연결이 보이지 않아요. 그때는 이 창을 닫고 'npx github:1dyne/dalgrak-helper logout' 뒤에 다시 켜 주세요.`); }
      if (!job) continue;
      // 그림으로 외형 만들기: AI를 거치지 않고 이 컴퓨터의 GPU로 한다(shape3d.mjs). 화면에서 사람이 누른 일만 온다.
      if (job.kind === "shape3d") { log(`그림으로 외형 만들기 (${job.projectName ?? "프로젝트"})`); await shape3dImpl(job, { log, signal }); continue; }
      // 서버의 도구나 규칙이 바뀌었을 수 있으니 가끔 다시 읽는다.
      if (Date.now() - preparedAt > 30 * 60_000) { try { context = await prepareImpl(version); preparedAt = Date.now(); } catch { /* 이전 것을 쓴다 */ } }
      log(`새 메시지 (${job.projectName ?? "새 프로젝트"})`);
      await handleImpl(job, context, log);
    } catch (error) {
      if (signal?.aborted) break;
      if (error?.code === "unsupported_server") { log(error.message); throw error; }
      if (error?.code === "signed_out") {
        // 도구 연결은 되는데 여기서만 거절되면, 로그인이 아니라 서버가 아직 이 기능을 모르는 것이다.
        const toolsStillWork = await dalgrak.mcp.listTools().then(() => true, () => false);
        const message = toolsStillWork ? "이 달그락 대장간 서버는 아직 화면 안 대화를 지원하지 않아요. 서버가 업데이트된 뒤 다시 켜주세요." : error.message;
        log(message); throw Object.assign(new Error(message), { code: toolsStillWork ? "unsupported_server" : "signed_out" });
      }
      failures++;
      await sleep(Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)));
    }
  }
}
