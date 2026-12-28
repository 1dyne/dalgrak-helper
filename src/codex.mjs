import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TurnError } from "./agent.mjs";
import { binPath, shellLaunch } from "./launchers.mjs";
import { read, write } from "./store.mjs";
import { changedFiles, projectDir, snapshot } from "./workspace.mjs";

export { changedFiles, projectDir, snapshot };

// Codex 엔진: 내 컴퓨터에서 코드를 실제로 돌려 파일을 만드는 일(곡면 하우징, 구멍, STL,
// 펌웨어)에 쓴다. `codex app-server`를 자식 프로세스로 띄우고, OpenAI 문서
// "Using Codex app-server"(siwc/token-sharing-open-source/codex-app-server)가 적은 대로
// 줄 단위 JSON으로 말한다.
//
// 문서가 적어 준 것(그대로 따른다):
//   - 실행 플래그(-c model_provider… 일곱 줄)와 ACCESS_TOKEN 환경 변수
//   - initialize(clientInfo name/title/version) → initialized → thread/start(모델) →
//     turn/start(threadId, 사용자 말) → item/agentMessage/delta 표시 →
//     turn/completed의 turn.status가 "completed"일 때만 성공
//   - 토큰을 새로 받으면 app-server를 다시 띄우고 thread/resume(저장한 thread id)
//
// 문서에 없어 Codex 저장소의 app-server 프로토콜 정의에서 확인한 것
// (github.com/openai/codex codex-rs/app-server-protocol/schema/json, main f4ec088, 2026-12-07 확인):
//   - initialize 파라미터: clientInfo { name, title, version } (InitializeParams.json)
//   - thread/start { model }, turn/start { threadId, input: [{ type: "text", text }] } (v2/ThreadStartParams.json, v2/TurnStartParams.json)
//   - item/agentMessage/delta 알림의 글 조각은 params.delta (v2/AgentMessageDeltaNotification.json)
//   - item/completed 알림의 item: commandExecution { command: 글자 }, mcpToolCall { server, tool } (v2/ItemCompletedNotification.json)
//   - turn/completed 의 turn.status: completed | interrupted | failed | inProgress
//   - Codex가 허락을 물어 올 때(서버 → 클라이언트 요청, ServerRequest.json):
//       item/commandExecution/requestApproval  params { threadId, turnId, itemId, command?, cwd?, reason?, kind?, networkApprovalContext?, … }
//         → 답 { decision: "accept" | "acceptForSession" | "decline" | "cancel" | … } (CommandExecutionRequestApprovalResponse.json)
//       item/fileChange/requestApproval        params { threadId, turnId, itemId, reason?, grantRoot? }
//         → 답 { decision: "accept" | "acceptForSession" | "decline" | "cancel" } (FileChangeRequestApprovalResponse.json)
//     "decline"은 그 일만 하지 않고 턴을 이어 간다. "cancel"은 턴도 멈춘다.
// 확인하지 못한 것(지어내 답하지 않는다):
//   - 작업 폴더·개발자 지침을 app-server에 넘기는 가장 좋은 방법. 그래서 작업 폴더는 자식 프로세스의 cwd로 주고,
//     달그락 규칙과 프로젝트 ID는 새 스레드의 첫 말 앞에 붙인다.
//   - item/permissions/requestApproval(권한 넓히기)·mcpServer/elicitation/request·item/tool/requestUserInput 에
//     "주지 않음"을 뜻하는 답의 모양. 이 요청들은 지금처럼 JSON-RPC 오류로 거절한다.
//
// 코드 작업(사용자가 코딩 권한을 연 뒤)에서는 Codex의 설정 키로 울타리와 도구를 넘긴다. 키 이름은
// Codex 저장소의 설정 스키마(github.com/openai/codex codex-rs/core/config.schema.json, 2026-12-07 확인)에서 읽었다:
//   sandbox_mode = "workspace-write"                 작업 폴더 밖 쓰기를 운영체제가 막는다
//   sandbox_workspace_write.network_access = false   샌드박스 안에서 인터넷을 막는다
//   approval_policy = "on-request" | "never"         on-request: 샌드박스 밖에서 해야 하는 일을 Codex가 물어 온다 →
//                                                    연결 앱 창에서 사람에게 묻는다. 창이 없으면 never(묻지 않고 실패로 돌려준다)
//   mcp_servers.<이름>.{url, bearer_token_env_var}   달그락 도구(로그인 증표는 환경 변수로)
//   mcp_servers.<이름>.{command, args, env}          bench 도구(연결 앱 본체에 일을 넘기는 작은 서버)
// 이 키들과 허락 요청이 진짜 Codex에서 실제로 어떻게 동작하는지는 확인하지 못했다(이 컴퓨터에 Codex가 없어 가짜로만 시험).

