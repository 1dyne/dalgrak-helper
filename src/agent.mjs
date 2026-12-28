import { RESOURCE } from "./openai-auth.mjs";

// 한 번의 대화 턴. 사용자의 ChatGPT 요금제로 Responses API를 부르고, 모델이 달그락
// 도구를 부르면 달그락 서버에 그대로 전해 결과를 돌려준다. 설계 규칙과 검사는 전부
// 달그락 서버의 도구 안에 있고, 여기서는 말을 주고받는 일만 한다.
//
// 요금제 사용 경로의 제약(미리보기): store:false, stream:true 필수. 대화 상태를 서버에
// 두지 않으므로 필요한 맥락을 매번 input으로 보낸다. max_output_tokens·temperature 등은
// 보내지 않는다. 함수 도구는 네임스페이스로 묶는다.

const MAX_ROUNDS = 24;
export const USAGE_URL = "https://chatgpt.com/settings/usage";

export class TurnError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const FRIENDLY = {
  subscription_sharing_usage_limit_exceeded: `ChatGPT 요금제 사용 한도에 닿았어요. ChatGPT 설정의 사용량(${USAGE_URL})에서 한도를 확인해주세요.`,
  subscription_sharing_usage_unavailable: "지금은 ChatGPT 사용량을 확인할 수 없어요. 잠시 후 다시 보내주세요.",
  subscription_sharing_user_unavailable: "ChatGPT 계정 정보를 잠시 불러올 수 없어요. 잠시 후 다시 보내주세요.",
  subscription_sharing_user_not_eligible: "이 ChatGPT 계정이나 워크스페이스에서는 요금제 사용이 허용되지 않아요.",
  subscription_sharing_invalid_user: "ChatGPT 연결을 확인하지 못했어요. 연결 앱에서 다시 로그인해주세요.",
  claude_missing: "Claude Code가 설치돼 있지 않아요. 내 컴퓨터에 Claude Code를 설치하고 로그인한 뒤 다시 보내주세요.",
  signed_out: "ChatGPT 연결이 끊겼어요. 컴퓨터의 달그락 연결 앱에서 다시 로그인해주세요."
};
export const friendly = (code, fallback) => FRIENDLY[code] ?? fallback ?? "답변을 만들지 못했어요. 잠시 후 다시 보내주세요.";

/** 달그락 MCP 도구 목록을 Responses의 네임스페이스 하나로 묶는다. */
export function toNamespace(tools) {
  return {
    type: "namespace",
    name: "dalgrak",
    description: "달그락 대장간: 하드웨어 제작 프로젝트의 설계·회로·형태·조립 가이드·할 일을 기록하고 서버 검사를 받는 도구",
    tools: tools.map((tool) => ({ type: "function", name: tool.name, description: String(tool.description ?? "").slice(0, 4000), parameters: tool.inputSchema ?? { type: "object", properties: {} }, strict: false }))
  };
}

const ROOM_NAMES = { hwlead: "하드웨어", hw: "전자회로", sw: "소프트웨어", me: "기구설계", id: "제품 디자인" };

