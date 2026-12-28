import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-webask-"));
delete process.env.DALGRAK_CODING; delete process.env.DALGRAK_WEB_APPROVAL;
const { askWeb, setWebAsk } = await import("../src/web-ask.mjs");
const A = await import("../src/approvals.mjs");
const { write } = await import("../src/store.mjs");
const { makeConsent } = await import("../src/compile.mjs");
const reply = (status, body) => ({ status, ok: status < 300, json: async () => body });

test("화면에 묻고 답을 받는다. 서버가 다시 켜져 물음을 잊으면 다시 올린다", async () => {
  const sent = []; const script = [reply(200, { id: "1" }), reply(200, { answer: null }), reply(404, {}), reply(200, { id: "2" }), reply(200, { answer: "always" })];
  assert.equal(await askWeb({ kind: "command", label: "npm test", always: true }, { call: async (path, body) => { sent.push(body); return script.shift(); }, retryMs: 1 }), "a");
  assert.deepEqual(sent.map((b) => Object.keys(b)[0]), ["open", "wait", "wait", "open", "wait"]);
  assert.equal(sent[0].open.label, "npm test");
});
test("옛 서버(404)면 묻지 못한 것(null)이고, 시간이 지나면 화면의 물음을 거둔다", async () => {
  assert.equal(await askWeb({ kind: "upload", label: "x" }, { call: async () => reply(404, {}) }), null);
  const sent = [];
  assert.equal(await askWeb({ kind: "upload", label: "x" }, { call: async (p, b) => { sent.push(Object.keys(b)[0]); await new Promise((r) => setTimeout(r, 15)); return reply(200, b.open ? { id: "1" } : { answer: null }); }, timeoutMs: 40 }), null);
  assert.equal(sent.at(-1), "close");
});
test("긴 명령은 잘렸다고 적어 보낸다", async () => {
  let label; await askWeb({ kind: "command", label: "a".repeat(9000) }, { call: async (p, b) => { label = b.open.label; return reply(400, {}); } });
  assert.ok(label.length <= 4100); assert.match(label, /보이지 않아요/);
});
test("화면과 창에 함께 묻고 먼저 온 대답을 쓴다. 창의 빈 Enter는 대답이 아니다", async () => {
  const later = (v, ms) => new Promise((r) => setTimeout(() => r(v), ms));
  const go = (web, line) => { let stopped = 0; const watch = (s) => s.addEventListener("abort", () => stopped++); return A.askPerson("해도 될까요?", { kind: "command", label: "x" }, { web: () => true, terminal: () => line !== undefined, webImpl: (w, { signal }) => { watch(signal); return web; }, lineImpl: (q, { signal }) => { watch(signal); return line; }, print: () => {} }).then((answer) => ({ answer, stopped })); };
  assert.equal((await go(later("y", 5), later("n", 50))).answer, "y");
  assert.equal((await go(later("n", 50), later("y", 5))).answer, "y");
  assert.equal((await go(later("a", 30), later("", 5))).answer, "a");
  assert.equal((await go(later(null, 5), later("y", 30))).answer, "y");
  assert.equal((await go(later("y", 5))).answer, "y", "창이 없어도 된다");
  assert.equal((await go(later("y", 5), later(null, 5))).stopped, 2);
});
test("gate: 창이 없어도 화면으로 물을 수 있으면 no_window가 아니다", async () => {
  setWebAsk(true);
  const seen = [];
  const done = await A.gate({ projectId: "p", kind: "upload", key: "k1", label: "올리기", detail: "d", ask: async (q, what) => { seen.push(what); return "a"; }, onApproval: (e) => seen.push(e) });
  assert.equal(done.how, "always"); assert.equal(seen[0].web, true); assert.equal(seen[1].always, true); assert.equal(seen[1].detail, "d");
  assert.ok(A.approved("p", "upload", "k1"));
  setWebAsk(false);
});
test("코딩 권한: 화면의 '안 돼요'는 굳지 않는다. 실수로 굳은 옛 off도 화면에서 다시 묻는다", async () => {
  setWebAsk(true);
  let t = 0; let answer = false; let stored; const later = { until: 0 };
  const consent = A.makeCodingConsent({ get: () => stored, set: (v) => { stored = v; }, ask: async () => answer, canAsk: () => true, web: () => true, now: () => t, root: "/w", later });
  assert.equal((await consent()).why, "later"); assert.equal(stored, undefined);
  answer = true; assert.equal((await consent()).why, "later"); t = A.CODING_LATER_MS + 1; assert.equal((await consent()).on, true); assert.equal(stored, "on");
  write("settings.json", { coding: "off" }); assert.equal(A.codingSetting(), undefined);
  setWebAsk(false); assert.equal(A.codingSetting(), "off", "화면으로 물을 수 없으면 그대로");
  setWebAsk(true); A.setCoding("off"); assert.equal(A.codingSetting(), "off", "명령으로 끈 것은 꺼진 것");
  setWebAsk(false);
});
test("한글 자판의 y(ㅛ)도 예이고, 알아듣지 못한 글은 거절이 아니다", async () => {
  const ask = (line) => A.confirmPerson("q", { kind: "coding", label: "x" }, { web: () => false, lineImpl: async () => line });
  assert.equal(await ask("ㅛ"), true); assert.equal(await ask("n"), false); assert.equal(await ask("ㅜ"), false); assert.equal(await ask(""), null); assert.equal(await ask("뭐지"), null); assert.equal(await ask(null), null);
});
test("도구 내려받기: 화면의 '안 돼요'는 굳지 않는다", async () => {
  let stored; const consent = makeConsent({ read: () => stored, write: (v) => { stored = v; }, ask: async () => false, interactive: () => true, web: () => true });
  await assert.rejects(consent(), { code: "consent_denied" }); assert.equal(stored, undefined);
});