export const CODEX_PROVIDER_ARGS = [
  "app-server", "--listen", "stdio://",
  "-c", 'model_provider="openai_chatgpt_plan"',
  "-c", 'model_providers.openai_chatgpt_plan.name="ChatGPT plan"',
  "-c", 'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"',
  "-c", 'model_providers.openai_chatgpt_plan.env_key="ACCESS_TOKEN"',
  "-c", 'model_providers.openai_chatgpt_plan.wire_api="responses"',
  "-c", "model_providers.openai_chatgpt_plan.requires_openai_auth=false",
  "-c", "model_providers.openai_chatgpt_plan.supports_websockets=false"
];
export const CLIENT_NAME = "dalgrak_forge";
export const CLIENT_TITLE = "Dalgrak Forge";
export const INSTALL_HINT = "Codex가 설치돼 있지 않아요. 터미널에서 `npm i -g @openai/codex`로 설치하면 코드·파일 작업을 맡길 수 있어요.";
const THREADS_FILE = "codex-threads.json";
const TURN_TIMEOUT_MS = 20 * 60_000;
// 코드 작업 턴은 Claude Code와 같은 상한을 쓴다(컴파일·올리기가 길다).
const CODING_TIMEOUT_MS = 60 * 60_000;

const threadKey = (job) => `${job.projectId ?? "none"}:${job.channel ?? "main"}`;
export const savedThread = (job) => read(THREADS_FILE)?.[threadKey(job)] ?? null;
export function saveThread(job, threadId) {
  const all = read(THREADS_FILE) ?? {};
  if (threadId) all[threadKey(job)] = threadId; else delete all[threadKey(job)];
  write(THREADS_FILE, all);
}

/** app-server 한 개와의 줄 단위 JSON 대화 */
export class AppServer {
  constructor({ command, args, env, cwd, spawnImpl = spawn, platform = process.platform }) {
    this.pending = new Map();
    this.nextId = 1;
    this.onNotification = () => {};
    this.onRequest = () => {};
    this.closed = false;
    this.exit = new Promise((resolve) => { this.resolveExit = resolve; });
    // 윈도우의 codex는 .cmd라 셸을 거쳐야 실행된다(Claude Code를 띄우는 방식과 같다, launchers.mjs).
    const launch = shellLaunch(command, args, platform);
    this.child = spawnImpl(launch.command, launch.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], shell: launch.shell, windowsHide: true });
    this.stderr = "";
    let heard = false;
    this.child.stderr?.on("data", (chunk) => { this.stderr = (this.stderr + chunk).slice(-2000); });
    let buffer = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => {
      buffer += chunk;
      heard = true;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        this.receive(message);
      }
    });
    const end = (error, code = null) => {
      if (this.closed) return;
      this.closed = true;
      // 셸을 거치면 프로그램이 없을 때 ENOENT가 아니라 셸이 "'codex' is not recognized…"를 찍고 끝난다(코드 1 또는 9009).
      // 글은 윈도우 언어마다 다르지만 명령 이름은 작은따옴표 안에 그대로 나온다.
      const name = String(command).split(/[\\/]/).pop();
      const notFound = error?.code === "ENOENT" || (launch.shell && !heard && (code === 1 || code === 9009) && this.stderr.includes(`'${name}'`));
      const failure = notFound ? new TurnError("codex_missing", INSTALL_HINT) : new TurnError("codex_exited", "Codex가 답하기 전에 꺼졌어요.");
      for (const { reject } of this.pending.values()) reject(failure);
      this.pending.clear();
      this.resolveExit(failure);
    };
    this.child.on("error", (error) => end(error));
    // close는 출력(stderr)까지 다 읽은 뒤에 온다. exit만 오고 close가 오지 않는 경우에 대비해 둘 다 듣는다.
    this.child.on("close", (code) => end(null, code));
    this.child.on("exit", (code) => { setTimeout(() => end(null, code), 200).unref?.(); });
    // 자식이 먼저 꺼지면 쓰기에서 EPIPE가 난다. 위의 exit 처리로 충분하다.
    this.child.stdin.on("error", () => {});
  }

  receive(message) {
    if (message.id != null && (message.result !== undefined || message.error !== undefined) && message.method === undefined) {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.error) waiting.reject(new TurnError("codex_rpc_error", String(message.error.message ?? "Codex가 요청을 받아들이지 않았어요.")));
      else waiting.resolve(message.result ?? {});
    } else if (message.method && message.id != null) this.onRequest(message);
    else if (message.method) this.onNotification(message);
  }

  send(message) {
    if (this.closed) return;
    try { this.child.stdin.write(`${JSON.stringify(message)}\n`); } catch { /* 꺼지는 중 */ }
  }
  request(method, params) {
    if (this.closed) return Promise.reject(new TurnError("codex_exited", "Codex가 꺼져 있어요."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.send({ id, method, params }); });
  }
  notify(method, params) { this.send(params === undefined ? { method } : { method, params }); }
  close() {
    if (this.closed) return;
    try { this.child.stdin.end(); } catch { /* 이미 닫힘 */ }
    try { this.child.kill(); } catch { /* 이미 꺼짐 */ }
  }
}