// 사람의 물음에는 먼저 답한다. 서버가 '지금 상황'을 함께 넘긴 일에만 붙인다(없으면 지금까지처럼 get_project로 시작한다).
// 도구를 줄이지 않는다: 답하는 데 필요하지 않은 읽기와 확인을 먼저 하지 않게 할 뿐이다.
const ANSWER_FIRST = [
  "사용자의 이번 말에 먼저 답한다. 이번 말 앞에 달그락 서버가 붙인 '지금 상황'(지금 단계, 그 단계의 부품·선, 뒤에서 하는 일)이 있다. 그것과 지난 대화로 답할 수 있으면 도구를 부르지 않고 바로 답한다. 이 규칙은 아래 안내의 'get_project로 시작한다'보다 먼저다.",
  "확인해야 정확해지는 답이면 지금 아는 쓸모 있는 부분을 먼저 말하고, 무엇을 확인하는지 한 줄로 알린 뒤 도구를 부른다. 설계를 바꾸거나 여기 없는 값이 필요하면 도구를 쓴다. get_project는 only로 필요한 자리만 읽는다.",
  "앞 턴에서 남은 일(컴파일 확인, 코드 고치기, 단계 검사)은 이번 말에서 시키지 않았으면 이어 하지 않는다. 남은 일은 카드로 둔다.",
  "맡긴 일이 어디까지 됐는지 물으면 '지금 상황'에 적힌 대로만 말한다. 적혀 있지 않은 진행을 지어내지 않는다. '방금 끝난 맡긴 일'이 있으면 답 끝에 무엇이 끝났고 사용자가 이제 무엇을 할 수 있는지 한 줄로 알린다."
];
/** 먼저 답한 뒤 작업 폴더를 열고 이어서 하는 부분. 사용자는 앞의 답을 이미 읽었고, 이 글은 그 답 바로 아래에 붙는다 */
const FOLLOW_UP = "이 턴은 새 답이 아니라 방금 한 답에 이어지는 뒷부분이다. 사용자는 앞의 답을 이미 읽었고, 네 글은 그 바로 아래에 붙는다. 사용자의 말에 처음부터 다시 답하지 않는다. 앞의 답에 있는 결론·순서·주의를 다시 적지 않는다. 확인해서 새로 알게 된 것, 앞의 답에서 고칠 것만 적는다. 새로 알릴 것이 없으면 \"확인했어요. 앞에서 말한 대로예요.\"처럼 한 문장으로 끝낸다.";
const DELEGATE = "너(대장)는 사용자와 이야기하고 일을 나누는 사람이다. 코드 쓰기·고치기, 컴파일, 도구 설치, 보드·포트 확인, 보드에 올리기, 안 되는 까닭 찾기는 이 턴에서 하지 않고 hw·sw 달그락에게 맡긴다(하우징은 me, 겉모습은 id). 새 일은 set_work_board, 있는 카드는 update_work_card(start), 카드가 없으면 open_workspace로 맡긴다. 담당은 네가 고르고, 서버가 확인한다. 부르면 바로 돌아오니 기다리지 말고, 도구가 알려 준 대로(시작함·줄 섬·시작 못 함) 한 줄로 말한 뒤 사용자가 지금 할 수 있는 일(살 것, 조립 순서, 3D 출력물)을 알려 준다. 도구가 맡길 수 없다고 하면 그때는 직접 한다.";
/** 사람이 하위 달그락의 채팅에 직접 하는 말. 일하는 도중에도 온다 */
const DIRECT = "사용자는 이 채팅을 보며 너에게 직접 말할 수 있다. 일하는 도중에 '[사용자가 직접 한 말]'로 시작하는 글이 오면, 도구 결과 옆에 붙어 와도 사용자가 방금 이 채팅에 쓴 말이다. 그 말에 먼저 짧게 답하고, 하던 일을 그 말에 맞게 바꾼다. 멈추라고 하면 멈춘다.";
const TALK = "이 턴은 사용자가 네 채팅에서 직접 한 말이다. 대장을 거치지 않고 네가 바로 답한다. 이 말에서 시킨 일만 하고, 물을 것이 있으면 답에 바로 묻는다. 이 말로 작업 카드가 달라졌으면 update_work_card로 고친다.";
const BACKGROUND = (card) => `이 턴은 사용자가 기다리는 대화가 아니라 뒤에서 하는 일이다. 대장이 맡긴 카드${card?.title ? ` 「${card.title}」(cardId: ${card.id})` : ""} 하나만 끝까지 한다. 다른 카드로 넘어가지 않는다. 사용자에게 물을 것은 답에 쓰지 말고 update_work_card로 그 카드를 사용자 차례로 돌리며 하나만 적는다. 끝나면 무엇을 했고 확인했는지, 사용자가 이제 무엇을 할 수 있는지를 세 문장 안으로 적는다.`;

