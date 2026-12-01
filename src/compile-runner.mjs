import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import * as dalgrak from "./dalgrak.mjs";
import { configDir, read, write } from "./store.mjs";
import { compileLoop, makeConsent, realDeps } from "./compile.mjs";

// 컴파일 고리를 연결 앱의 진짜 부품(달그락 로그인, 설정 파일, 터미널 질문)에 잇는다.
// 컴파일 자체는 compile.mjs에 있다.

/** "on" = 도구 내려받기 허락함, "off" = 쓰지 않음, undefined = 아직 묻지 않음 */
export const compileSetting = () => read("settings.json")?.compile;
const setCompile = (value) => write("settings.json", { ...(read("settings.json") ?? {}), compile: value });

/** 이 앱 전용 arduino 폴더. 도구·보드 지원 파일·설정이 모두 여기에만 있다 */
export const arduinoDir = () => join(configDir(), "arduino");

/** 터미널에 한 번 묻는다. 5분 안에 대답이 없으면 null */
async function askInTerminal(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => { rl.close(); process.emit("SIGINT"); });
  const timer = AbortSignal.timeout(5 * 60_000);
  try {
    const answer = await rl.question(`\n${question}`, { signal: timer });
    return /^\s*(y|yes|네|예|응|ㅇ)\s*$/i.test(answer);
  } catch { return null; }
  finally { rl.close(); }
}

/** 서버에 보내는 함수. 연결 앱의 달그락 OAuth 토큰을 그대로 쓴다 */
const api = {
  post: (path, body, { signal } = {}) => dalgrak.call(path, body, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000) })
};

/** 컴파일 고리를 시작한다. 끝나면(신호가 오면) 풀리는 Promise를 돌려준다 */
export function startCompiling({ log, signal }) {
  const consent = makeConsent({
    read: compileSetting,
    write: setCompile,
    ask: askInTerminal,
    interactive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY)
  });
  const deps = { ...realDeps({ arduinoDir: arduinoDir(), consent, log }), disabled: () => compileSetting() === "off" };
  return compileLoop(api, deps, { signal, log }).catch((error) => log(`펌웨어 만들기를 멈췄어요: ${error?.message ?? error}`));
}
