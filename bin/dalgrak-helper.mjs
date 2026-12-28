#!/usr/bin/env node
import { readFileSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import * as dalgrak from "../src/dalgrak.mjs";
import * as openai from "../src/openai-auth.mjs";
import { USAGE_URL } from "../src/agent.mjs";
import { ENGINES, engine, loadModels, serve, setEngine, setModel } from "../src/relay.mjs";
import { claudeAvailable, claudeLoggedIn, claudeLogin, forgetClaude } from "../src/claude-code.mjs";
import { APP_NAME, autostartCommands, autostartFile, binPath, calmConsole, removeFile, shortcutFile, uninstallFile, windowsDesktop, writeFile } from "../src/launchers.mjs";
import { appendLog, checkHealth, clearRun, logPath, logTail, readStatus, running, writeRun, writeStatus } from "../src/health.mjs";
import { installInfo, makeUpdater, setUpdate, updateSetting, writeInstallInfo } from "../src/update.mjs";
import { dialogOn } from "../src/dialog.mjs";
import { INSTALL_HINT } from "../src/codex.mjs";
import { configDir, read as readSetting, storageKind, write as writeSetting } from "../src/store.mjs";
import { webReadOn } from "../src/claude-code.mjs";
import { compileSetting, startCompiling } from "../src/compile-runner.mjs";
import { KIND_LABEL, approvePending, askLine, clearPending, codingSetting, interactive, isYes, listApprovals, pending, revokeAll, setCoding } from "../src/approvals.mjs";
import { sandboxAvailable } from "../src/guard.mjs";
import { workRoot } from "../src/workspace.mjs";
import * as shape3d from "../src/shape3d.mjs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const background = process.env.DALGRAK_BACKGROUND === "1";
// 뒤에서 돌 때는 창이 없다. 적을 것은 파일(helper.log)에 적는다.
const say = (text = "") => { if (background) appendLog(text); else console.log(text); };
const RESTART = 75;
const LINK_TEXT = { connected: "연결됨", reconnecting: "다시 연결 중", signed_out: "달그락 로그인 필요" };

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
  dalgrak-helper autostart <on|off> 컴퓨터를 켤 때 창 없이 함께 켜지게 하거나 꺼요 (켜면 바로 뒤에서 켜져요)
  dalgrak-helper stop              뒤에서 돌고 있는 연결 앱을 꺼요
  dalgrak-helper update <on|off|now> 새 버전으로 스스로 바꿀지 (기본: 켜짐. 설치 파일로 깐 경우에만 바꿔요)
  dalgrak-helper uninstall         함께 켜기·바로가기·로그인 정보·설치 폴더를 지워요 (만든 프로젝트 파일은 남겨요)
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
    const run = running(); const st = readStatus();
    say(`지금: ${run ? `켜져 있어요${run.background ? " (뒤에서)" : ""} · ${LINK_TEXT[st?.link] ?? "확인 중"}${st?.state === "login" ? " · AI 로그인 필요" : ""}` : "꺼져 있어요"}`);
    say(`버전: ${version}${installInfo() ? ` · 새 버전으로 스스로 바꾸기: ${updateSetting() === "on" ? "켜짐" : "꺼짐"}` : ""}`);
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
    const info = installInfo();
    if (info) { try { writeFile(uninstallFile({ root: info.root })); } catch { /* 없어도 된다 */ } }
    say(`바탕화면에 바로가기를 만들었어요: ${path}\n두 번 누르면 ${APP_NAME}이 켜져요.`);
    return;
  }
  if (command === "autostart") {
    if (argument !== "on" && argument !== "off") throw new Error("이렇게 써주세요: dalgrak-helper autostart on 또는 dalgrak-helper autostart off");
    const file = autostartFile({ logDir: configDir() });
    if (argument === "on") {
      const path = writeFile(file);
      const started = startBackground(path);
      say(`컴퓨터를 켤 때 함께 켜지게 했어요: ${path}\n${started ? "지금도 뒤에서 켰어요. 창은 닫아도 돼요." : "다음에 컴퓨터를 켤 때부터 적용돼요."}`);
      // 설치 파일이 본다: 지금 뒤에서 켜지 못했으면 그 창에서 직접 켠다
      if (!started) process.exitCode = 3;
    } else {
      for (const [cmd, ...args] of autostartCommands({ path: file.path }).off) spawnSync(cmd, args, { stdio: "ignore" });
      say(removeFile(file) ? "함께 켜지지 않게 했어요." : "함께 켜지게 해 둔 것이 없어요.");
    }
    return;
  }
  if (command === "stop") return say(stopRunning() ? "연결 앱을 껐어요." : "켜져 있는 연결 앱이 없어요.");
  if (command === "update") {
    if (argument === "on" || argument === "off") { setUpdate(argument); return say(argument === "on" ? "새 버전이 나오면 스스로 바꿔요." : "스스로 바꾸지 않아요. 새 버전은 설치 파일을 다시 열어 받아요."); }
    if (argument !== "now") throw new Error("이렇게 써주세요: dalgrak-helper update on | off | now");
    const info = installInfo();
    if (!info) return say("설치 파일로 깐 연결 앱이 아니라서 스스로 바꾸지 않아요.");
    const news = await makeUpdater({ current: version, info, firstDelayMs: 0, setting: () => "on", log: say })();
    return say(news?.updated ? `새 버전(${news.updated})으로 바꿨어요. 켜져 있는 연결 앱은 다음에 한가할 때 새 버전으로 다시 켜져요.` : "지금이 가장 새 버전이에요.");
  }
  if (command === "note-install") { writeInstallInfo({ repo: argument || undefined, ref: argv.filter((a) => a !== "--no-compile")[2] || undefined }); return; }
  if (command === "uninstall") {
    stopRunning();
    const auto = autostartFile({ logDir: configDir() });
    for (const [cmd, ...args] of autostartCommands({ path: auto.path }).off) spawnSync(cmd, args, { stdio: "ignore" });
    removeFile(auto);
    removeFile(shortcutFile({ desktopDir: process.platform === "win32" ? windowsDesktop() : null }));
    try { await openai.logout(); } catch { /* 지우기는 계속한다 */ }
    const config = configDir();
    const info = installInfo();
    rmSync(config, { recursive: true, force: true });
    say(`함께 켜기, 바탕화면 바로가기, 로그인 정보(${config})를 지웠어요.`);
    if (info) {
      // 설치 폴더에는 지금 돌고 있는 Node.js가 들어 있다. 윈도우는 쓰는 중인 파일을 못 지우므로, 이 창이 닫힌 뒤에 지우게 맡긴다.
      if (process.platform === "win32") spawn("cmd", ["/c", `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${info.root}"`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      else rmSync(info.root, { recursive: true, force: true });
      say(`설치 폴더(${info.root})를 지웠어요.`);
    }
    say(`만든 프로젝트 파일(${workRoot()})은 그대로 두었어요. 달그락 대장간의 '내 계정'에서 이 컴퓨터의 연결도 끊을 수 있어요.`);
    rmSync(config, { recursive: true, force: true });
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
  if (!argv.includes("--child")) return supervise(argv);
  calmConsole();
  const log = (line) => say(`[${new Date().toLocaleTimeString()}] ${line}`);
  let stop = new AbortController();
  const quit = () => { say("\n연결 앱을 꺼요. 다시 켜면 이어서 대화할 수 있어요."); stop.abort(); process.exit(0); };
  process.on("SIGINT", quit); process.on("SIGTERM", quit);
  writeStatus({ link: dalgrak.link()?.access_token ? "reconnecting" : "signed_out", state: "ok", version, background });
  await loginAgain();
  if (noCompile) log("이번에는 펌웨어 만들기 없이 대화만 이어요(--no-compile).");
  if (!background) log("이 창을 켜 둔 동안 달그락 대장간(어느 기기에서든)에서 대화할 수 있어요.");
  const updater = makeUpdater({ current: version, log });
  const onLink = (link, state) => { const before = readStatus(); if (before?.link !== link || before?.state !== state) writeStatus({ link, state, version, background }); };
  // 로그인이 풀려도 앱을 끄지 않는다. 그 자리에서 브라우저를 다시 열어 이어 간다.
  let waits = 0;
  for (;;) {
    let again = true;
    // 펌웨어 컴파일은 대화와 나란히 따로 돈다(답을 만드는 동안에도 컴파일할 수 있게).
    const compiling = noCompile ? null : startCompiling({ log, signal: stop.signal });
    try { await serve({ version, log, signal: stop.signal, updater, onLink, onNeedLogin: (health) => void askAiLogin(health, log) }); return; }
    catch (error) {
      // 새 버전으로 바꿨다: 감시자가 새 코드로 다시 켠다.
      if (error?.code === "restart") { writeStatus({ link: "reconnecting", state: "updating", version, background }); stop.abort(); await compiling; process.exit(RESTART); }
      // 컴퓨터를 막 켰거나 잠에서 깨어 인터넷이 아직 없을 때, 서버가 새로 뜨는 중일 때. 끄지 않고 기다린다.
      if (notReachable(error)) {
        if (waits === 0) log("달그락 대장간에 닿지 않아요. 인터넷이 연결되면 저절로 이어져요.");
        writeStatus({ link: "reconnecting", version, background });
        again = false;
      } else if (error?.code !== "signed_out") throw error;
      else if (error instanceof openai.AuthError) openai.dropTokens(); else dalgrak.dropTokens();
      if (again) { writeStatus({ link: "signed_out", version, background }); log("로그인이 풀려서 다시 연결해요. 브라우저에 열리는 화면에서 허용해 주세요."); }
    } finally { stop.abort(); await compiling; }
    if (again) {
      waits = 0;
      // 뒤에서 도는 중에 브라우저가 갑자기 열리면 놀란다. 먼저 알림 창으로 알리고 연다.
      if (background && dialogOn()) await askLine("달그락 대장간 로그인이 풀렸어요. 확인을 누르면 브라우저에서 다시 연결해요.", { timeoutMs: 24 * 60 * 60_000 });
      await loginAgain();
    }
    else await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 3000 * 2 ** waits++)));
    stop = new AbortController();
  }
}

