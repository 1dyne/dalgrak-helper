import { CODING_OFF_NOTE, interactive, makeCodingConsent } from "./approvals.mjs";
import { createBench } from "./bench.mjs";
import { installedFeatures } from "./claude-code.mjs";
import { codexCodingArgs } from "./codex.mjs";
import { compileDeps } from "./compile-runner.mjs";
import * as dalgrak from "./dalgrak.mjs";
import { claudeCodingSettings, sandboxAvailable } from "./guard.mjs";
import { createMailbox, removeMailbox, serveMailbox } from "./mailbox.mjs";
import { activityData, activityText, changedFiles, newActivity, projectDir, removedFiles, snapshot, syncDesign, workRoot, workspaceRules } from "./workspace.mjs";

// 코드 작업 한 턴을 여닫는다. Claude Code와 Codex가 같은 것을 쓴다.
//   열 때: 코딩 권한 확인(처음이면 연결 앱 창에서 한 번 묻는다) → 프로젝트 작업 폴더 → 달그락의 설계를 내려놓기
//          → 작업대(bench)와 우체통 준비
//   닫을 때: 바뀐 파일과 실행한 것을 모아 답의 끝에 붙이고, 달그락에 진행 기록이 없으면 대신 남긴다

/** 서버에서 write_dev_spec이 만든 파일과 보드 목록을 받는다. 서버가 아직 이 길을 모르면(404) null */
async function fetchWorkspaceFiles(projectId) {
  const response = await dalgrak.call("/api/helper/workspace", { projectId }, { timeoutMs: 20_000 });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  return body && Array.isArray(body.files) ? { files: body.files, boards: Array.isArray(body.boards) ? body.boards : null } : null;
}

const clip = (text, n) => { const s = String(text ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/**
 * @returns {Promise<{ off: string } | object>} 코딩 권한이 없으면 { off: AI에게 전할 말 }
 */
export async function openCoding({ job, engine, onStatus = () => {}, log = () => {}, deps = {} }) {
  const root = deps.root ?? workRoot();
  const consent = deps.consent ?? makeCodingConsent({ root });
  const allowed = await consent(async (text) => onStatus(text));
  if (!allowed.on) return { off: CODING_OFF_NOTE[allowed.why] ?? CODING_OFF_NOTE.off };
  const callData = deps.callData ?? dalgrak.mcp.callToolData;
  const callTool = deps.callTool ?? dalgrak.mcp.callTool;
  const dir = projectDir(job, root);
  onStatus("달그락의 설계를 작업 폴더에 내려놓는 중");
  const sync = await syncDesign({ job, dir, callData, fetchFiles: deps.fetchFiles ?? fetchWorkspaceFiles });
  if (sync.changes.length) { onStatus("설계가 바뀌어 코드를 다시 확인해요"); log(`설계가 바뀌었어요: ${sync.changes.map((c) => c.title).join(", ")}`); }
  const activity = newActivity();
  const mailbox = createMailbox(deps.mailboxRoot);
  const bench = (deps.createBench ?? createBench)({ dir, job, boards: sync.boards, design: sync.design, activity, onStatus, callTool, cdeps: deps.cdeps ?? compileDeps({ log }), ...(deps.bench ?? {}) });
  const server = serveMailbox(mailbox, (op, args) => bench.handle(op, args));
  const canAsk = (deps.canAsk ?? interactive)();
  const sandbox = (deps.sandboxAvailable ?? sandboxAvailable)();
  const session = {
    dir, sync, boards: sync.boards, activity, mailbox, uploaded: [],
    note: sync.note,
    rules: workspaceRules({ dir, boards: sync.boards, sync, engine }),
    before: snapshot(dir),
    claude: { settings: claudeCodingSettings({ sandbox }), canAsk, sandbox, features: engine === "claude" ? (deps.features ?? installedFeatures()) : {} },
    codexArgs: engine === "codex" ? codexCodingArgs({ server: deps.server ?? dalgrak.server(), mailbox, ...(deps.benchBin ? { bin: deps.benchBin } : {}) }) : [],
    codexEnv: {},
    benchBin: deps.benchBin,
    /** 턴이 끝까지 됐을 때: 한 일을 모아 답에 붙인다 */
    async finish(text) {
      const after = snapshot(dir);
      const data = activityData({ activity, changed: changedFiles(session.before, after), removed: removedFiles(session.before, after), dir });
      // 코딩 중 한 일은 달그락에 남긴다. AI가 log_dev_progress를 부르지 않았으면 연결 앱이 사실만 적어 남긴다.
      if (job.projectId && (data.files.length || data.ops.length) && !activity.dalgrakTools.includes("log_dev_progress")) {
        const done = [...data.ops.map((o) => `${o.ok ? "됨" : "안 됨"}: ${o.summary}`), ...(data.files.length ? [`바뀐 파일 ${data.files.length}개: ${data.files.slice(0, 8).join(", ")}`] : [])].map((d) => clip(d, 200)).slice(0, 10);
        await callTool("log_dev_progress", { projectId: job.projectId, summary: clip(`연결 앱이 남긴 기록(내 컴퓨터의 작업 폴더에서 한 코드 작업): ${text}`, 600), done, next: [], blockers: data.denied.map((d) => clip(`하지 않음: ${d.what} (${d.why})`, 200)).slice(0, 10) }).catch(() => null);
      }
      sync.commit();
      const report = activityText(data, { uploaded: session.uploaded });
      return { text: [text, sync.problem, report].filter(Boolean).join("\n\n"), data };
    },
    close() { server.stop(); removeMailbox(mailbox); }
  };
  if (engine === "codex") session.codexEnv = { DALGRAK_TOKEN: await (deps.getDalgrakToken ?? dalgrak.accessToken)() };
  return session;
}