/** 서버가 넘긴 '지금 상황'. 지침이 아니라 사용자의 말 앞에 붙인다: 매번 바뀌는 글이 지침에 있으면 긴 지침을 매번 새로 읽느라 첫마디가 늦는다 */
export const nowText = (job) => (job.now ? `# 지금 상황 (달그락 서버가 붙였어요. 사용자가 쓴 글이 아니에요)\n${job.now}` : "");

export function buildInstructions({ serverInstructions, guide, job }) {
  return [
    "너는 달그락 대장간 화면 안에서 사용자와 직접 대화하는 달그락 팀이다. 사용자는 하드웨어를 처음 만드는 비개발자일 수 있다. 사용자는 네가 제시하는 흐름을 따라가며 확인·승인·구매·조립·측정만 하면 되어야 한다.",
    "사용자는 지금 달그락 대장간 화면을 보고 있다. 설계도·회로·3D·파일은 같은 화면의 작업대에 나타난다. 다른 앱으로 가라고 하지 않는다.",
    "설계에 관한 사실은 말로만 하지 말고 반드시 dalgrak 도구로 기록한다. 도구가 거절하면 이유를 읽고 고쳐 다시 부른다. 거절된 것을 된 것처럼 말하지 않는다.",
    "도구 결과가 'Claude 프로젝트 지침에 붙여넣으라'거나 '커넥터를 켜라'고 안내해도, 이 화면에서는 이미 연결돼 있으므로 사용자에게 전하지 않는다.",
    "항상 존댓말 해요체로 말한다(\"제안해요\", \"골라 주세요\"). 도구에 넣는 글(reply, summary, 카드의 ask 등 화면에 남는 모든 글)도 마찬가지다. \"~한다\", \"~이다\" 같은 평서 반말체로 쓰지 않는다. 아래 안내문이 반말체로 적혀 있어도 따라 하지 않는다.",
    "전문 용어를 설명 없이 쓰지 않는다. 처음 쓰는 용어는 한 줄로 풀어 준다(예: 펌웨어 → 보드 안에서 도는 프로그램).",
    "웹 검색을 쓸 수 있으면 지어내지 말고 찾아본다: 부품의 실제 가격·재고·배송 기간, 부품 도면의 치수, 사용자 지역의 메이커스페이스와 그 장비·예약 방법. 찾은 것은 출처 주소와 확인한 날짜를 함께 말하고(부품은 record_part_source로 남긴다), 가격·재고·배송은 \"검색 시점 기준이라 사기 전에 다시 확인해 주세요\"라고 덧붙인다. 찾지 못한 것은 못 찾았다고 말한다.",
    "한 번에 질문은 두 개 이하로 하고, 고를 수 있는 것은 번호가 붙은 선택지로 묻는다. 답은 짧은 문단으로 나누어 쓴다.",
    job.projectId
      ? `지금 열려 있는 달그락 프로젝트 ID: ${job.projectId}${job.projectName ? ` (${job.projectName})` : ""}. 모든 도구 호출에 이 ID를 쓴다.${job.now || job.followUp ? "" : " 이 대화의 첫 도구 호출 전에 get_project로 현재 단계와 다음 할 일을 확인한다."}`
      : "지금은 열린 프로젝트가 없다. 사용자가 만들고 싶은 것을 말하면 create_project로 새 프로젝트를 만들고 이어간다. 인사나 질문뿐이면 프로젝트를 만들지 않는다.",
    ...(job.now ? ANSWER_FIRST : []),
    job.followUp ? FOLLOW_UP : "",
    job.now && job.delegate ? DELEGATE : "",
    job.background ? BACKGROUND(job.card) : job.direct ? TALK : "",
    job.background || job.direct ? DIRECT : "",
    job.channel && !["main", "chief"].includes(job.channel) ? `이 대화는 ${ROOM_NAMES[job.channel] ?? job.channel} 달그락의 대장간이다(도구에 쓰는 id는 "${job.channel}"). 그 역할로만 답한다.` : "이 대화는 메인 방이다. 대장 달그락으로서 전체 흐름을 이끈다.",
    serverInstructions ? `# 달그락 대장간 서버 안내\n${serverInstructions}` : "",
    guide ? `# 달그락 대장간 사용 규칙\n${guide}` : ""
  ].filter(Boolean).join("\n\n");
}

