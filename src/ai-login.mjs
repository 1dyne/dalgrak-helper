import { spawn } from "node:child_process";
import { claudeAvailable, claudeLoggedIn, claudeLogin, forgetClaude } from "./claude-code.mjs";
import * as openai from "./openai-auth.mjs";
import { encoded } from "./launchers.mjs";

// 사람이 달그락 화면의 마법사에서 고른 AI(Claude·ChatGPT)를 이 컴퓨터에 연결한다.
//
//   - Claude: 이 컴퓨터에 Claude Code가 없으면 Anthropic의 공식 설치 스크립트로 받고, 이어서 Claude Code의 로그인 화면을 연다.
//   - ChatGPT: OpenAI의 로그인 화면을 연다.
//
// 무엇을 설치할지는 여기 적힌 것 하나뿐이다. 달그락 서버나 AI가 주소나 명령을 정하지 못한다.
// 브라우저 창을 닫아 버린 사람이 단추를 다시 누르면, 기다리던 것을 거두고 새로 연다(예전에는 몇 분 동안 아무 일도 없었다).

const WIN_INSTALL = "$ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression";
/** Claude Code의 공식 설치. 관리자 권한을 쓰지 않는다. 순수 함수(테스트한다) */
export const claudeInstallCommand = (platform = process.platform) => platform === "win32"
  ? { command: "powershell", args: encoded(WIN_INSTALL) }
  : { command: "bash", args: ["-c", "curl -fsSL https://claude.ai/install.sh | bash"] };

/** 공식 설치를 돌린다. 됐는지는 끝난 뒤 claude가 있는지로 본다 */
export function installClaude({ spawnImpl = spawn, platform = process.platform, timeoutMs = 15 * 60_000 } = {}) {
  return new Promise((resolve) => {
    try {
      const { command, args } = claudeInstallCommand(platform);
      const child = spawnImpl(command, args, { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(() => { try { child.kill(); } catch { /* 끝남 */ } }, timeoutMs);
      child.on("error", () => { clearTimeout(timer); resolve(false); });
      child.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
    } catch { resolve(false); }
  });
}

/**
 * @returns {{ claude: () => Promise<string>, chatgpt: () => Promise<string>, progress: () => object }}
 *   progress: 지금 하는 중인 것. 이 컴퓨터의 상태(home.mjs)에 덧씌워 화면에 보인다. { claude: "installing" | "failed" }
 */
export function makeAiLogin({ log = () => {}, background = false, platform = process.platform, available = claudeAvailable, loggedIn = claudeLoggedIn, install = installClaude, login = claudeLogin, forget = forgetClaude, chatgptLogin = openai.login }) {
  const now = {}; // 하는 중인 로그인: { claude?, chatgpt? } → { cancel, done }
  let claude = null; let tries = 0;
  /** 앞에 열어 둔 것을 거두고 새로 연다 */
  const fresh = async (key, run) => {
    const before = now[key]; before?.cancel.abort(); await before?.done;
    const cancel = new AbortController();
    const mine = now[key] = { cancel, done: null };
    const work = run(cancel.signal);
    mine.done = work.then(() => {}, () => {});
    try { return await work; } finally { if (now[key] === mine) delete now[key]; }
  };
  return {
    progress: () => (claude ? { claude } : {}),
    async claude() {
      if (claude === "installing") return "busy";
      if (!available()) {
        claude = "installing"; log("Claude Code를 받고 있어요 (claude.ai 공식 설치). 몇 분 걸릴 수 있어요.");
        try { await install(); } catch { /* 아래에서 본다 */ }
        forget();
        if (!available()) { claude = "failed"; log("Claude Code를 받지 못했어요. 인터넷 연결을 확인하고 달그락 화면에서 다시 눌러 주세요."); return "failed"; }
        claude = null; log("Claude Code를 받았어요.");
      }
      claude = null;
      if (loggedIn() === true) { log("Claude에 이미 로그인돼 있어요."); return "already"; }
      return fresh("claude", async (signal) => {
        log("Claude 로그인 화면을 열어요. 브라우저에서 로그인해 주세요.");
        // 두 번째부터는 창을 보이게 연다: 브라우저가 돌아오지 못하고 코드를 보여 주면 그 창에 붙여넣을 수 있다
        await login({ stdio: background ? "ignore" : "inherit", signal, visible: background && platform === "win32" && ++tries > 1 });
        if (signal.aborted) return "again";
        forget(); return "opened";
      });
    },
    chatgpt: () => fresh("chatgpt", async (signal) => {
      log("ChatGPT 연결 화면을 열어요. 브라우저에서 허용해 주세요.");
      try { await chatgptLogin({ print: log, signal }); return "opened"; }
      catch (error) { if (signal.aborted) return "again"; throw error; }
    })
  };
}
