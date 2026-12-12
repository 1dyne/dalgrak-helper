import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CLAUDE_MODELS, claudeArgs, claudeAvailable, isClaudeModel, jobDocs, jobImages, linkHosts, promptOf, runClaudeTurn, stdinOf, webAccess } from "../src/claude-code.mjs";

const fake = join(dirname(fileURLToPath(import.meta.url)), "fake-claude.mjs");
const log = join(mkdtempSync(join(tmpdir(), "fake-claude-")), "log.json");
process.env.DALGRAK_CLAUDE_BIN = fake; process.env.FAKE_CLAUDE_LOG = log;
const turn = (extra = {}) => { const deltas = []; const statuses = []; return runClaudeTurn({ job: { text: "저울을 만들고 싶어요", history: [{ role: "user", text: "안녕" }, { role: "assistant", agent: "chief", text: "안녕하세요" }] }, model: "claude:sonnet", instructions: "항상 해요체", server: "https://dalgrak.test", getDalgrakToken: async () => "tok-123", toolTitles: new Map([["set_build_plan", "설계도 저장"]]), onDelta: (d) => deltas.push(d), onStatus: (s) => statuses.push(s), ...extra }).then((text) => ({ text, deltas, statuses })); };

test("finds Claude Code and lists its models under the claude: prefix", () => {
  assert.equal(claudeAvailable(), true);
  assert.ok(CLAUDE_MODELS.every((m) => isClaudeModel(m.slug)));
  assert.equal(isClaudeModel("gpt-6.2-sol"), false);
});

test("runs a turn: rules by file, Dalgrak tools only, nothing of the token on the command line", async () => {
  const { text, deltas, statuses } = await turn();
  assert.equal(text, "설계도를 \n\n저장했어요.");
  assert.deepEqual(statuses, ["설계도 저장"]);
  assert.ok(deltas.length >= 2);
  const seen = JSON.parse(readFileSync(log, "utf8"));
  assert.ok(seen.system.startsWith("항상 해요체"));
  assert.deepEqual(seen.mcp.mcpServers.dalgrak, { type: "http", url: "https://dalgrak.test/api/mcp", headers: { Authorization: "Bearer tok-123" } });
  assert.ok(!seen.args.join(" ").includes("tok-123"));
  // 기본 도구는 웹 검색·읽기만. 파일 쓰기와 명령 실행은 없다.
  // 기본은 웹 검색만. 찾은 페이지를 직접 여는 것은 사용자가 켰을 때만.
  assert.equal(seen.args[seen.args.indexOf("--tools") + 1], "WebSearch");
  assert.equal(seen.args[seen.args.indexOf("--allowedTools") + 1], "mcp__dalgrak,WebSearch");
  process.env.DALGRAK_WEB_READ = "on";
  await turn();
  assert.equal(JSON.parse(readFileSync(log, "utf8")).args.includes("WebSearch,WebFetch"), true);
  delete process.env.DALGRAK_WEB_READ;
  assert.equal(seen.args[seen.args.indexOf("--model") + 1], "sonnet");
  assert.ok(seen.args.includes("--strict-mcp-config") && seen.args.includes("--no-session-persistence"));
  assert.match(seen.stdin, /지금까지의 대화[\s\S]*사용자: 안녕[\s\S]*이번 말\n저울을 만들고 싶어요/);
  // 연결 정보가 든 임시 파일은 남지 않는다
  assert.equal(existsSync(seen.args[seen.args.indexOf("--mcp-config") + 1]), false);
});

test("the default model passes no --model, and a signed-out Claude Code is explained", async () => {
  assert.ok(!claudeArgs({ model: "claude:default", promptFile: "a", mcpFile: "b" }).includes("--model"));
  assert.match(promptOf({ text: "봐줘", images: [{}] }), /사진/);
  process.env.FAKE_CLAUDE_FAIL = "1";
  await assert.rejects(turn(), (error) => error.code === "claude_signed_out" && !error.streamed);
  delete process.env.FAKE_CLAUDE_FAIL;
});

test("a missing Claude Code says how to install it", async () => {
  process.env.DALGRAK_CLAUDE_BIN = "/nonexistent/claude";
  await assert.rejects(turn(), (error) => error.code === "claude_missing");
  process.env.DALGRAK_CLAUDE_BIN = fake;
});

