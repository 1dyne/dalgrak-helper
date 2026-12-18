#!/usr/bin/env node
import { readFileSync } from "node:fs";
import * as dalgrak from "../src/dalgrak.mjs";
import * as openai from "../src/openai-auth.mjs";
import { USAGE_URL } from "../src/agent.mjs";
import { ENGINES, engine, loadModels, serve, setEngine, setModel } from "../src/relay.mjs";
import { claudeAvailable } from "../src/claude-code.mjs";
import { APP_NAME, autostartFile, calmConsole, removeFile, shortcutFile, windowsDesktop, writeFile } from "../src/launchers.mjs";
import { INSTALL_HINT } from "../src/codex.mjs";
import { configDir, read as readSetting, storageKind, write as writeSetting } from "../src/store.mjs";
import { webReadOn } from "../src/claude-code.mjs";
import { compileSetting, startCompiling } from "../src/compile-runner.mjs";
import { KIND_LABEL, approvePending, askLine, clearPending, codingSetting, interactive, isYes, listApprovals, pending, revokeAll, setCoding } from "../src/approvals.mjs";
import { sandboxAvailable } from "../src/guard.mjs";
import { workRoot } from "../src/workspace.mjs";
import * as shape3d from "../src/shape3d.mjs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const say = (text = "") => console.log(text);

const HELP = `${APP_NAME} ${version}
내 컴퓨터에서 돌면서, 내 ChatGPT 요금제나 Claude 구독으로 달그락 대장간 대화를 이어줘요.

  dalgrak-helper                   연결이 없으면 로그인하고, 바로 시작해요
  dalgrak-helper status            지금 연결 상태를 보여줘요
  dalgrak-helper models            쓸 수 있는 모델을 보여줘요 (ChatGPT 요금제, Claude Code)
  dalgrak-helper web on|off        Claude가 찾은 웹 페이지를 직접 열어 읽게 할지 (기본: 꺼짐, 검색만)
  dalgrak-helper connect chatgpt   ChatGPT 요금제도 연결해요 (Claude Code만 쓰고 있을 때)
  dalgrak-helper model <이름>      쓸 모델을 정해요
  dalgrak-helper engine <responses|codex>
                                   답을 만드는 방식을 정해요. codex는 내 컴퓨터에서 코드·파일 작업을 해요
  dalgrak-helper install-shortcut  바탕화면에 두 번 눌러 켜는 바로가기를 만들어요
  dalgrak-helper autostart <on|off> 컴퓨터에 로그인할 때 함께 켜지게 하거나 꺼요
  dalgrak-helper compile on|off    화면의 "펌웨어 만들기"를 이 컴퓨터에서 할지 (처음 쓸 때 한 번 물어요)
  dalgrak-helper --no-compile      이번에는 펌웨어 만들기 없이 대화만 이어요
  dalgrak-helper coding on|off     AI가 이 컴퓨터의 프로젝트 작업 폴더에서 코드를 만들고 돌려도 될지 (처음 쓸 때 한 번 물어요)
  dalgrak-helper shape3d status|install|remove
                                   그림 한 장으로 3D 외형(STL)을 만드는 도구(TripoSG)를 이 컴퓨터에 설치·확인·삭제해요
                                   (NVIDIA GPU, 메모리 8GB 이상. install --cuda cu118 처럼 CUDA 버전을 고를 수 있어요)
  dalgrak-helper approve           창이 없어 묻지 못하고 기다리는 확인 요청을 보고 허락해요
  dalgrak-helper approvals [clear] "항상"으로 허락해 둔 것을 보거나 모두 지워요
  dalgrak-helper logout            ChatGPT와 달그락 연결을 모두 끊어요

로그인 정보는 이 컴퓨터의 ${configDir()} 에만 저장돼요.`;