// ── 감시자 ───────────────────────────────────────────────────────────────────
// `start`는 작은 감시자로 뜨고, 실제 일은 자식 프로세스(start --child)가 한다.
//   - 자식이 새 버전으로 바꾸고 75로 끝나면 바로 다시 켠다(디스크의 새 코드가 돈다).
//   - 뒤에서 도는 중에 자식이 죽으면 조금 기다렸다 다시 켠다(5초에서 5분까지 늘린다).
//   - 이 컴퓨터에서 이미 돌고 있으면 또 켜지 않고, 지금 상태를 보여 준다.

async function supervise(argv) {
  const other = running();
  if (other) {
    if (!background) { showRunning(other); await pauseIfWindow(); }
    return;
  }
  writeRun({ background, startedAt: new Date().toISOString(), child: null });
  const beat = setInterval(() => writeRun(), 30_000);
  let child = null; let ending = false; let crashes = 0;
  const end = (signal) => { ending = true; try { child?.kill(signal); } catch { /* 끝남 */ } if (!child) { clearRun(); process.exit(0); } };
  // 창에서 Ctrl+C를 누르면 자식도 같은 신호를 받는다. 자식이 인사하고 끝나기를 기다린다.
  process.on("SIGINT", () => { ending = true; });
  process.on("SIGTERM", () => end("SIGTERM"));
  process.on("SIGHUP", () => end("SIGHUP"));
  try {
    for (;;) {
      const startedAt = Date.now();
      const code = await new Promise((resolve) => {
        child = spawn(process.execPath, [binPath(), "start", "--child", ...argv.filter((a) => a !== "start")], { stdio: "inherit", windowsHide: true });
        writeRun({ child: child.pid });
        child.on("error", () => resolve(1));
        child.on("exit", (exitCode, signal) => resolve(signal ? 1 : exitCode ?? 1));
      });
      child = null;
      if (ending || code === 0) { process.exitCode = 0; return; }
      if (code === RESTART) { crashes = 0; continue; }
      if (!background) { process.exitCode = code; return; }
      // 뒤에서 도는 중: 오래 돌다 죽었으면 처음부터 센다
      crashes = Date.now() - startedAt > 10 * 60_000 ? 1 : crashes + 1;
      const waitMs = Math.min(5 * 60_000, 5000 * 2 ** Math.min(crashes - 1, 6));
      appendLog(`[${new Date().toLocaleTimeString()}] 멈췄어요(코드 ${code}). ${Math.round(waitMs / 1000)}초 뒤에 다시 켜요.`);
      writeStatus({ link: "reconnecting", version, background });
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (ending) return;
    }
  } finally { clearInterval(beat); clearRun(); }
}