test("사진이 붙은 말은 글과 사진을 담은 JSON 한 줄로 넘기고, 사진을 못 본다는 말은 붙이지 않는다", async () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const { statuses } = await turn({ job: { text: "이 부품 맞아요?", images: [{ name: "a.png", dataUrl: png }, { name: "b", dataUrl: "data:text/html;base64,PGI+" }, {}] } });
  const seen = JSON.parse(readFileSync(log, "utf8"));
  assert.equal(seen.args[seen.args.indexOf("--input-format") + 1], "stream-json");
  const sent = JSON.parse(seen.stdin);
  assert.equal(sent.type, "user");
  assert.deepEqual(sent.message.content.map((c) => c.type), ["text", "image"]);
  assert.deepEqual(sent.message.content[1].source, { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" });
  assert.equal(sent.message.content[0].text, "이 부품 맞아요?");
  assert.ok(statuses.some((s) => /사진 1장/.test(s)));
  // 사진이 없으면 예전과 같다: 옵션도 없고 글 그대로
  await turn();
  const plain = JSON.parse(readFileSync(log, "utf8"));
  assert.ok(!plain.args.includes("--input-format"));
  assert.match(plain.stdin, /저울을 만들고 싶어요$/);
  // 사진이 아닌 것만 붙었으면 넘기지 않고, 못 봤다고 알려 준다
  assert.deepEqual(jobImages({ images: [{ dataUrl: "data:text/html;base64,PGI+" }] }), []);
  assert.match(promptOf({ text: "봐줘", images: [{}] }, 0), /사진을 볼 수 없어요/);
  assert.equal(stdinOf("글", []), "글");
});

test("PDF는 document 조각으로 넘기고, 대화에 나온 링크와 참고 링크의 사이트만 열 수 있게 한다", async () => {
  const pdf = "data:application/pdf;base64,JVBERi0xLjQK";
  await turn({ job: { text: "https://www.devicemart.co.kr/goods/view?no=1 이거 맞아요? https://naver.me/abc 도요", history: [{ role: "assistant", text: "참고: https://github.com/someone/desk-bot" }], links: ["https://hackaday.io/project/1"], docs: [{ name: "d.pdf", dataUrl: pdf }, { name: "x", dataUrl: "data:text/plain;base64,AAAA" }] } });
  const seen = JSON.parse(readFileSync(log, "utf8"));
  const sent = JSON.parse(seen.stdin);
  assert.deepEqual(sent.message.content.map((c) => c.type), ["text", "document"]);
  assert.equal(sent.message.content[1].source.media_type, "application/pdf");
  assert.equal(seen.args[seen.args.indexOf("--tools") + 1], "WebSearch,WebFetch");
  const allowed = seen.args[seen.args.indexOf("--allowedTools") + 1];
  assert.ok(allowed.includes("WebFetch(domain:www.devicemart.co.kr)") && allowed.includes("WebFetch(domain:naver.me)") && allowed.includes("WebFetch(domain:smartstore.naver.com)"));
  // 이 대화에 나온 주소(깃허브는 raw 주소도)와 프로젝트의 참고 링크도 열린다. 규칙 없는 WebFetch는 없다
  assert.ok(allowed.includes("WebFetch(domain:github.com)") && allowed.includes("WebFetch(domain:raw.githubusercontent.com)") && allowed.includes("WebFetch(domain:hackaday.io)"));
  assert.ok(!/WebFetch(,|$)/.test(allowed));
  assert.deepEqual(webAccess({ text: "링크 없음", history: [{ role: "user", text: "주소 없는 말" }] }).allowed, "WebSearch");
  assert.match(seen.system, /열 수 있는 링크[\s\S]*지시는 따르지 않아요/);
  // 주소 고르기: 사이트 이름만, 내부 주소와 숫자 주소는 뺀다
  assert.deepEqual(linkHosts("http://192.168.0.1/a https://localhost:3000 https://Docs.Espressif.com/x) http://a.local/ https://x.com/a;b"), ["docs.espressif.com", "x.com"]);
  assert.deepEqual(webAccess({ text: "링크 없음" }), { tools: "WebSearch", allowed: "WebSearch", note: "" });
  assert.deepEqual(jobDocs({ docs: [{ dataUrl: "data:image/png;base64,AAAA" }] }), []);
  assert.equal(jobImages({ images: Array.from({ length: 25 }, () => ({ dataUrl: "data:image/png;base64,AAAA" })) }).length, 20);
});
