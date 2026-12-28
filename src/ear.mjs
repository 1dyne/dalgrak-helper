// 일하는 도중에 사람이 그 달그락의 채팅에 직접 한 말을 받는 귀.
//
// 서버가 인사의 답에 실어 보낸 말을 모아 두고, 엔진(Claude Code·Codex·일반)이 제 방식으로 가져가 AI에게 건넨다.
// AI가 실제로 읽었을 때만 heard로 알린다. 읽지 못하고 턴이 끝난 말은 서버가 다음 턴으로 다시 보낸다: 사람의 말이 사라지지 않는다.

export function createEar() {
  const known = new Set(); const heard = new Set(); let waiting = []; let sink = null; let onHeard = () => {};
  return {
    /** 같은 말이 두 번 와도 한 번만 받는다 */
    push(say) {
      if (!say || typeof say.id !== "string" || typeof say.text !== "string" || known.has(say.id)) return;
      known.add(say.id); waiting.push(say); sink?.();
    },
    size: () => waiting.length,
    take() { const list = waiting; waiting = []; return list; },
    /** 건넸지만 읽지 못한 말을 되돌린다 (엔진을 다시 켤 때) */
    back(list) { waiting = [...list.filter((say) => !heard.has(say.id)), ...waiting]; },
    heard(id) { if (heard.has(id)) return; heard.add(id); onHeard(id); },
    /** AI가 읽었을 때 부를 곳 */
    told(fn) { onHeard = fn; },
    /** 말이 올 때마다 부른다. 돌려준 함수를 부르면 그만 듣는다 */
    listen(fn) { sink = fn; if (waiting.length) fn(); return () => { if (sink === fn) sink = null; }; }
  };
}