function showRunning(run) {
  const st = readStatus();
  console.log(`${APP_NAME}이 이미 켜져 있어요${run.background ? " (뒤에서 돌고 있어요)" : ""}.`);
  console.log(`지금: ${LINK_TEXT[st?.link] ?? "확인 중"}${st?.state === "login" ? " · AI 로그인 필요" : st?.state === "updating" ? " · 업데이트 중" : ""}`);
  const tail = logTail(8);
  if (run.background && tail.length) console.log(`\n최근 기록 (${logPath()})\n${tail.map((l) => `  ${l}`).join("\n")}`);
  console.log("\n끄려면: dalgrak-helper stop · 컴퓨터를 켤 때 함께 켜지지 않게: dalgrak-helper autostart off");
}
const pauseIfWindow = async () => { if (interactive() && !dialogOn()) await askLine("Enter를 누르면 창이 닫혀요. ", { timeoutMs: 10 * 60_000 }); };

/** 뒤에서 도는 연결 앱을 끈다. 감시자와 자식을 함께 끈다(윈도우는 부모를 꺼도 자식이 남는다) */
function stopRunning() {
  const run = running({ self: -1 });
  if (!run) return false;
  for (const pid of [run.pid, run.child]) { if (pid && pid !== process.pid) { try { process.kill(pid, "SIGTERM"); } catch { /* 이미 꺼짐 */ } } }
  return true;
}

