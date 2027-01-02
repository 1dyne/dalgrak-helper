// 진짜 윈도우(CI)에서만 돌린다. 이름이 .test.mjs가 아니라 npm test에는 들지 않는다.
// 화면에서 Claude를 골랐을 때의 길: 공식 설치 → 깔린 것을 찾기 → 로그인 안 됨으로 보기 → 창 없이 로그인 명령 열기 → 거두기.
import { claudeAvailable, claudeLoggedIn, claudeLogin, forgetClaude } from "../src/claude-code.mjs";
import { installClaude } from "../src/ai-login.mjs";

const must = (ok, what) => { console.log(`${ok ? "ok" : "not ok"} - ${what}`); if (!ok) process.exit(1); };
console.log("처음:", claudeAvailable() ? "이미 있음" : "없음");
if (!claudeAvailable()) { const started = Date.now(); console.log("설치 결과:", await installClaude(), `${Math.round((Date.now() - started) / 1000)}초`); forgetClaude(); }
must(claudeAvailable(), "PATH를 새로 읽지 않아도 깔린 Claude Code를 찾는다");
must(claudeLoggedIn() === false, "로그인 안 됨으로 읽는다");
const cancel = new AbortController(); const started = Date.now();
const going = claudeLogin({ stdio: "ignore", signal: cancel.signal });
const early = await Promise.race([going.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 12_000))]);
must(!early, "창과 입력이 없어도 로그인 명령이 기다린다");
cancel.abort(); await going; must(Date.now() - started < 30_000, "거두면 끝난다");
process.exit(0);
