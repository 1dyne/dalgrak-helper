import { challengeOf, listenOnce, openBrowser, random, withTimeout } from "./loopback.mjs";
import { onOpenLogin } from "./login-nudge.mjs";
import { read, write, remove } from "./store.mjs";

// 달그락 대장간 쪽 연결. Claude 커넥터와 똑같은 OAuth와 똑같은 도구(MCP)를 쓴다.
// 달그락 서버가 받는 것은 이 로그인과 도구 호출, 그리고 화면에 보여줄 답뿐이다.
// ChatGPT 토큰은 여기로 가지 않는다.

const FILE = "dalgrak.json";
export const DEFAULT_SERVER = "https://dalgrak.app";
export const server = () => (process.env.DALGRAK_SERVER || read(FILE)?.server || DEFAULT_SERVER).replace(/\/+$/, "");
export const link = () => read(FILE);
/** 바탕화면의 '달그락 대장간'이 여는 주소. 로그인하지 않았으면 로그인으로 가고, 남은 일(AI 고르기)이 있을 때만 마법사가 열린다(웹의 lib/helper-setup.ts) */
export const homeUrl = () => new URL("/?setup=auto", server()).href;

export class DalgrakError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function json(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new DalgrakError(body.error ?? `http_${response.status}`, body.error_description ?? body.error ?? "달그락 대장간에 연결하지 못했어요.");
  return body;
}

export async function login({ print = console.log } = {}) {
  const base = server();
  const meta = await json(await fetch(`${base}/.well-known/oauth-authorization-server`));
  const listener = await listenOnce({ path: "/callback", ports: [1466, 1467, 0], next: new URL("/?setup=ai", base).href });
  try {
    const client = await json(await fetch(meta.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "달그락 연결 앱", redirect_uris: [listener.redirectUri], token_endpoint_auth_method: "none" }) }));
    const state = random();
    const verifier = random(32);
    const url = `${meta.authorization_endpoint}?${new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: listener.redirectUri, code_challenge: challengeOf(verifier), code_challenge_method: "S256", state })}`;
    print("브라우저에서 달그락 대장간 로그인 화면을 열었어요.");
    openBrowser(url);
    // 창을 닫아 버린 사람이 바탕화면의 '달그락 대장간'을 다시 누르면 같은 화면을 다시 연다
    const stop = onOpenLogin(() => openBrowser(url));
    const params = await withTimeout(listener.result, 5 * 60_000, "달그락 로그인을 기다리다 시간이 지났어요.").finally(stop);
    if (params.get("state") !== state) throw new DalgrakError("state_mismatch", "로그인 시도가 서로 달라 멈췄어요.");
    if (params.get("error") || !params.get("code")) throw new DalgrakError(params.get("error") ?? "no_code", "달그락 대장간 연결을 허용하지 않았어요.");
    const tokens = await json(await fetch(meta.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: client.client_id, code: params.get("code"), redirect_uri: listener.redirectUri, code_verifier: verifier }) }));
    const saved = { server: base, client_id: client.client_id, token_endpoint: meta.token_endpoint, access_token: tokens.access_token, refresh_token: tokens.refresh_token ?? null, expires_in: tokens.expires_in ?? 3600, saved_at: new Date().toISOString() };
    write(FILE, saved);
    return saved;
  } finally { listener.close(); }
}

let refreshing = null;
export async function accessToken(options) { return token(options); }
/** rejected: 서버가 방금 거절한 열쇠. 있으면 새로 갱신한다 */
async function token({ force = false, rejected = null } = {}) {
  if (rejected) {
    // 연결 앱이 둘 켜져 있으면 다른 쪽이 막 갱신하는 중일 수 있다. 잠깐 기다려 새 열쇠가 와 있으면 그것을 쓴다(서로 로그아웃시키지 않게).
    await new Promise((resolve) => setTimeout(resolve, 400));
    const now = link()?.access_token;
    if (now && now !== rejected) return now;
  }
  const saved = link();
  if (!saved?.access_token) throw new DalgrakError("signed_out", "달그락 대장간에 연결돼 있지 않아요.");
  const expiresAt = new Date(saved.saved_at).getTime() + saved.expires_in * 1000;
  if (!force && Date.now() < expiresAt - 5 * 60_000) return saved.access_token;
  if (!saved.refresh_token) throw new DalgrakError("signed_out", "달그락 대장간에 다시 로그인해주세요.");
  refreshing ??= (async () => {
    try {
      // 시간 제한이 없으면 잠자기에서 깨어난 뒤 죽은 연결을 몇 분씩 붙들고 있는다.
      const response = await fetch(saved.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: saved.client_id, refresh_token: saved.refresh_token }), signal: AbortSignal.timeout(20_000) });
      if (response.status === 400 || response.status === 401) {
        // 연결 앱이 둘 켜져 있으면 다른 쪽이 방금 새 열쇠로 바꿔 두었을 수 있다. 그때는 그것을 쓰고, 지우지 않는다.
        const now = link();
        if (now?.access_token && now.refresh_token && now.refresh_token !== saved.refresh_token) return now.access_token;
        write(FILE, { ...saved, access_token: null, refresh_token: null });
        throw new DalgrakError("signed_out", "달그락 대장간 연결이 만료됐어요. 다시 로그인해주세요.");
      }
      const tokens = await json(response);
      write(FILE, { ...saved, access_token: tokens.access_token, refresh_token: tokens.refresh_token ?? saved.refresh_token, expires_in: tokens.expires_in ?? 3600, saved_at: new Date().toISOString() });
      return tokens.access_token;
    } finally { refreshing = null; }
  })();
  return refreshing;
}