// 달그락 서버의 log_team_turn이 받는 파일 조건(서버 소스에서 확인): 한 번에 2개,
// 파일명은 영문·숫자·._- 100자 이내, 내용 14000자 이내, 만든 역할은 hw·sw·me·id.
const UPLOAD_EXT = /\.(scad|stl|ino|py|md|json|svg|txt|h|c|cpp|js|ts|csv)$/i;
export const UPLOAD_MAX_CHARS = 14000;
const UPLOAD_MAX_FILES = 6;

/** 올릴 수 있는 파일과, 왜 못 올리는지 */
export function pickUploads(dir, paths) {
  const upload = []; const skipped = [];
  for (const path of paths) {
    const name = path.split("/").pop();
    if (!UPLOAD_EXT.test(name)) { skipped.push({ path, why: "글자로 된 설계 파일이 아니에요" }); continue; }
    if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(name)) { skipped.push({ path, why: "파일 이름에 영문·숫자·._- 외의 글자가 있어요" }); continue; }
    let content;
    try { content = readFileSync(join(dir, path), "utf8"); } catch { skipped.push({ path, why: "읽지 못했어요" }); continue; }
    if (content.includes("\u0000") || (/\.stl$/i.test(name) && !content.trimStart().startsWith("solid"))) { skipped.push({ path, why: "글자 형식(ASCII)이 아니에요" }); continue; }
    if (!content.trim()) { skipped.push({ path, why: "빈 파일이에요" }); continue; }
    if (content.length > UPLOAD_MAX_CHARS) { skipped.push({ path, why: `${UPLOAD_MAX_CHARS.toLocaleString("ko-KR")}자를 넘어요` }); continue; }
    if (upload.some((f) => f.filename === name)) { skipped.push({ path, why: "같은 이름의 파일이 이미 있어요" }); continue; }
    if (upload.length >= UPLOAD_MAX_FILES) { skipped.push({ path, why: `한 번에 ${UPLOAD_MAX_FILES}개까지만 올려요` }); continue; }
    upload.push({ path, filename: name, content });
  }
  return { upload, skipped };
}

