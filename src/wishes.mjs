import { CODING_DETAIL, CODING_QUESTION, clearCodingLater, codingSetting, confirmPerson, setCoding } from "./approvals.mjs";
import { webAskOn } from "./web-ask.mjs";
import { workRoot } from "./workspace.mjs";

// 사람이 달그락 화면에서 누른 부탁. 비개발자가 터미널을 열지 않고도 이 앱의 설정을 바꾸게 한다.
//
//   - 부탁은 로그인한 본인의 브라우저에서만 온다(서버가 가린다. 이 앱의 증표나 AI의 도구로는 올릴 수 없다).
//   - 부탁은 정해진 이름 몇 가지뿐이다. 명령이나 경로를 싣지 않으므로, 서버가 잘못돼도 여기 적힌 일보다 더 시킬 수 없다.
//   - 이 컴퓨터에서 할 수 있는 일을 넓히는 것(코딩 권한)은 부탁만으로 켜지 않는다. 처음 물을 때와 같은 확인(화면의 허락 카드,
//     이 앱의 창)을 한 번 더 거친다. DALGRAK_WEB_APPROVAL=off면 이 앱의 창에서만 묻는다.
//   - 좁히는 것(코딩 권한 끄기, 함께 켜기 끄기, 앱 끄기)은 바로 한다.

export const WISHES = ["coding_on", "coding_off", "autostart_on", "autostart_off", "login_claude", "login_chatgpt", "stop"];
export const AUTOSTART_QUESTION = "이 컴퓨터를 켤 때 달그락 연결 앱도 창 없이 함께 켤까요? 여럿이 쓰는 컴퓨터라면 켜지 않는 게 좋아요. (y/n) ";

/**
 * @param {object} deps 실제로 하는 일들. 테스트에서는 가짜를 넣는다
 * @returns {(wish: { id: string, kind: string }) => Promise<string>} 무엇을 했는지 한 단어
 */
export function makeWishes({ log = () => {}, ask = confirmPerson, web = webAskOn, root = workRoot(), coding = codingSetting, putCoding = setCoding, autostart, loginClaude, loginChatgpt, stop }) {
  const doing = new Set();
  const run = {
    async coding_on() {
      if (coding() === "on") return "already";
      const answer = await ask(CODING_QUESTION(root), { kind: "coding", label: "이 컴퓨터에서 코드를 만들고 돌리기", detail: CODING_DETAIL(root) });
      if (answer !== true) { log(answer === null ? "코딩 권한을 물었는데 대답이 없었어요." : "코딩 권한을 켜지 않았어요."); return "refused"; }
      putCoding("on"); clearCodingLater(); log("코딩 권한을 켰어요."); return "on";
    },
    async coding_off() { putCoding("off"); log("코딩 권한을 껐어요."); return "off"; },
    async autostart_on() {
      // 화면에서 누른 것이 곧 본인의 대답이다. 화면 허락을 꺼 둔 사람에게만 이 앱의 창에서 묻는다.
      if (!web() && (await ask(AUTOSTART_QUESTION, { kind: "other", label: "컴퓨터를 켤 때 함께 켜기" })) !== true) return "refused";
      autostart(true); log("컴퓨터를 켤 때 함께 켜지게 했어요."); return "on";
    },
    async autostart_off() { autostart(false); log("컴퓨터를 켤 때 함께 켜지지 않게 했어요."); return "off"; },
    // Claude Code가 없으면 공식 설치부터 한다(ai-login.mjs)
    async login_claude() { return (await loginClaude()) ?? "opened"; },
    async login_chatgpt() { return (await loginChatgpt()) ?? "opened"; },
    async stop() { log("달그락 화면에서 껐어요."); await stop(); return "stopped"; }
  };
  return async (wish) => {
    if (!WISHES.includes(wish?.kind)) { log("달그락 화면에서 온 부탁을 이 버전은 알지 못해요."); return "unknown"; }
    // 로그인은 다시 누르면 새로 연다: 브라우저 창을 닫아 버렸을 수 있다
    if (/^login_/.test(wish.kind)) return run[wish.kind]();
    if (doing.has(wish.kind)) return "busy"; // 같은 단추를 여러 번 눌러도 한 번만 묻는다
    doing.add(wish.kind);
    try { return await run[wish.kind](); } finally { doing.delete(wish.kind); }
  };
}
