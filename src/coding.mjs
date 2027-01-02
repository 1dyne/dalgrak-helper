import { CODING_OFF_NOTE, canAskPerson, makeCodingConsent } from "./approvals.mjs";
import { createBench } from "./bench.mjs";
import { installedFeatures } from "./claude-code.mjs";
import { codexCodingArgs } from "./codex.mjs";
import { compileDeps } from "./compile-runner.mjs";
import * as dalgrak from "./dalgrak.mjs";
import { claudeCodingSettings, relInside, sandboxAvailable } from "./guard.mjs";
import { createMailbox, removeMailbox, serveMailbox } from "./mailbox.mjs";
import { activityData, activityText, changedFiles, newActivity, projectDir, removedFiles, snapshot, syncDesign, workRoot, workspaceRules } from "./workspace.mjs";

// 코드 작업 한 턴을 여닫는다. Claude Code와 Codex가 같은 것을 쓴다.
//   열 때: 코딩 권한 확인(처음이면 연결 앱 창에서 한 번 묻는다) → 프로젝트 작업 폴더 → 달그락의 설계를 내려놓기
//          → 작업대(bench)와 우체통 준비
//   닫을 때: 바뀐 파일과 실행한 것을 모아 알리고(서버가 받으면 activity 사건으로, 아니면 답의 끝에 글로),
//          달그락에 진행 기록이 없으면 대신 남긴다

/**
 * 서버에서 작업 폴더에 놓을 파일과 보드 목록을 받는다 (POST /api/helper/workspace, 요청은 { projectId } 하나뿐).
 * 응답: { files: [{ filename, content }], boards: [{ name, id, ref, kind, fqbn, core, coreUrl, coreVersion, baud }], skipped: [{ filename, why }] }
 * 서버가 아직 이 길을 모르거나(404) 받지 못하면 null: 그때는 DALGRAK.md만 내려놓고 보드는 이 앱의 표로 찾는다.
 */
export async function fetchWorkspaceFiles(projectId, { call = dalgrak.call } = {}) {
  const response = await call("/api/helper/workspace", { projectId }, { timeoutMs: 20_000 });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  return body && Array.isArray(body.files) ? { files: body.files, boards: Array.isArray(body.boards) ? body.boards : null, skipped: Array.isArray(body.skipped) ? body.skipped : [] } : null;
}

/** 달그락의 record_firmware_flash가 method: "helper"를 받는가. 도구 목록의 입력 모양에 있을 때만 싣는다(옛 서버는 모르는 항목을 거절한다) */
export function flashTakesMethod(tools) {
  const method = (tools ?? []).find((t) => t?.name === "record_firmware_flash")?.inputSchema?.properties?.method;
  return Boolean(method) && (!Array.isArray(method.enum) || method.enum.includes("helper"));
}