/** 만든 파일을 달그락 대장간의 그 달그락 작업 파일로 올린다. 달그락 방(hw·sw·me·id)에서 한 일만 올릴 수 있다. */
export async function uploadFiles({ job, dir, paths, callTool }) {
  const role = ["hw", "sw", "me", "id"].includes(job.channel) ? job.channel : null;
  if (!paths.length) return { uploaded: [], note: "" };
  if (!job.projectId || !role) return { uploaded: [], note: "달그락 대장간에는 올리지 않았어요. 파일 올리기는 하드웨어·소프트웨어·기구설계·제품 디자인 달그락의 대장간에서 한 작업만 돼요." };
  const { upload, skipped } = pickUploads(dir, paths);
  const uploaded = []; let failure = "";
  for (let i = 0; i < upload.length && !failure; i += 2) {
    const batch = upload.slice(i, i + 2);
    const result = await callTool("log_team_turn", {
      projectId: job.projectId, channel: role, mode: "work",
      sharedSummary: `변경 제안: Codex가 내 컴퓨터에서 만든 작업 파일 ${batch.map((f) => f.filename).join(", ")}. 미검증: 실행·출력·실측으로 확인하지 않은 초안이에요.`.slice(0, 1000),
      files: batch.map((f) => ({ agent: role, filename: f.filename, content: f.content }))
    });
    if (result.ok) uploaded.push(...batch.map((f) => f.filename)); else failure = result.text.replace(/^\[[^\]]+\]\s*/, "").split("\n")[0].slice(0, 200);
  }
  const notes = [];
  if (failure) notes.push(`달그락 대장간에 올리지 못한 파일이 있어요: ${failure}`);
  if (skipped.length) notes.push(`올리지 않은 파일: ${skipped.slice(0, 6).map((s) => `${s.path} (${s.why})`).join(", ")}`);
  return { uploaded, note: notes.join("\n") };
}

// ── 한 번의 턴 ────────────────────────────────────────────────────────────────

/** 코드 작업 턴에 Codex에 넘기는 설정(-c). 글자 값은 TOML 문자열로 적는다(JSON 문자열과 같은 따옴표·이스케이프) */
export function codexCodingArgs({ server, mailbox, node = process.execPath, bin = binPath(), canAsk = false, headers = {} }) {
  const t = (value) => JSON.stringify(String(value));
  return [
    "-c", 'sandbox_mode="workspace-write"',
    "-c", "sandbox_workspace_write.network_access=false",
    // 연결 앱 창이 있으면 Codex가 샌드박스 밖에서 해야 하는 일을 물어 오게 하고(그 물음을 창에서 사람에게 잇는다),
    // 창이 없으면 묻지 않고 실패로 돌려주게 한다.
    "-c", `approval_policy="${canAsk ? "on-request" : "never"}"`,
    "-c", `mcp_servers.dalgrak.url=${t(`${server}/api/mcp`)}`,
    "-c", 'mcp_servers.dalgrak.bearer_token_env_var="DALGRAK_TOKEN"',
    ...(Object.keys(headers).length ? ["-c", `mcp_servers.dalgrak.http_headers={ ${Object.entries(headers).map(([k, v]) => `${t(k)} = ${t(v)}`).join(", ")} }`] : []),
    "-c", `mcp_servers.dalgrak_bench.command=${t(node)}`,
    "-c", `mcp_servers.dalgrak_bench.args=[${t(bin)}, "bench-mcp"]`,
    "-c", `mcp_servers.dalgrak_bench.env={ DALGRAK_BENCH_MAILBOX = ${t(mailbox)} }`
  ];
}

/** 이번 말에 붙은 사진(data URL. 몇 장까지인지는 서버가 정하고, 여기서는 20장에서 끊는다)을 app-server의 image 입력으로 */
export const codexImages = (job) => (job?.images ?? []).filter((image) => typeof image?.dataUrl === "string" && /^data:image\/(png|jpeg|webp|gif);base64,/.test(image.dataUrl)).slice(0, 20).map((image) => ({ type: "image", url: image.dataUrl }));

function firstMessage({ job, instructions, dir, coding }) {
  return [
    instructions,
    coding ? coding.rules : `# 이 대화의 작업 방식 (Codex)\n- 작업 폴더는 ${dir} 이에요. 만드는 파일은 모두 이 폴더 안에 두세요.\n- 이 대화에서는 달그락 대장간 도구(dalgrak)를 직접 부를 수 없어요. 설계 기록이 필요한 내용은 답에 정리해 주세요.\n- 파일 이름은 영문·숫자·._- 로만 지어 주세요. 답의 끝에 만든 파일과 사람이 확인할 것을 적어 주세요.`,
    coding?.note ?? "",
    `---\n\n${job.text}`
  ].filter(Boolean).join("\n\n");
}

