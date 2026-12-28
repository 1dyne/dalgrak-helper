import { join } from "node:path";
import { canAskPerson, confirmPerson } from "./approvals.mjs";
import { webAskOn } from "./web-ask.mjs";
import * as dalgrak from "./dalgrak.mjs";
import { configDir, read, write } from "./store.mjs";
import { compileLoop, makeConsent, realDeps } from "./compile.mjs";
import { pickToolHome } from "./toolhome.mjs";

// 컴파일 고리를 연결 앱의 진짜 부품(달그락 로그인, 설정 파일, 터미널 질문)에 잇는다.
// 컴파일 자체는 compile.mjs에 있다.

/** "on" = 도구 내려받기 허락함, "off" = 쓰지 않음, undefined = 아직 묻지 않음 */
export const compileSetting = () => read("settings.json")?.compile;
const setCompile = (value) => write("settings.json", { ...(read("settings.json") ?? {}), compile: value });

/** 이 앱 전용 arduino 폴더. 도구·보드 지원 파일·설정이 모두 여기에만 있다. 윈도에서 경로에 한글이 들면 짧은 영문 자리로 바꾼다(toolhome.mjs) */
let home = null;
export function arduinoDir() {
  const base = join(configDir(), "arduino");
  if (home?.base !== base) home = { base, dir: pickToolHome({ base, read: () => read("settings.json")?.toolHome, remember: (toolHome) => write("settings.json", { ...(read("settings.json") ?? {}), toolHome }) }) };
  return home.dir;
}

/** 서버에 보내는 함수. 연결 앱의 달그락 OAuth 토큰을 그대로 쓴다 */
const api = {
  post: (path, body, { signal } = {}) => dalgrak.call(path, body, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000) })
};

/** 이 앱의 진짜 컴파일 부품: 도구 내려받기 동의(처음 한 번 묻고 기억), 이 앱 전용 arduino 폴더. 코드 작업의 bench도 같은 것을 쓴다 */
export function compileDeps({ log = () => {} } = {}) {
  // 터미널 질문은 approvals.mjs의 한 줄 서기를 쓴다(코딩 확인과 겹쳐 묻지 않게).
  const consent = makeConsent({ read: compileSetting, write: setCompile, interactive: canAskPerson, web: webAskOn, ask: (question) => confirmPerson(question, { kind: "library", label: "펌웨어 만들기 도구 내려받기", detail: "Arduino 공식 도구(약 20MB)와 보드 지원 파일(ESP32는 1GB 넘게)을 이 앱의 폴더에만 받아요. 처음 한 번만 물어요." }) });
  return { ...realDeps({ arduinoDir: arduinoDir(), consent, log }), disabled: () => compileSetting() === "off" };
}

let busy = false;
/** 지금 펌웨어를 만드는 중인가. 그동안에는 새 버전으로 바꾸지 않는다 */
export const compiling = () => busy;

/** 컴파일 고리를 시작한다. 끝나면(신호가 오면) 풀리는 Promise를 돌려준다 */
export function startCompiling({ log, signal }) {
  return compileLoop(api, compileDeps({ log }), { signal, log, onBusy: (value) => { busy = value; } }).catch((error) => log(`펌웨어 만들기를 멈췄어요: ${error?.message ?? error}`));
}