const clip = (text, n) => { const s = String(text ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// 지금 열려 있는 코드 작업들(작업 폴더 → 세션들). 담당 달그락들은 같은 폴더에서 함께 일한다.
const openNow = new Map();
const ROOM_WORK = { hw: "HW 달그락", hwlead: "HW 달그락", sw: "SW 달그락", me: "ME 달그락", id: "ID 달그락" };
const mateRule = (mates) => `- 이 작업 폴더에서는 다른 달그락도 함께 일할 수 있어요${mates.length ? `. 지금 일하는 달그락: ${mates.map((m) => `${ROOM_WORK[m.job.channel] ?? "대장 달그락"}${m.job.card?.title ? ` 「${m.job.card.title}」` : ""}`).join(", ")}` : ""}. 맡은 일의 파일만 고치고, 내가 하지 않은 변경은 그 달그락의 일이니 되돌리거나 지우지 않아요. 다른 달그락의 파일이 바뀌어야 하면 고치지 말고 post_notice로 알려요.`;
/** AI가 편집 도구로 고친 파일들(작업 폴더에서 본 경로). 작업 폴더가 링크면 AI는 진짜 경로로 알려 오므로 링크를 풀어 견준다 */
const editedBy = (session) => new Set([...session.activity.edits].map((path) => relInside(session.dir, path)).filter(Boolean));

/**
 * @returns {Promise<{ off: string } | object>} 코딩 권한이 없으면 { off: AI에게 전할 말 }
 */
export async function openCoding({ job, engine, onStatus = () => {}, onApproval = () => {}, tools = [], log = () => {}, deps = {} }) {
  const root = deps.root ?? workRoot();
  const consent = deps.consent ?? makeCodingConsent({ root });
  const allowed = await consent(async (text) => onStatus(text), onApproval);
  if (!allowed.on) return { off: CODING_OFF_NOTE[allowed.why] ?? CODING_OFF_NOTE.off };
  const callData = deps.callData ?? ((name, args) => dalgrak.mcp.callToolData(name, args, job));
  const callTool = deps.callTool ?? ((name, args) => dalgrak.mcp.callTool(name, args, job));
  const dir = projectDir(job, root);
  onStatus("달그락의 설계를 작업 폴더에 내려놓는 중");
  const sync = await syncDesign({ job, dir, callData, fetchFiles: deps.fetchFiles ?? fetchWorkspaceFiles });
  if (sync.changes.length) { onStatus("설계가 바뀌어 코드를 다시 확인해요"); log(`설계가 바뀌었어요: ${sync.changes.map((c) => c.title).join(", ")}`); }
  const activity = newActivity();
  const mailbox = createMailbox(deps.mailboxRoot);
  const bench = (deps.createBench ?? createBench)({ dir, job, boards: sync.boards, design: sync.design, activity, onStatus, onApproval, flashMethod: flashTakesMethod(tools), callTool, cdeps: deps.cdeps ?? compileDeps({ log }), ...(deps.bench ?? {}) });
  const server = serveMailbox(mailbox, (op, args) => bench.handle(op, args));
  const canAsk = (deps.canAsk ?? canAskPerson)();
  const sandbox = (deps.sandboxAvailable ?? sandboxAvailable)();
  const beside = openNow.get(dir) ?? new Set(); openNow.set(dir, beside);
  const session = {
    job, mates: new Set(beside),
    dir, sync, boards: sync.boards, activity, mailbox, uploaded: [],
    note: sync.note,
    rules: `${workspaceRules({ dir, boards: sync.boards, sync, engine })}\n${mateRule([...beside])}`,
    before: snapshot(dir),
    claude: { settings: claudeCodingSettings({ sandbox }), canAsk, sandbox, features: engine === "claude" ? (deps.features ?? installedFeatures()) : {} },
    codexArgs: engine === "codex" ? codexCodingArgs({ server: deps.server ?? dalgrak.server(), mailbox, canAsk, headers: dalgrak.jobHeaders(job), ...(deps.benchBin ? { bin: deps.benchBin } : {}) }) : [],
    codexEnv: {},
    benchBin: deps.benchBin,
    /** Codex가 샌드박스 밖에서 실행하려고 물어 온 명령: 막을 것은 막고, 나머지는 사람에게 묻는다 */
    permitCommand: async (command, info) => (typeof bench.permitCommand === "function" ? bench.permitCommand(command, info) : { allow: false }),
    /** 턴이 끝까지 됐을 때: 한 일을 모아 답에 붙인다 */
    async finish(text) {
      const after = snapshot(dir);
      // 함께 일한 달그락이 고친 파일은 내가 한 일로 적지 않는다
      const mine = editedBy(session), theirs = new Set([...session.mates].flatMap((mate) => [...editedBy(mate)]));
      const data = activityData({ activity, changed: changedFiles(session.before, after).filter((path) => mine.has(path) || !theirs.has(path)), removed: removedFiles(session.before, after), dir });
      // 코딩 중 한 일은 달그락에 남긴다. AI가 log_dev_progress를 부르지 않았으면 연결 앱이 사실만 적어 남긴다.
      if (job.projectId && (data.files.length || data.ops.length) && !activity.dalgrakTools.includes("log_dev_progress")) {
        const done = [...data.ops.map((o) => `${o.ok ? "됨" : "안 됨"}: ${o.summary}`), ...(data.files.length ? [`바뀐 파일 ${data.files.length}개: ${data.files.slice(0, 8).join(", ")}`] : [])].map((d) => clip(d, 200)).slice(0, 10);
        await callTool("log_dev_progress", { projectId: job.projectId, summary: clip(`연결 앱이 남긴 기록(내 컴퓨터의 작업 폴더에서 한 코드 작업): ${text}`, 600), done, next: [], blockers: data.denied.map((d) => clip(`하지 않음: ${d.what} (${d.why})`, 200)).slice(0, 10) }).catch(() => null);
      }
      sync.commit();
      // 서버가 한 일 목록을 사건(activity)으로 받으면 답의 끝에 같은 목록을 글로 붙이지 않는다(답의 글자 한도를 답에 온전히 쓴다).
      // 받지 않는 옛 서버에는 지금까지처럼 글로 붙인다.
      const asEvent = Array.isArray(job.features) && job.features.includes("activity");
      const report = asEvent ? (session.uploaded.length ? `달그락 대장간에도 올린 파일: ${session.uploaded.slice(0, 10).join(", ")}` : "") : activityText(data, { uploaded: session.uploaded });
      return { text: [text, sync.problem, report].filter(Boolean).join("\n\n"), data };
    },
    close() { beside.delete(session); if (!beside.size && openNow.get(dir) === beside) openNow.delete(dir); server.stop(); removeMailbox(mailbox); }
  };
  for (const mate of beside) mate.mates.add(session);
  beside.add(session);
  if (engine === "codex") session.codexEnv = { DALGRAK_TOKEN: await (deps.getDalgrakToken ?? dalgrak.accessToken)() };
  return session;
}