/** Codex가 알려 온 일(item/completed)에서 실행한 명령과 부른 달그락 도구를 찾아 적는다 */
function noteItem(message, activity) {
  const item = message.params?.item;
  if (!activity || !item || typeof item !== "object" || !/completed$/.test(String(message.method))) return;
  const type = String(item.type ?? "");
  if (/command/i.test(type)) { const command = Array.isArray(item.command) ? item.command.join(" ") : item.command; if (typeof command === "string" && command) activity.commands.push({ command, by: "ai" }); }
  else if (/mcp/i.test(type) && typeof item.tool === "string" && /dalgrak$/.test(String(item.server ?? ""))) activity.dalgrakTools.push(item.tool);
}

const DECLINE = { result: { decision: "decline" } };

/**
 * Codex가 물어 온 것(서버 → 클라이언트 요청)에 돌려줄 답. 모양은 이 파일 맨 위에 적은 프로토콜 정의에서 확인한 것만 쓴다.
 *   명령 실행: 연결 앱 창에서 사람에게 묻는다(coding.permitCommand). 허락하면 "accept", 아니면 "decline"(턴은 이어 간다).
 *     "acceptForSession"은 쓰지 않는다: "항상"은 연결 앱이 명령 글자 그대로만 기억한다.
 *   인터넷 연결·이미 도는 프로그램에 입력 보내기·명령이 없는 물음: 묻지 않고 "decline".
 *   파일 바꾸기를 물어 온 것: 작업 폴더 안은 샌드박스가 묻지 않고 하게 두므로, 물어 온 것은 작업 폴더 밖이거나 보호된 파일이다. "decline".
 *   그 밖(권한 넓히기 등 답의 모양을 확인하지 못한 것): JSON-RPC 오류로 거절한다.
 * @param {{ method?: string, params?: object }} message
 * @param {{ coding?: { permitCommand?: (command: string, info: object) => Promise<{ allow: boolean }> }|null, activity?: object|null, onStatus?: (t: string) => void }} options
 * @returns {Promise<{ result: object } | { error: { code: number, message: string } }>}
 */
export async function codexApproval(message, { coding = null, activity = null, onStatus = () => {} } = {}) {
  const params = message?.params && typeof message.params === "object" ? message.params : {};
  const refuse = (what, why) => { if (activity && !activity.denied.some((d) => d.what === what)) activity.denied.push({ what, why }); };
  if (message?.method === "item/commandExecution/requestApproval") {
    const command = typeof params.command === "string" ? params.command.trim() : "";
    const kind = params.kind ?? "command";
    if (params.networkApprovalContext) { refuse(command || `인터넷 연결 (${String(params.networkApprovalContext.host ?? "").slice(0, 120)})`, "이 대화에서는 인터넷 연결을 막아 두었어요"); return DECLINE; }
    if (kind !== "command" || !command) { refuse(command || "Codex가 물어 온 일", "명령 실행이 아닌 물음이라 하지 않았어요"); return DECLINE; }
    if (typeof coding?.permitCommand !== "function") { onStatus("Codex가 허락을 물었지만 지금은 물어볼 수 없어 하지 않았어요"); refuse(command, "코드 작업이 아니어서 허락을 여쭤보지 않고 하지 않았어요"); return DECLINE; }
    let allowed = false;
    try { allowed = (await coding.permitCommand(command, { reason: typeof params.reason === "string" ? params.reason : "", cwd: typeof params.cwd === "string" ? params.cwd : "" }))?.allow === true; }
    catch { refuse(command, "확인을 받지 못했어요"); }
    return allowed ? { result: { decision: "accept" } } : DECLINE;
  }
  if (message?.method === "item/fileChange/requestApproval") {
    onStatus("작업 폴더 밖의 파일은 바꾸지 않아요");
    refuse(`파일 바꾸기 (${String(params.grantRoot ?? params.reason ?? "작업 폴더 밖이거나 보호된 파일").replace(/\s+/g, " ").slice(0, 200)})`, "작업 폴더 밖이거나 보호된 파일이라 하지 않았어요");
    return DECLINE;
  }
  onStatus("Codex가 이 앱이 아직 답하지 못하는 것을 물어 거절했어요");
  refuse(String(message?.method ?? "Codex가 물어 온 일").slice(0, 120), "이 앱이 아직 답하지 못하는 물음이라 거절했어요");
  return { error: { code: -32601, message: "not supported by this client" } };
}