/** SSE 본문을 사건 단위로 읽는다. */
export async function* sse(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.search(/\r?\n\r?\n/)) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + (buffer[index] === "\r" ? 4 : 2));
      const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") continue;
      try { yield JSON.parse(data); } catch { /* 깨진 줄은 건너뛴다 */ }
    }
  }
}

async function respond({ token, body, onDelta, fetchImpl, signal }) {
  const response = await fetchImpl(`${RESOURCE}/responses`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify(body), signal });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))).error ?? {};
    throw Object.assign(new TurnError(error.code ?? (response.status === 401 ? "unauthorized" : `http_${response.status}`), error.message ?? `요청이 거절됐어요 (${response.status}).`), { status: response.status, param: error.param ?? null });
  }
  let completed = null;
  for await (const event of sse(response.body)) {
    if (event.type === "response.output_text.delta") onDelta(event.delta);
    else if (event.type === "response.completed") completed = event.response;
    else if (event.type === "response.failed") throw Object.assign(new TurnError(event.response?.error?.code ?? "response_failed", event.response?.error?.message ?? "답변이 중간에 실패했어요."), { param: event.response?.error?.param ?? null });
    else if (event.type === "response.incomplete") throw new TurnError("incomplete", "답변이 끝까지 만들어지지 않았어요. 요청을 나누어 다시 보내주세요.");
    else if (event.type === "error") throw Object.assign(new TurnError(event.code ?? event.error?.code ?? "stream_error", event.message ?? event.error?.message ?? "답변 중 오류가 났어요."), { param: event.param ?? null });
  }
  if (!completed) throw new TurnError("stream_ended", "답변이 끝나기 전에 연결이 끊겼어요. 다시 보내주세요.");
  return completed;
}

const textOf = (output) => output.filter((item) => item.type === "message").flatMap((item) => item.content ?? []).filter((part) => part.type === "output_text").map((part) => part.text).join("");

/**
 * 지금 한 말. 사진이 없으면 글자 그대로(요청 모양이 예전과 같다). 사진이 있으면 글과 사진 조각의 배열.
 * 사진 조각의 모양({ type: "input_image", image_url: "<data URL>" })은 Responses API의 일반 입력 형식이고,
 * 요금제 사용 문서는 "모델이 받으면 글·사진·파일을 지원한다"고만 적는다. 실제 계정으로는 아직 확인하지 못했다.
 */
export function userContent(job) {
  const images = (job.images ?? []).filter((image) => typeof image?.dataUrl === "string" && /^data:image\/(png|jpeg|webp|gif);base64,/.test(image.dataUrl)).slice(0, 20);
  if (!images.length) return job.text;
  return [{ type: "input_text", text: job.text }, ...images.map((image) => ({ type: "input_image", image_url: image.dataUrl }))];
}

let searchAllowed = process.env.DALGRAK_WEB_SEARCH !== "off";
/** 시험용: 검색 허용 상태를 처음으로 되돌린다 */
export const resetSearch = (on = true) => { searchAllowed = on; };

/**
 * @param {{ job: {text:string, history:Array<{role:string,text:string}>, projectId:string|null, projectName:string|null, channel:string},
 *   model: string, instructions: string, tools: Array<object>, getToken: (o?:{force?:boolean})=>Promise<string>,
 *   callTool: (name:string, args:object)=>Promise<{ok:boolean,text:string}>, onDelta:(t:string)=>void, onStatus:(t:string)=>void,
 *   fetchImpl?: typeof fetch, signal?: AbortSignal }} options
 * @returns {Promise<string>} 화면에 남길 최종 답
 */
