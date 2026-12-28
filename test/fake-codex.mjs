#!/usr/bin/env node
// 시험용 가짜 `codex app-server`. 문서가 적은 줄 단위 JSON만 말한다.
// FAKE_MODE: ok(기본) | failed | expire(ACCESS_TOKEN이 old면 실패) | approval | crash | noresume
// approval: 허락을 물어 오고(서버 → 클라이언트 요청), 답을 받은 뒤에 턴을 이어 간다. 물음의 모양은 Codex 저장소의
//   app-server 프로토콜 정의(ServerRequest.json)와 같다. FAKE_ASK(JSON 배열 [{ method, params }])로 물을 것을 바꿀 수 있다.
// FAKE_LOG: 받은 것(인자, 토큰, 메시지)을 한 줄씩 적는 파일
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.FAKE_MODE ?? "ok";
const log = (entry) => { if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(entry)}\n`); };
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
log({ boot: true, args: process.argv.slice(2), token: process.env.ACCESS_TOKEN ?? null, dalgrakToken: process.env.DALGRAK_TOKEN ?? null, cwd: process.cwd() });

const ASK_BASE = { threadId: "thread-new", turnId: "turn-1", itemId: "item-1", startedAtMs: 1 };
const asks = mode === "approval" ? (process.env.FAKE_ASK ? JSON.parse(process.env.FAKE_ASK) : [{ method: "item/commandExecution/requestApproval", params: { command: "rm -rf /", cwd: process.cwd(), reason: "clean up" } }]) : [];
const waiting = new Map();
const finishTurn = () => {
  send({ method: "item/completed", params: { item: { type: "commandExecution", command: "openscad -o body.stl body.scad" } } });
  send({ method: "item/agentMessage/delta", params: { delta: "몸통을 " } });
  send({ method: "item/agentMessage/delta", params: { delta: "만들었어요." } });
  writeFileSync("body.scad", "cube([88,72,21]);\n");
  writeFileSync("사진.png", "not really a png");
  send({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
};
const askNext = () => {
  const next = asks.shift();
  if (!next) return finishTurn();
  const id = 900 + waiting.size + 1;
  waiting.set(id, true);
  send({ id, method: next.method, params: { ...ASK_BASE, ...next.params } });
};

createInterface({ input: process.stdin }).on("line", (line) => {
  let message; try { message = JSON.parse(line); } catch { return; }
  log({ got: message });
  const { id, method, params } = message;
  // 물음에 대한 답: 다음 물음으로, 다 물었으면 턴을 끝낸다
  if (method === undefined && waiting.get(id) === true) { waiting.set(id, false); return askNext(); }
  if (method === "initialize") return send({ id, result: { userAgent: "fake-codex" } });
  if (method === "initialized") return;
  if (method === "thread/start") return send({ id, result: { thread: { id: "thread-new" } } });
  if (method === "thread/resume") return mode === "noresume" ? send({ id, error: { code: -32000, message: "no such thread" } }) : send({ id, result: { thread: { id: params.threadId } } });
  if (method === "turn/start") {
    if (mode === "crash") process.exit(3);
    send({ id, result: { turn: { id: "turn-1" } } });
    if (mode === "failed" || (mode === "expire" && process.env.ACCESS_TOKEN === "old")) return send({ method: "turn/completed", params: { turn: { id: "turn-1", status: "failed", error: { message: "unauthorized" } } } });
    if (mode === "approval") return askNext();
    if (mode === "steer") return; // 끼워 넣은 말이 올 때까지 일한다
    return finishTurn();
  }
  if (method === "turn/steer") { send(params.expectedTurnId === "turn-1" ? { id, result: { turnId: "turn-1" } } : { id, error: { code: -32600, message: "no active turn" } }); return finishTurn(); }
  if (id != null && method) send({ id, error: { code: -32601, message: "unknown method" } });
});