async function attempt({ job, model, text, token, command, baseArgs, extraArgs = [], env = {}, activity = null, coding = null, dir, version, onDelta, onStatus, spawnImpl, platform, signal, resumeId, ear = null }) {
  const server = new AppServer({ command, args: [...baseArgs, ...CODEX_PROVIDER_ARGS, ...extraArgs], cwd: dir, env: { ...process.env, ...env, ACCESS_TOKEN: token }, spawnImpl, platform });
  let streamed = "";
  let finish;
  const completed = new Promise((resolve) => { finish = resolve; });
  server.onNotification = (message) => {
    if (message.method === "item/agentMessage/delta") {
      const delta = message.params?.delta ?? message.params?.text;
      if (typeof delta === "string" && delta) { streamed += delta; onDelta(delta); }
    } else if (message.method === "turn/completed") finish(message.params ?? {});
    else noteItem(message, activity);
  };
  server.onRequest = (message) => {
    // Codex가 허락을 물어 왔다: 사람의 대답을 기다렸다가 같은 id로 답한다. 어떤 경우에도 답을 빼먹지 않는다(Codex가 끝없이 기다린다).
    void codexApproval(message, { coding, activity, onStatus })
      .catch(() => (/requestApproval$/.test(String(message.method)) ? DECLINE : { error: { code: -32603, message: "internal error" } }))
      .then((reply) => server.send({ id: message.id, ...reply }));
  };
  const abort = () => server.close();
  signal?.addEventListener("abort", abort, { once: true });
  let timer; let deaf = () => {};
  // 자식이 먼저 꺼지면 기다리던 것들을 깨운다. 정상 종료 때는 아무도 듣지 않으므로 미리 받아 둔다.
  const exited = server.exit.then((failure) => { throw failure; });
  exited.catch(() => {});
  try {
    await server.request("initialize", { clientInfo: { name: CLIENT_NAME, title: CLIENT_TITLE, version } });
    server.notify("initialized");
    let threadId = null; let resumed = false;
    if (resumeId) {
      try { const result = await server.request("thread/resume", { threadId: resumeId }); threadId = result?.thread?.id ?? resumeId; resumed = true; }
      catch (error) { if (error?.code !== "codex_rpc_error") throw error; }
    }
    if (!threadId) {
      const result = await server.request("thread/start", { model });
      threadId = result?.thread?.id;
      if (!threadId) throw new TurnError("codex_protocol", "Codex가 대화를 시작했다는 답을 예상한 모양으로 주지 않았어요.");
    }
    onStatus(resumed ? "Codex가 이어서 작업하는 중" : "Codex가 작업을 시작했어요");
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new TurnError("codex_timeout", "Codex 작업이 너무 오래 걸려 멈췄어요. 일을 나누어 다시 말해주세요.")), coding ? CODING_TIMEOUT_MS : TURN_TIMEOUT_MS); });
    timeout.catch(() => {});
    // 사진은 image 조각(url에 data URL)으로 함께 넘긴다. 모양은 app-server 프로토콜 정의(v2/TurnStartParams.json의 UserInput:
    // { type: "image", url })에서 확인했다. 실제 계정으로 돌려 보지는 못했다.
    const started = await Promise.race([server.request("turn/start", { threadId, input: [{ type: "text", text: text(resumed) }, ...codexImages(job)] }), timeout, exited]);
    // 일하는 도중에 사람이 한 말을 돌고 있는 턴에 끼워 넣는다(turn/steer, app-server 프로토콜 정의에서 모양을 확인했다). 받지 않으면 서버가 다음 턴으로 다시 보낸다.
    const turnId = started?.turn?.id;
    if (ear && turnId) deaf = ear.listen(() => {
      for (const say of ear.take()) server.request("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text: say.text }, ...codexImages(say)] }).then(() => ear.heard(say.id), () => {});
    });
    const done = await Promise.race([completed, timeout, exited]);
    const status = done?.turn?.status;
    return { threadId, status, streamed, resumed, error: done?.turn?.error?.message ?? done?.error?.message ?? null };
  } catch (error) {
    throw Object.assign(error instanceof TurnError ? error : new TurnError("codex_error", "Codex와 이야기하다 문제가 생겼어요."), { streamed });
  } finally {
    deaf();
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    server.close();
  }
}