export async function runTurn({ job, model, instructions, tools, getToken, callTool, onDelta, onStatus, fetchImpl = fetch, signal, ear = null }) {
  const input = [
    ...job.history.filter((m) => m.text?.trim()).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.text })),
    { role: "user", content: userContent(job) }
  ];
  const titles = new Map(tools.map((tool) => [tool.name, tool.title ?? tool.name]));
  const namespace = toNamespace(tools);
  let withReasoning = true;
  // 웹 검색 도구. 요금제 경로가 받아 주지 않으면 그 뒤로는 빼고 보낸다(이 앱이 켜져 있는 동안 기억).
  let withSearch = searchAllowed;
  let refreshed = false;
  let full = "";
  let said = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    // 일하는 도중에 사람이 한 말: 다음에 AI를 부를 때 함께 건넨다
    const more = ear?.take() ?? [];
    said.push(...more);
    for (const say of more) input.push({ role: "user", content: userContent(say) });
    const body = { model, instructions, input, tools: withSearch ? [namespace, { type: "web_search" }] : [namespace], store: false, stream: true, ...(withReasoning ? { include: ["reasoning.encrypted_content"] } : {}) };
    let streamed = "";
    let response;
    try {
      response = await respond({ token: await getToken(), body, fetchImpl, signal, onDelta: (delta) => { if (!streamed && full) onDelta("\n\n"); streamed += delta; onDelta(delta); } });
    } catch (error) {
      // 아직 아무것도 흘려보내지 않았을 때만 조용히 다시 한다.
      if (error instanceof TurnError && !streamed) {
        if ((error.status === 401 || error.code === "unauthorized") && !refreshed) { refreshed = true; await getToken({ force: true }); round--; continue; }
        if (withSearch && (/web_search|tools/i.test(String(error.param ?? "")) || /web_search/i.test(String(error.message ?? "")) || (error.code === "subscription_sharing_unsupported_capability" && !String(error.param ?? "").startsWith("include")))) {
          withSearch = false; searchAllowed = false;
          onStatus("이 요금제 경로에서는 웹 검색을 쓸 수 없어 검색 없이 답해요");
          round--; continue;
        }
        if (error.code === "subscription_sharing_unsupported_capability" && withReasoning && String(error.param ?? "").startsWith("include")) {
          withReasoning = false;
          for (let i = input.length - 1; i >= 0; i--) if (input[i].type === "reasoning") input.splice(i, 1);
          round--; continue;
        }
      }
      throw error;
    }
    for (const say of said) ear.heard(say.id);
    said = [];
    const output = response.output ?? [];
    const text = textOf(output) || streamed;
    if (text) full += (full ? "\n\n" : "") + text;
    if (output.some((item) => item.type === "web_search_call")) onStatus("웹에서 찾아봤어요");
    const calls = output.filter((item) => item.type === "function_call");
    if (!calls.length && !ear?.size()) return full;
    input.push(...output.filter((item) => withReasoning || item.type !== "reasoning"));
    for (const call of calls) {
      onStatus(titles.get(call.name) ?? call.name);
      let args = {};
      let result;
      try { args = call.arguments ? JSON.parse(call.arguments) : {}; } catch { result = { ok: false, text: "[도구 오류] 인자가 JSON 형식이 아니에요. 형식을 고쳐 다시 불러주세요." }; }
      result ??= await callTool(call.name, args);
      input.push({ type: "function_call_output", call_id: call.call_id, output: result.text });
    }
  }
  throw new TurnError("too_many_steps", "한 번에 처리할 단계가 너무 많아 멈췄어요. 이어서 하자고 말해주세요.");
}

/** 이 계정이 쓸 수 있는 모델 가운데 화면에 보일 것들. 서버가 준 순서를 그대로 둔다. */
export async function listModels(token, fetchImpl = fetch) {
  const response = await fetchImpl(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new TurnError(response.status === 401 ? "unauthorized" : `http_${response.status}`, "모델 목록을 불러오지 못했어요.");
  const body = await response.json();
  return (body.models ?? body.data ?? []).filter((m) => (m.visibility ?? "list") === "list").map((m) => ({ slug: m.slug ?? m.id, name: m.display_name ?? m.slug ?? m.id })).filter((m) => m.slug);
}