/** 함께 켜기를 켠 그 자리에서 뒤에서 켠다. 맥은 launchd에 올리고(바로 켜진다), 그 밖은 창 없는 프로세스를 띄운다 */
function startBackground(path) {
  if (running()) stopRunning();
  const commands = autostartCommands({ path }).on;
  if (commands.length) {
    let ok = true;
    commands.forEach(([cmd, ...args], i) => { const r = spawnSync(cmd, args, { stdio: "ignore" }); if (i === commands.length - 1 && r.status !== 0) ok = false; });
    return ok;
  }
  try {
    spawn(process.execPath, [binPath(), "start"], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, DALGRAK_BACKGROUND: "1" } }).unref();
    return true;
  } catch { return false; }
}

/** AI 로그인이 필요해졌을 때: 한 번 묻고, 좋다고 하면 Claude Code의 로그인 화면(브라우저)을 연다 */
let askingLogin = false;
async function askAiLogin(health, log) {
  if (askingLogin || health?.what !== "claude" || !interactive()) return;
  askingLogin = true;
  try {
    const answer = await askLine("Claude에 로그인돼 있지 않아요. 로그인 화면을 열까요? 브라우저에서 로그인하면 달그락에서 바로 대화할 수 있어요. (y/n) ", { timeoutMs: 24 * 60 * 60_000 });
    if (!isYes(answer)) {
      // Claude를 쓰지 않는 사람: ChatGPT 요금제로 이을 수 있다
      if (answer !== null && isYes(await askLine("그러면 ChatGPT 요금제로 연결할까요? 브라우저에서 로그인하고 'ChatGPT 요금제 사용'을 허용하면 돼요. (y/n) ", { timeoutMs: 60 * 60_000 }))) {
        try { await openai.login({ print: log }); log(openai.planEnabled() ? "ChatGPT에 연결됐어요." : "ChatGPT 요금제 사용이 허용되지 않았어요."); } catch (error) { log(error?.message ?? "ChatGPT에 연결하지 못했어요."); }
      }
      return;
    }
    log("Claude 로그인 화면을 열어요.");
    await claudeLogin({ stdio: background ? "ignore" : "inherit" });
    forgetClaude();
    log(claudeLoggedIn() ? "Claude에 로그인됐어요." : "아직 로그인되지 않았어요. 달그락 화면의 안내를 봐 주세요.");
  } finally { askingLogin = false; }
}

/** 잠깐 닿지 않는 것인가(기다리면 풀린다). 로그인이나 설정의 문제면 아니다 */
const notReachable = (error) => error instanceof TypeError && /fetch failed|network|terminated/i.test(error.message) || ["TimeoutError", "AbortError"].includes(error?.name) || error?.code === "mcp_error" || /^http_5/.test(error?.code ?? "");

/** 다시 로그인한다. 자리를 비워 시간이 지났으면 끄지 않고, 사람이 돌아와 Enter를 누를 때까지 기다린다 */
async function loginAgain() {
  for (;;) {
    try { return await ensureLogins(); }
    catch (error) {
      // 인터넷이 아직 없으면(컴퓨터를 막 켰을 때) 조금 뒤에 다시 한다
      if (notReachable(error)) { await new Promise((resolve) => setTimeout(resolve, 15_000)); continue; }
      say(error?.message ?? "로그인하지 못했어요.");
      // 뒤에서 도는 중에는 끄지 않는다(꺼지면 다시 켜지면서 브라우저 창이 자꾸 열린다). 물을 수 있으면 묻고, 없으면 한 시간 뒤에 다시 한다.
      if (!interactive()) { if (!background) throw error; await new Promise((resolve) => setTimeout(resolve, 60 * 60_000)); continue; }
      const answer = await askLine(background ? "달그락 대장간에 로그인해야 해요. 확인을 누르면 브라우저가 열려요." : "준비되면 Enter를 눌러 다시 로그인해요. ", { timeoutMs: 24 * 60 * 60_000 });
      if (answer === null && !background) throw error;
    }
  }
}

main().catch((error) => { console.error(error?.message ?? "알 수 없는 오류가 났어요."); process.exitCode = 1; });