/** 달그락 서버에 로그인한 채로 요청한다. 401이면 토큰을 한 번 바꿔 다시 한다. */
export async function call(path, body, { signal, timeoutMs = 40_000, headers = {} } = {}) {
  let bearer = null;
  for (let attempt = 0; ; attempt++) {
    bearer = await token({ force: attempt > 0, rejected: bearer });
    const response = await fetch(`${server()}${path}`, { method: "POST", headers: { ...headers, "content-type": "application/json", authorization: `Bearer ${bearer}` }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(timeoutMs) });
    if (response.status === 401 && attempt === 0) continue;
    if (response.status === 401) throw new DalgrakError("signed_out", "달그락 대장간에 다시 로그인해주세요.");
    return response;
  }
}

/**
 * 파일 하나를 본문 그대로 올린다(외형 파일 올리기). 로그인은 call과 같고, 401이면 토큰을 한 번 바꿔 다시 한다.
 * 보내는 곳은 언제나 로그인한 달그락 서버다.
 */
export async function uploadBytes(path, bytes, { contentType = "application/octet-stream", signal, timeoutMs = 120_000 } = {}) {
  let bearer = null;
  for (let attempt = 0; ; attempt++) {
    bearer = await token({ force: attempt > 0, rejected: bearer });
    const limit = AbortSignal.timeout(timeoutMs);
    const response = await fetch(`${server()}${path}`, { method: "POST", headers: { "content-type": contentType, authorization: `Bearer ${bearer}` }, body: bytes, signal: signal ? AbortSignal.any([signal, limit]) : limit });
    if (response.status === 401 && attempt === 0) continue;
    if (response.status === 401) throw new DalgrakError("signed_out", "달그락 대장간에 다시 로그인해주세요.");
    return response;
  }
}

let rpcId = 0;
/** 어느 일에서 부른 도구인지. 여러 일을 함께 할 때 서버가 카드 진행을 제 일에 적는다. 서버가 여러 일을 받는다고 한 일에만 싣는다 */
export const jobHeaders = (job) => (job?.id && Array.isArray(job.features) && job.features.includes("lanes") ? { "x-dalgrak-job": String(job.id) } : {});
async function rpc(method, params, job) {
  const response = await call("/api/mcp", { jsonrpc: "2.0", id: ++rpcId, method, params }, { headers: jobHeaders(job) });
  const body = await response.json().catch(() => null);
  if (!body || body.error) throw new DalgrakError("mcp_error", body?.error?.message ?? `달그락 도구 요청이 실패했어요 (${response.status}).`);
  return body.result;
}

export const mcp = {
  initialize: (version) => rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dalgrak-helper", version } }),
  listTools: async () => (await rpc("tools/list", {})).tools,
  /** 도구 결과를 모델에게 줄 글로 돌려준다. 실패도 글로 돌려줘 모델이 고쳐서 다시 부르게 한다. */
  callTool: async (name, args, job) => {
    try {
      const result = await rpc("tools/call", { name, arguments: args }, job);
      const text = (result.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
      const data = result.structuredContent ? `\n${JSON.stringify(result.structuredContent)}` : "";
      return { ok: !result.isError, text: `${result.isError ? "[거절됨] " : ""}${text}${data}`.slice(0, 60_000) };
    } catch (error) {
      return { ok: false, text: `[도구 오류] ${error instanceof Error ? error.message : "알 수 없는 오류"}` };
    }
  }
};

/** 도구 결과를 글과 구조 데이터로 따로 돌려준다 (설계를 작업 폴더에 내려놓을 때 쓴다) */
mcp.callToolData = async (name, args, job) => {
  try {
    const result = await rpc("tools/call", { name, arguments: args }, job);
    const text = (result.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    return { ok: !result.isError, text, data: result.structuredContent ?? null };
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : "알 수 없는 오류", data: null };
  }
};

export const logout = () => remove(FILE);

/** 쓸 수 없게 된 열쇠만 지운다. 어느 서버에 붙어 있었는지는 남긴다 */
export const dropTokens = () => { const saved = link(); if (saved) write(FILE, { ...saved, access_token: null, refresh_token: null }); };