/**
 * Codex로 한 턴을 한다. 성공하면 화면에 남길 글(끝에 만든 파일 목록 포함)을 돌려준다.
 * 아직 아무것도 흘려보내지 않은 채 실패하면 error.streamed가 비어 있다 — 부르는 쪽이 일반 엔진으로 물러날 수 있다.
 * coding(coding.mjs의 openCoding이 준 것)이 있으면 그 작업 폴더에서 샌드박스를 켜고 달그락·bench 도구를 붙여 일한다.
 * 그때 만든 파일 목록은 부르는 쪽(coding.finish)이 붙인다.
 */
export async function runCodexTurn({ job, model, instructions, getToken, callTool, onDelta, onStatus, version = "0", command = process.env.DALGRAK_CODEX_BIN || "codex", baseArgs = [], root, spawnImpl = spawn, platform = process.platform, signal, coding = null, ear = null }) {
  const dir = coding?.dir ?? projectDir(job, root);
  const before = coding?.before ?? snapshot(dir);
  // 이어 가는 대화에는 규칙을 다시 붙이지 않는다. 설계가 바뀌었으면 그 알림만 이번 말 앞에 붙인다.
  const text = (resumed) => (resumed ? [coding?.note ?? "", job.text].filter(Boolean).join("\n\n---\n\n") : firstMessage({ job, instructions, dir, coding }));
  const common = { job, model, text, command, baseArgs, extraArgs: coding?.codexArgs ?? [], env: coding?.codexEnv ?? {}, activity: coding?.activity ?? null, coding, dir, version, onDelta, onStatus, spawnImpl, platform, signal, ear };
  let result = await attempt({ ...common, token: await getToken(), resumeId: savedThread(job) });
  {
    if (result.threadId) saveThread(job, result.threadId);
    // 문서: 토큰을 새로 받았으면 app-server를 다시 띄우고 thread/resume으로 잇는다.
    // 실패의 이유가 토큰인지는 알 수 없으므로, 아무 글도 나오지 않은 실패에 한해 한 번만 그렇게 한다.
    if (result.status !== "completed" && !result.streamed && !signal?.aborted) {
      onStatus("Codex를 다시 켜서 이어가는 중");
      result = await attempt({ ...common, token: await getToken({ force: true }), resumeId: result.threadId });
      if (result.threadId) saveThread(job, result.threadId);
    }
  }
  if (result.status !== "completed") {
    throw Object.assign(new TurnError(`codex_turn_${result.status ?? "unknown"}`, result.status === "interrupted" ? "Codex 작업이 중간에 멈췄어요. 다시 말해주세요." : `Codex가 작업을 끝내지 못했어요${result.error ? ` (${String(result.error).slice(0, 160)})` : ""}. 다시 말해주세요.`), { streamed: result.streamed });
  }
  const changed = changedFiles(before, snapshot(dir));
  const lines = [result.streamed.trim() || "작업을 마쳤어요."];
  if (changed.length) {
    const { uploaded, note } = await uploadFiles({ job, dir, paths: changed, callTool });
    if (coding) coding.uploaded = uploaded;
    else lines.push(`만든 파일 (내 컴퓨터의 ${dir})\n${changed.slice(0, 30).map((p) => `- ${p}${uploaded.includes(p.split("/").pop()) ? " · 달그락 대장간에도 올렸어요" : ""}`).join("\n")}${changed.length > 30 ? `\n- … 그 밖에 ${changed.length - 30}개` : ""}`);
    if (note) lines.push(note);
  }
  return lines.join("\n\n");
}