async function ensureLogins({ wantChatgpt = false } = {}) {
  if (!dalgrak.link()?.access_token) {
    say("1/2 달그락 대장간에 연결해요.");
    await dalgrak.login({ print: say });
    say("달그락 대장간에 연결됐어요.\n");
  }
  // Claude Code가 깔려 있으면 ChatGPT 없이도 쓸 수 있다. ChatGPT 연결은 따로 청했을 때만 한다.
  if (!openai.planEnabled() && !wantChatgpt && claudeAvailable()) {
    say("이 컴퓨터의 Claude Code로 답해요(내 Claude 구독). ChatGPT 요금제도 함께 쓰려면: dalgrak-helper connect chatgpt\n");
    return;
  }
  if (!openai.planEnabled()) {
    say("2/2 ChatGPT에 연결해요. 브라우저에서 'ChatGPT 요금제 사용'을 허용해주세요.");
    const saved = await openai.login({ print: say });
    if (!openai.planEnabled(saved)) throw new Error("ChatGPT 요금제 사용이 허용되지 않았어요. 다시 실행해 허용해주세요.");
    say(`ChatGPT에 연결됐어요${saved.email ? ` (${saved.email})` : ""}.`);
    say(`이제 달그락 대장간의 AI 요청은 내 ChatGPT 요금제를 써요. 사용량은 ${USAGE_URL} 에서 관리할 수 있어요.\n`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const noCompile = argv.includes("--no-compile") || process.env.DALGRAK_COMPILE === "off";
  const [command = "start", argument] = argv.filter((a) => a !== "--no-compile");
  if (["help", "--help", "-h"].includes(command)) return say(HELP);
  if (command === "status") {
    const d = dalgrak.link(); const o = openai.account();
    say(`달그락 대장간: ${d?.access_token ? `연결됨 (${d.server})` : "연결 안 됨"}`);
    say(`답을 만드는 방식: ${engine()}`);
    say(`로그인 정보 보관: ${storageKind()}`);
    say(`찾은 웹 페이지 직접 열기: ${webReadOn() ? "켜짐" : "꺼짐 (검색만 해요. 켜려면 dalgrak-helper web on)"}`);
    say(`Claude Code: ${claudeAvailable() ? "이 컴퓨터에 있어요 (화면에서 Claude 모델을 고르면 내 Claude 구독으로 답해요)" : "없음"}`);
    say(`ChatGPT: ${openai.planEnabled(o) ? `연결됨${o.email ? ` (${o.email})` : ""} · 요금제 사용 허용` : "연결 안 됨"}`);
    const k = codingSetting();
    say(`코딩 권한: ${k === "on" ? `켜짐 (작업 폴더: ${workRoot()} 아래 프로젝트별 폴더)` : k === "off" ? "꺼짐 (켜려면 dalgrak-helper coding on)" : "처음 쓸 때 물어요"}`);
    if (k === "on") say(`명령 실행 울타리: ${sandboxAvailable() ? "Claude Code 샌드박스(작업 폴더 밖 쓰기·인터넷을 운영체제가 막아요)" : "샌드박스를 쓸 수 없어, 읽기 전용이 아닌 명령은 이 창에서 하나씩 여쭤봐요"}`);
    if (pending().length) say(`기다리는 확인 요청: ${pending().length}건 (보려면 dalgrak-helper approve)`);
    const c = compileSetting();
    say(`그림으로 외형 만들기: ${shape3d.readInstall() ? "설치됨" : "설치 안 됨"} (자세히: dalgrak-helper shape3d status)`);
    say(`펌웨어 만들기: ${c === "on" ? "켜짐 (도구 내려받기 허락함)" : c === "off" ? "꺼짐 (켜려면 dalgrak-helper compile on)" : "처음 쓸 때 물어요"}`);
    return;
  }
  if (command === "engine") {
    if (!argument) return say(`지금 방식: ${engine()}\n바꾸려면: dalgrak-helper engine <${ENGINES.join("|")}>`);
    if (!ENGINES.includes(argument)) throw new Error(`쓸 수 있는 방식은 ${ENGINES.join(", ")} 예요.`);
    setEngine(argument);
    // Codex 방식은 내 컴퓨터에서 파일을 만들고 명령을 돌린다. 직접 고른 것이므로 코딩 권한도 함께 연다(꺼 둔 경우는 그대로 둔다).
    if (argument === "codex" && codingSetting() === undefined) setCoding("on");
    if (argument === "codex" && codingSetting() === "off") say("코딩 권한이 꺼져 있어요. Codex로 코드 작업을 하려면: dalgrak-helper coding on");
    say(argument === "codex" ? `다음부터 Codex로 코드·파일 작업을 해요. 만든 파일은 내 컴퓨터의 Dalgrak 폴더에 남아요.\n${INSTALL_HINT.replace("Codex가 설치돼 있지 않아요. ", "Codex가 아직 없다면 ")}` : "다음부터 일반 방식(대화와 설계)으로 답해요.");
    return;
  }
  if (command === "install-shortcut") {
    const path = writeFile(shortcutFile({ desktopDir: process.platform === "win32" ? windowsDesktop() : null }));
    say(`바탕화면에 바로가기를 만들었어요: ${path}\n두 번 누르면 ${APP_NAME}이 켜져요.`);
    return;
  }
  if (command === "autostart") {
    if (argument !== "on" && argument !== "off") throw new Error("이렇게 써주세요: dalgrak-helper autostart on 또는 dalgrak-helper autostart off");
    const file = autostartFile({ logDir: configDir() });
    if (argument === "on") say(`컴퓨터에 로그인할 때 함께 켜지게 했어요: ${writeFile(file)}\n다음 로그인부터 적용돼요. 처음 한 번은 직접 켜서 로그인을 마쳐 주세요.`);
    else say(removeFile(file) ? "함께 켜지지 않게 했어요." : "함께 켜지게 해 둔 것이 없어요.");
    return;
  }
  if (command === "logout") {
    const { revoked } = await openai.logout();
    dalgrak.logout();
    say(revoked ? "연결을 모두 끊었어요." : `이 컴퓨터의 로그인 정보는 지웠지만, ChatGPT 쪽 해제는 확인하지 못했어요. ChatGPT 설정에서 '${openai.AGENT_NAME}' 연결을 끊어주세요.`);
    return;
  }
  if (command === "web") {
    if (argument !== "on" && argument !== "off") throw new Error("이렇게 써주세요: dalgrak-helper web on 또는 dalgrak-helper web off");
    writeSetting("settings.json", { ...(readSetting("settings.json") ?? {}), webRead: argument === "on" });
    return say(argument === "on" ? "이제 Claude가 검색에서 찾은 페이지를 직접 열어 읽을 수 있어요. 바깥 글에 속아 엉뚱한 일을 할 위험이 조금 늘어요. 끄려면: dalgrak-helper web off" : "이제 검색만 하고 페이지를 직접 열지는 않아요.");
  }
  if (command === "compile") {
    if (argument !== "on" && argument !== "off") throw new Error("이렇게 써주세요: dalgrak-helper compile on 또는 dalgrak-helper compile off");
    writeSetting("settings.json", { ...(readSetting("settings.json") ?? {}), compile: argument });
    return say(argument === "on" ? "화면에서 '펌웨어 만들기'를 누르면 이 컴퓨터에서 만들어요. 처음 한 번 arduino-cli(약 20MB)와 보드 지원 파일(ESP32는 1GB 넘게)을 이 앱의 폴더에 내려받아요." : "이 컴퓨터에서는 펌웨어를 만들지 않아요. 화면에서 누르면 꺼 두었다고 알려 드려요. 켜려면: dalgrak-helper compile on");
  }
  if (command === "coding") {
    if (argument !== "on" && argument !== "off") throw new Error("이렇게 써주세요: dalgrak-helper coding on 또는 dalgrak-helper coding off");
    setCoding(argument);
    return say(argument === "on"
      ? `이제 달그락의 AI(Claude Code·Codex)가 이 컴퓨터에서 코드를 만들고 돌릴 수 있어요.\n- 프로젝트마다 ${workRoot()} 아래의 폴더 하나에서만 파일을 만들고 고쳐요.\n- 지우기·권한 바꾸기·인터넷으로 내보내기, 보드에 올리기, 기기에 설치하기는 이 창에서 한 번 더 여쭤봐요.\n- ${sandboxAvailable() ? "명령은 Claude Code의 샌드박스 안에서 돌아요(작업 폴더 밖 쓰기와 인터넷을 운영체제가 막아요)." : "이 컴퓨터에서는 샌드박스를 쓸 수 없어, 읽기 전용이 아닌 명령은 하나씩 여쭤봐요."}\n끄려면: dalgrak-helper coding off · 자세한 것은 SECURITY.md의 '코드 작업'`
      : "이제 AI가 이 컴퓨터에서 파일을 만들거나 명령을 실행하지 않아요. 대화와 설계만 해요. 켜려면: dalgrak-helper coding on");
  }
  if (command === "shape3d") {
    if (argument === "status" || argument === undefined) return say(await shape3d.statusText());
    if (argument === "install") {
      const at = argv.indexOf("--cuda");
      const result = await shape3d.install({ cuda: at >= 0 ? String(argv[at + 1] ?? "") : shape3d.DEFAULT_CUDA, say });
      if (!result.ok) process.exitCode = 1;
      return;
    }
    if (argument === "remove") { await shape3d.remove({ say }); return; }
    throw new Error("이렇게 써주세요: dalgrak-helper shape3d status | install [--cuda cu121] | remove");
  }
  if (command === "approve") {
    const list = pending();
    if (!list.length) return say("기다리는 확인 요청이 없어요.");
    if (!interactive()) throw new Error("확인은 터미널 창에서 직접 해 주세요.");
    for (const entry of list) {
      const answer = await askLine(`[확인] ${entry.projectName ? `「${entry.projectName}」 ` : ""}${KIND_LABEL[entry.kind] ?? entry.kind} (${entry.at})\n  ${entry.label}${entry.detail ? `\n${entry.detail.split("\n").map((l) => `  │ ${l}`).join("\n")}` : ""}\n이 프로젝트에서 이 일을 허락할까요? (y/n) `);
      if (answer === null) break;
      if (isYes(answer)) { approvePending(entry); say("허락했어요. 달그락 화면에서 다시 말하면 이어서 해요."); }
      else { clearPending((p) => p !== entry && !(p.projectId === entry.projectId && p.kind === entry.kind && p.keyHash === entry.keyHash)); say("허락하지 않았어요."); }
    }
    return;
  }
  if (command === "approvals") {
    if (argument === "clear") { revokeAll(); return say("'항상'으로 허락해 둔 것을 모두 지웠어요. 다음부터 다시 여쭤봐요."); }
    const all = listApprovals();
    if (!all.length) return say("'항상'으로 허락해 둔 것이 없어요.");
    for (const item of all) say(`- ${KIND_LABEL[item.kind] ?? item.kind}: ${item.label} (${item.at})`);
    return say("모두 지우려면: dalgrak-helper approvals clear");
  }
  if (command === "bench-mcp") {
    // Claude Code·Codex가 띄우는 작은 도구 서버. 사람이 직접 실행할 일은 없다.
    const { serveBenchMcp } = await import("../src/bench-mcp.mjs");
    await serveBenchMcp({ version });
    process.exit(0);
  }
  if (command === "connect") {
    if (argument !== "chatgpt") throw new Error("이렇게 써주세요: dalgrak-helper connect chatgpt");
    await ensureLogins({ wantChatgpt: true });
    return say("ChatGPT가 연결돼 있어요.");
  }
  if (command === "models") {
    await ensureLogins();
    const { models, model: current } = await loadModels();
    for (const model of models) say(`${model.slug === current ? "●" : " "} ${model.slug}  ${model.name}`);
    return;
  }
  if (command === "model") {
    if (!argument) throw new Error("모델 이름을 적어주세요. 예: dalgrak-helper model <이름>");
    setModel(argument); say(`다음부터 ${argument} 모델을 써요.`);
    return;
  }
  if (command !== "start") { say(HELP); process.exitCode = 1; return; }
  calmConsole();
  await ensureLogins();
  let stop = new AbortController();
  process.on("SIGINT", () => { say("\n연결 앱을 꺼요. 다시 켜면 이어서 대화할 수 있어요."); stop.abort(); process.exit(0); });
  const log = (line) => say(`[${new Date().toLocaleTimeString()}] ${line}`);
  if (noCompile) log("이번에는 펌웨어 만들기 없이 대화만 이어요(--no-compile).");
  // 로그인이 풀려도 앱을 끄지 않는다. 그 자리에서 브라우저를 다시 열어 이어 간다.
  let waits = 0;
  for (;;) {
    let again = true;
    // 펌웨어 컴파일은 대화와 나란히 따로 돈다(답을 만드는 동안에도 컴파일할 수 있게).
    const compiling = noCompile ? null : startCompiling({ log, signal: stop.signal });
    try { await serve({ version, log, signal: stop.signal }); return; }
    catch (error) {
      // 컴퓨터를 막 켰거나 잠에서 깨어 인터넷이 아직 없을 때, 서버가 새로 뜨는 중일 때. 끄지 않고 기다린다.
      if (notReachable(error)) {
        if (waits === 0) log("달그락 대장간에 닿지 않아요. 인터넷이 연결되면 저절로 이어져요.");
        again = false;
      } else if (error?.code !== "signed_out") throw error;
      else if (error instanceof openai.AuthError) openai.dropTokens(); else dalgrak.dropTokens();
      if (again) log("로그인이 풀려서 다시 연결해요. 브라우저에 열리는 화면에서 허용해 주세요.");
    } finally { stop.abort(); await compiling; }
    if (again) { waits = 0; await loginAgain(); }
    else await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 3000 * 2 ** waits++)));
    stop = new AbortController();
  }
}

/** 잠깐 닿지 않는 것인가(기다리면 풀린다). 로그인이나 설정의 문제면 아니다 */
const notReachable = (error) => error instanceof TypeError && /fetch failed|network|terminated/i.test(error.message) || ["TimeoutError", "AbortError"].includes(error?.name) || error?.code === "mcp_error" || /^http_5/.test(error?.code ?? "");

/** 다시 로그인한다. 자리를 비워 시간이 지났으면 끄지 않고, 사람이 돌아와 Enter를 누를 때까지 기다린다 */
async function loginAgain() {
  for (;;) {
    try { return await ensureLogins(); }
    catch (error) {
      if (!interactive()) throw error;
      say(error?.message ?? "로그인하지 못했어요.");
      if (await askLine("준비되면 Enter를 눌러 다시 로그인해요. ", { timeoutMs: 24 * 60 * 60_000 }) === null) throw error;
    }
  }
}

main().catch((error) => { console.error(error?.message ?? "알 수 없는 오류가 났어요."); process.exitCode = 1; });
