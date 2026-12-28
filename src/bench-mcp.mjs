import { createInterface } from "node:readline";
import { BENCH_TOOLS, OPEN_TOOL, PERMISSION_TOOL } from "./bench.mjs";
import { requestMailbox } from "./mailbox.mjs";

// Claude Code와 Codex가 띄우는 작은 도구 서버(MCP, 표준 입출력으로 한 줄에 JSON 하나씩).
// 스스로는 아무것도 실행하지 않고, 받은 요청을 우체통(mailbox.mjs)에 놓아 연결 앱 본체에 넘긴다.
// 실행: dalgrak-helper bench-mcp   (환경 변수 DALGRAK_BENCH_MAILBOX = 우체통 폴더)

export async function serveBenchMcp({ input = process.stdin, output = process.stdout, mailbox = process.env.DALGRAK_BENCH_MAILBOX, mode = process.env.DALGRAK_BENCH_MODE, version = "0" } = {}) {
  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  // open: 물음에 먼저 답하는 턴. 작업 폴더를 여는 도구 하나만 보여 준다
  const tools = (mode === "open" ? [OPEN_TOOL] : [...BENCH_TOOLS, PERMISSION_TOOL]).map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema }));
  const lines = createInterface({ input });
  const running = new Set();
  lines.on("line", (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message;
    if (id === undefined || id === null) return; // 알림에는 답하지 않는다
    if (method === "initialize") return send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "dalgrak-bench", version } } });
    if (method === "ping") return send({ id, result: {} });
    if (method === "tools/list") return send({ id, result: { tools } });
    if (method === "tools/call") {
      const name = params?.name;
      if (!tools.some((t) => t.name === name)) return send({ id, error: { code: -32602, message: `unknown tool: ${name}` } });
      if (!mailbox) return send({ id, result: { content: [{ type: "text", text: "연결 앱과 이어져 있지 않아요." }], isError: true } });
      // 오래 걸리는 일(보드 지원 파일 설치 등) 동안 진행 알림을 보내, 조용하다고 끊기지 않게 한다.
      const token = params?._meta?.progressToken;
      let ticks = 0;
      const work = requestMailbox(mailbox, name, params?.arguments ?? {}, { onWait: () => { if (token !== undefined) send({ method: "notifications/progress", params: { progressToken: token, progress: ++ticks } }); } })
        .then((result) => {
          // 권한 확인 도구는 글 한 덩어리(JSON)만 돌려줘야 한다(Claude Code 문서: --permission-prompt-tool의 답 모양).
          if (name === PERMISSION_TOOL.name) return send({ id, result: { content: [{ type: "text", text: JSON.stringify(result?.decision ?? { behavior: "deny", message: result?.text ?? "확인하지 못했어요." }) }] } });
          send({ id, result: { content: [{ type: "text", text: String(result?.text ?? "") }], isError: !result?.ok } });
        })
        .catch((error) => send({ id, result: { content: [{ type: "text", text: `연결 앱에 넘기지 못했어요: ${error?.message ?? error}` }], isError: true } }))
        .finally(() => running.delete(work));
      running.add(work);
      return;
    }
    send({ id, error: { code: -32601, message: `method not found: ${method}` } });
  });
  await new Promise((resolve) => lines.on("close", resolve));
  await Promise.race([Promise.allSettled([...running]), new Promise((resolve) => setTimeout(resolve, 1000))]);
}
