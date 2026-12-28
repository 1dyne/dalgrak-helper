// 대화 고리(relay.mjs)와 컴파일 고리(compile.mjs), 작업대(bench.mjs)가 함께 아는 것.
// 세 곳이 서로를 부르지 않고도 "이 컴퓨터가 누구인지", "서버가 무엇을 받는지", "지금 보드 포트를 비켜야 하는지"를 안다.

/** device = 대화 인사에 싣는 이름표, features = 서버가 받을 수 있다고 알려 준 것. 첫 인사 전에는 비어 있다 */
export const session = { device: null, features: [] };

// ── 보드 포트 비키기 ─────────────────────────────────────────────────────────
// 시리얼 포트는 한 번에 한 곳만 열 수 있다. 화면에서 '올리기'를 누르면 서버가 알려 주고,
// 그동안 작업대는 읽던 것을 멈추고 새로 열지 않는다.

let until = 0;
const watchers = new Set();
export function yieldPort(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return;
  until = Math.max(until, now + Math.min(ms, 5 * 60_000));
  for (const stop of [...watchers]) stop();
}
export const portBusyFor = (now = Date.now()) => Math.max(0, until - now);
/** 비켜야 할 때 부를 것을 걸어 둔다. 돌려주는 함수로 푼다 */
export function onYield(stop) { watchers.add(stop); return () => watchers.delete(stop); }
export function resetPort() { until = 0; watchers.clear(); }
