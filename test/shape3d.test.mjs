import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// 그림으로 외형 만들기. 진짜 GPU·TripoSG·PyTorch·달그락 서버는 쓰지 않는다:
// nvidia-smi와 python은 test/fake-*.mjs(가짜 GLB를 내놓는 스크립트)로 바꿔 끼운다.
process.env.DALGRAK_HELPER_HOME = mkdtempSync(join(tmpdir(), "dalgrak-shape3d-home-"));
delete process.env.DALGRAK_CODING; delete process.env.DALGRAK_ENGINE;

const s3 = await import("../src/shape3d.mjs");
const { helloOf, serve } = await import("../src/relay.mjs");
const { TRIPOSG, HOSTS, LIMITS, checkImage, detectGpu, facesOf, findPython, handleShape3d, inferenceArgs, install, installPlan, isOutOfMemory, judge, lastLine, parseGpus, biggestGpu, pathsOf, planText, postEvent, readInstall, remove, runTool, stlName, toolEnv, uploadStl } = s3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const NODE = process.execPath;
const SMI = { cmd: NODE, args: [here("./fake-nvidia-smi.mjs")] };
const PY = { cmd: NODE, args: [here("./fake-python.mjs")] };
const FAKE_ENV = ["FAKE_MODE", "FAKE_GPUS", "FAKE_SMI_FAIL", "FAKE_LOG", "FAKE_PY_VERSION", "FAKE_TORCH_CUDA", "FAKE_PIP_FAIL", "FAKE_WEIGHTS"];
/** 가짜 프로그램에 줄 환경을 잠깐 바꾼다 */
async function withEnv(values, work) {
  for (const name of FAKE_ENV) delete process.env[name];
  Object.assign(process.env, values);
  try { return await work(); } finally { for (const name of FAKE_ENV) delete process.env[name]; }
}
const readLog = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** 작은 PNG(첫머리와 IHDR만 맞는 것) */
function png(width = 512, height = 512, extra = 0) {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1"); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20); b[24] = 8; b[25] = 6;
  return b;
}
function jpeg(width = 640, height = 480) {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
}
const imageOf = (bytes = png(), mime = "image/png", name = "고양이 로봇.png") => ({ name, mime, base64: bytes.toString("base64") });
const jobOf = (extra = {}) => ({ kind: "shape3d", id: "job-1", projectId: "proj-1", image: imageOf(), options: {}, ...extra });

/** 설치된 것처럼 꾸민 폴더 */
function installedDir({ weights = true, torchCuda = true, commit = TRIPOSG.commit } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dalgrak-shape3d-"));
  const p = pathsOf(dir);
  mkdirSync(join(p.src, "scripts"), { recursive: true });
  writeFileSync(join(p.src, "scripts", "inference_triposg.py"), "# fake\n");
  if (weights) for (const w of TRIPOSG.weights) mkdirSync(join(p.src, w.dir), { recursive: true });
  writeFileSync(p.marker, JSON.stringify({ consent: true, commit, cuda: "cu121", python: "3.10.14", torch: "2.5.1+cu121", torchCuda, weights: true, at: "2026-12-07T00:00:00.000Z" }));
  return dir;
}
const GPU_OK = { found: "gpu", gpu: { name: "NVIDIA GeForce RTX 3060", vramMb: 12288 } };
/** 일 하나를 돌리고 보낸 사건과 올린 것을 모은다 */
async function runJob({ job = jobOf(), dir = installedDir(), gpu = GPU_OK, env = {}, send, upload, signal, timeouts, log: logLines = [] } = {}) {
  const events = []; const uploads = [];
  const fakeLog = join(mkdtempSync(join(tmpdir(), "dalgrak-shape3d-log-")), "log.jsonl");
  const result = await withEnv({ FAKE_LOG: fakeLog, ...env }, () => handleShape3d(job, {
    dir, python: PY, signal, log: (line) => logLines.push(line),
    status: async ({ dir: d, python }) => judge(gpu, readInstall(d, { python })),
    send: send ? (event, options) => { events.push(event); return send(event, options, events); } : async (event) => { events.push(event); return { ok: true }; },
    upload: upload ?? (async (path, bytes, options) => { uploads.push({ path, bytes: Buffer.from(bytes), options }); return new Response(JSON.stringify({ uploadId: "up-1" }), { status: 200 }); }),
    timeouts: { ...s3.TIMEOUTS, heartbeat: 60_000, ...timeouts }
  }));
  return { result, events, uploads, calls: readLog(fakeLog), dir, logLines };
}
const states = (events) => events.map((e) => e.state);

// ── GPU 알아보기 ─────────────────────────────────────────────────────────────

test("GPU: nvidia-smi 줄을 읽고, 여러 장이면 가장 큰 것을 고른다", () => {
  assert.deepEqual(parseGpus("NVIDIA GeForce RTX 3060, 12288\r\nNVIDIA GeForce RTX 4090, 24564\n"), [{ name: "NVIDIA GeForce RTX 3060", vramMb: 12288 }, { name: "NVIDIA GeForce RTX 4090", vramMb: 24564 }]);
  assert.deepEqual(biggestGpu(parseGpus("NVIDIA GeForce GTX 1050, 2048\nNVIDIA GeForce RTX 4090, 24564\nTesla T4, 15360\n")), { name: "NVIDIA GeForce RTX 4090", vramMb: 24564 });
  // 메모리를 못 읽는 줄
  assert.deepEqual(parseGpus("Some GPU, [N/A]\n"), [{ name: "Some GPU", vramMb: null }]);
  // 이름에 쉼표가 있어도 마지막 칸이 메모리
  assert.deepEqual(parseGpus("Quadro, Mobile Edition, 8192"), [{ name: "Quadro, Mobile Edition", vramMb: 8192 }]);
  assert.deepEqual(parseGpus(""), []);
  assert.equal(biggestGpu([]), null);
});

test("GPU: 가짜 nvidia-smi로 찾음·실패·없음을 가린다", async () => {
  const log = join(mkdtempSync(join(tmpdir(), "dalgrak-smi-")), "log.jsonl");
  await withEnv({ FAKE_GPUS: "NVIDIA GeForce GTX 1650, 4096\nNVIDIA GeForce RTX 3080, 10240\n", FAKE_LOG: log }, async () => {
    assert.deepEqual(await detectGpu({ nvidiaSmi: SMI, platform: "win32" }), { found: "gpu", gpu: { name: "NVIDIA GeForce RTX 3080", vramMb: 10240 } });
  });
  // 약속한 인자 그대로 부른다
  assert.deepEqual(readLog(log)[0].smi, ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  await withEnv({ FAKE_SMI_FAIL: "1" }, async () => assert.deepEqual(await detectGpu({ nvidiaSmi: SMI, platform: "linux" }), { found: "unknown" }));
  await withEnv({ FAKE_GPUS: "" }, async () => assert.deepEqual(await detectGpu({ nvidiaSmi: SMI, platform: "linux" }), { found: "unknown" }));
  // nvidia-smi가 없음 → GPU 없음
  assert.deepEqual(await detectGpu({ nvidiaSmi: { cmd: join(tmpdir(), "no-such-nvidia-smi-here"), args: [] }, platform: "linux" }), { found: "none" });
  // 맥은 실행해 보지도 않는다
  assert.deepEqual(await detectGpu({ run: async () => { throw new Error("실행하면 안 돼요"); }, platform: "darwin" }), { found: "none" });
});

test("상태 판정: ready · not_installed · low_vram · no_gpu · unknown", () => {
  const installed = { consent: true, commit: TRIPOSG.commit, torchCuda: true };
  assert.deepEqual(judge(GPU_OK, installed), { state: "ready", gpu: { name: "NVIDIA GeForce RTX 3060", vramMb: 12288 } });
  const none = judge(GPU_OK, null);
  assert.equal(none.state, "not_installed"); assert.match(none.reason, /shape3d install/); assert.deepEqual(none.gpu, GPU_OK.gpu);
  const low = judge({ found: "gpu", gpu: { name: "NVIDIA GeForce GTX 1650", vramMb: 4096 } }, installed);
  assert.equal(low.state, "low_vram"); assert.deepEqual(low.gpu, { name: "NVIDIA GeForce GTX 1650", vramMb: 4096 });
  // 경계: 7999는 모자라고 8000부터 된다 (8GB 카드는 8192로 나온다)
  assert.equal(judge({ found: "gpu", gpu: { name: "x", vramMb: 7999 } }, installed).state, "low_vram");
  assert.equal(judge({ found: "gpu", gpu: { name: "x", vramMb: 8000 } }, installed).state, "ready");
  assert.deepEqual(Object.keys(judge({ found: "none" }, installed)).sort(), ["reason", "state"]);
  assert.equal(judge({ found: "none" }, installed).state, "no_gpu");
  assert.equal(judge({ found: "unknown" }, installed).state, "unknown");
  assert.equal(judge({ found: "gpu", gpu: { name: "x", vramMb: null } }, installed).state, "unknown");
  // 설치는 됐지만 PyTorch가 GPU를 못 쓰면 쓸 수 없다
  assert.equal(judge(GPU_OK, { ...installed, torchCuda: false }).state, "not_installed");
});

test("설치 기록: 허락·고정 커밋·파일이 모두 맞아야 설치된 것으로 본다", () => {
  assert.ok(readInstall(installedDir(), { python: PY }));
  assert.equal(readInstall(installedDir({ commit: "0".repeat(40) }), { python: PY }), null);
  assert.equal(readInstall(mkdtempSync(join(tmpdir(), "dalgrak-empty-")), { python: PY }), null);
  // 가상환경의 python이 없으면(지워졌으면) 설치된 것이 아니다
  assert.equal(readInstall(installedDir()), null);
  const noConsent = installedDir(); writeFileSync(pathsOf(noConsent).marker, JSON.stringify({ commit: TRIPOSG.commit, torchCuda: true }));
  assert.equal(readInstall(noConsent, { python: PY }), null);
});

// ── 인사 ─────────────────────────────────────────────────────────────────────

test("인사: shape3d는 서버가 받는다고 한 뒤에만 싣고, GPU는 이름과 vramMb뿐이다", () => {
  const context = { model: "m", models: [{ slug: "m", name: "M" }] };
  const status = { state: "low_vram", gpu: { name: "NVIDIA GeForce GTX 1650", vramMb: 4096, serial: "비밀", driver: "551.23" }, reason: "모자라요", hostname: "my-pc" };
  assert.equal("shape3d" in helloOf({ context, version: "1", features: ["coding"], account: "a", shape3d: status }), false);
  assert.equal("shape3d" in helloOf({ context, version: "1", features: [], account: "a", shape3d: status }), false);
  const hello = helloOf({ context, version: "1", features: ["coding", "shape3d"], account: "a", coding: "on", shape3d: status });
  assert.deepEqual(hello.shape3d, { state: "low_vram", gpu: { name: "NVIDIA GeForce GTX 1650", vramMb: 4096 }, reason: "모자라요" });
  assert.deepEqual(helloOf({ context, version: "1", features: ["shape3d"], account: "a", shape3d: { state: "no_gpu" } }).shape3d, { state: "no_gpu" });
  assert.equal("shape3d" in helloOf({ context, version: "1", features: ["shape3d"], account: "a", shape3d: null }), false);
});

test("serve: 첫 인사는 옛 모양, 서버가 shape3d를 알려 준 뒤부터 상태를 싣고, kind shape3d 일은 따로 처리한다", async () => {
  const stop = new AbortController();
  const hellos = []; const handled = []; const chats = [];
  const answers = [
    { job: null, features: ["coding", "shape3d"] },
    { job: { kind: "shape3d", id: "j1", projectId: "p1", projectName: "로봇", image: imageOf(), options: {} }, features: ["coding", "shape3d"] },
    { job: { id: "j2", projectId: "p1", text: "안녕" }, features: ["coding", "shape3d"] }
  ];
  await serve({
    version: "1", log: () => {}, signal: stop.signal,
    prepareImpl: async () => ({ model: "m", models: [{ slug: "m", name: "M" }], tools: [] }),
    call: async (path, body) => { hellos.push(body); const next = answers.shift(); if (!next) { stop.abort(); return new Response("{}", { status: 200 }); } return new Response(JSON.stringify(next), { status: 200 }); },
    handleImpl: async (job) => { chats.push(job.id); },
    shape3dStatusImpl: async () => ({ state: "ready", gpu: { name: "RTX", vramMb: 12288 } }),
    shape3dImpl: async (job, options) => { handled.push([job.id, typeof options.log, options.signal === stop.signal]); }
  });
  assert.equal("shape3d" in hellos[0], false, "첫 인사에는 싣지 않는다");
  assert.deepEqual(hellos[1].shape3d, { state: "ready", gpu: { name: "RTX", vramMb: 12288 } });
  assert.deepEqual(handled, [["j1", "function", true]]);
  assert.deepEqual(chats, ["j2"], "다른 일은 지금까지처럼 대화로 처리한다");
});

// ── 설치 ─────────────────────────────────────────────────────────────────────

/** 설치 시험: git은 흉내 내고(받은 것처럼 파일을 만든다) python은 가짜 스크립트를 진짜로 실행한다 */
function installRig({ gpu = GPU_OK, answer = true, canAsk = true, free = 100 * 1024 ** 3, head = TRIPOSG.commit } = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), "dalgrak-install-")), "shape3d");
  const said = []; const ran = []; const asked = [];
  const run = async (cmd, args, options = {}) => {
    ran.push([cmd === NODE ? "python" : cmd, ...(cmd === NODE ? args.slice(1) : args)].join(" "));
    if (cmd === "git") {
      if (args.includes("checkout")) { mkdirSync(join(dir, "TripoSG", "scripts"), { recursive: true }); writeFileSync(join(dir, "TripoSG", "scripts", "inference_triposg.py"), "# fake\n"); writeFileSync(join(dir, "TripoSG", "requirements.txt"), "trimesh\n"); }
      if (args[0] === "init") mkdirSync(join(dir, "TripoSG"), { recursive: true });
      return { code: 0, stdout: args.includes("rev-parse") ? `${head}\n` : "git version 2.x", stderr: "", timedOut: false, aborted: false, missing: false };
    }
    return runTool(cmd, args, { ...options, show: false });
  };
  const go = (extra = {}) => install({ dir, say: (t) => said.push(t), ask: async (q) => { asked.push(q); return answer; }, canAsk: () => canAsk, run, detect: async () => gpu, free: () => free, platform: "linux", pythonCandidates: [PY], venvPython: PY, ...extra });
  return { dir, said, ran, asked, go };
}

test("설치 단계: 정해 둔 곳에서만 받고, 고정한 커밋을 적고, 사람이 읽을 수 있게 보여 준다", () => {
  const steps = installPlan({ dir: "/data/shape3d", python: { cmd: "python3.10", args: [] }, cuda: "cu121", platform: "linux" });
  const text = planText(steps);
  // 명령에 나오는 주소는 모두 허락한 곳이다
  const urls = steps.flatMap((s) => s.args).filter((a) => /^https?:/.test(a));
  assert.deepEqual(urls.sort(), ["https://download.pytorch.org/whl/cu121", "https://github.com/VAST-AI-Research/TripoSG.git", "https://pypi.org/simple"]);
  assert.match(TRIPOSG.commit, /^[0-9a-f]{40}$/);
  assert.ok(steps.some((s) => s.args.includes("fetch") && s.args.includes(TRIPOSG.commit)), "커밋 하나만 받는다");
  assert.ok(steps.some((s) => s.args.includes("checkout") && s.args.includes(TRIPOSG.commit)));
  // pip은 사용자 설정을 따르지 않고(--isolated) 색인을 못박는다
  for (const s of steps.filter((x) => x.args.includes("pip"))) { assert.ok(s.args.includes("--isolated")); assert.ok(s.args.includes("--index-url")); }
  // 가중치 스크립트는 huggingface의 두 저장소만 받는다
  const weights = steps.find((s) => s.write);
  assert.deepEqual([...weights.write.text.matchAll(/repo_id="([^"]+)"/g)].map((m) => m[1]), ["VAST-AI/TripoSG", "briaai/RMBG-1.4"]);
  assert.equal(weights.cwd, join("/data/shape3d", "TripoSG"));
  // 글에는 단계마다 받는 곳과 명령이 그대로 나온다
  for (const host of Object.values(HOSTS)) assert.ok(text.includes(host), host);
  assert.match(text, /\$ git -C \/data\/shape3d\/TripoSG fetch --depth 1 origin fc5c4099/);
  assert.match(text, /snapshot_download\(repo_id="VAST-AI\/TripoSG"/);
  assert.equal(steps.length, 8);
  // 윈도우의 가상환경 python 자리
  assert.match(pathsOf("C:\\x", "win32").python, /Scripts[\\/]python\.exe$/);
  // CUDA 버전에 엉뚱한 글자를 넣지 못한다(주소의 한 부분이 된다)
  assert.throws(() => installPlan({ dir: "/d", python: { cmd: "p", args: [] }, cuda: "cu121/../../evil" }));
  assert.throws(() => installPlan({ dir: "/d", python: { cmd: "p", args: [] }, cuda: "" }));
});

test("도구 환경: 사용자의 pip·Hugging Face 설정이 다른 주소를 가리켜도 따르지 않는다", () => {
  const env = toolEnv("/data/shape3d", { PATH: "/bin", PIP_EXTRA_INDEX_URL: "https://evil.example/simple", PIP_INDEX_URL: "https://evil.example", HF_ENDPOINT: "https://mirror.example", HF_TOKEN: "hf_secret", PYTHONPATH: "/x" });
  assert.equal(env.HF_ENDPOINT, "https://huggingface.co");
  for (const name of ["PIP_EXTRA_INDEX_URL", "PIP_INDEX_URL", "HF_TOKEN", "PYTHONPATH"]) assert.equal(name in env, false, name);
  assert.equal(env.PATH, "/bin");
  assert.equal(env.HF_HOME, join("/data/shape3d", "hf-cache"));
  assert.equal(env.HF_HUB_DISABLE_TELEMETRY, "1");
});

test("설치: 무엇을 받는지·디스크 여유·라이선스를 보여 주고, y라고 해야만 단계를 실행한다", async () => {
  const rig = installRig();
  const result = await withEnv({}, () => rig.go());
  assert.deepEqual(result, { ok: true, why: undefined });
  assert.equal(rig.asked.length, 1);
  const q = rig.asked[0];
  assert.match(q, /수 GB/); assert.match(q, /지금 디스크 여유: 100\.0GB/); assert.match(q, /그림은 이 컴퓨터 밖으로 나가지 않아요/);
  assert.match(q, /MIT/); assert.match(q, /확인하지 못했어요/); assert.match(q, /RMBG-1\.4/); assert.match(q, /NVIDIA GeForce RTX 3060 · 12288MB/);
  for (const host of Object.values(HOSTS)) assert.ok(q.includes(host), host);
  // 물은 뒤에 순서대로: 코드 → 가상환경 → torch → requirements → 가중치 → 확인
  const order = rig.ran.filter((l) => !l.includes("--version") && !l.includes("sys.version_info"));
  assert.match(order[0], /^git init /); assert.match(order[1], /remote add origin https:\/\/github\.com\/VAST-AI-Research\/TripoSG\.git$/);
  assert.match(order[2], /fetch --depth 1 origin fc5c4099/); assert.match(order[3], /checkout --detach --force fc5c4099/);
  assert.match(order[4], /^python -m venv /); assert.match(order[5], /pip install .*torch torchvision --index-url https:\/\/download\.pytorch\.org\/whl\/cu121$/);
  assert.match(order[6], /pip install .*--index-url https:\/\/pypi\.org\/simple -r .*requirements\.txt$/); assert.match(order[7], /fetch_weights\.py$/);
  assert.match(order[8], /rev-parse HEAD$/); assert.match(order[9], /^python -c import torch/);
  const saved = readInstall(rig.dir, { python: PY });
  assert.equal(saved.consent, true); assert.equal(saved.commit, TRIPOSG.commit); assert.equal(saved.torchCuda, true); assert.equal(saved.cuda, "cu121"); assert.equal(saved.python, "3.10.14");
  assert.equal(judge(GPU_OK, saved).state, "ready");
  assert.ok(existsSync(join(rig.dir, "TripoSG", "pretrained_weights", "TripoSG")));
});

test("설치: 허락하지 않거나, 창이 없거나, 대답이 없으면 아무것도 받지 않는다", async () => {
  for (const [options, why] of [[{ answer: false }, "denied"], [{ answer: null }, "no_answer"], [{ canAsk: false }, "no_window"]]) {
    const rig = installRig(options);
    const result = await withEnv({}, () => rig.go());
    assert.equal(result.ok, false); assert.equal(result.why, why);
    assert.deepEqual(rig.ran.filter((l) => !l.includes("--version") && !l.includes("sys.version_info")), [], why);
    assert.equal(existsSync(pathsOf(rig.dir).marker), false);
    assert.equal(rig.asked.length, why === "no_window" ? 0 : 1);
  }
});

test("설치: 사양이 안 되거나 Python 3.10이 없거나 디스크가 모자라면 묻기 전에 멈추고 안내한다", async () => {
  let rig = installRig({ gpu: { found: "none" } });
  assert.equal((await withEnv({}, () => rig.go())).why, "no_gpu"); assert.equal(rig.asked.length, 0); assert.match(rig.said.join("\n"), /건의하기/);
  rig = installRig({ gpu: { found: "gpu", gpu: { name: "GTX 1650", vramMb: 4096 } } });
  assert.equal((await withEnv({}, () => rig.go())).why, "low_vram"); assert.equal(rig.asked.length, 0);
  rig = installRig();
  assert.equal((await withEnv({ FAKE_PY_VERSION: "3.13.1" }, () => rig.go())).why, "no_python"); assert.equal(rig.asked.length, 0);
  assert.match(rig.said.join("\n"), /Python 3\.10이 필요해요 \(이 컴퓨터에서 찾은 것: 3\.13\.1\)/); assert.match(rig.said.join("\n"), /대신 설치하지는 않아요/);
  rig = installRig({ free: 5 * 1024 ** 3 });
  assert.equal((await withEnv({}, () => rig.go())).why, "no_space"); assert.equal(rig.asked.length, 0); assert.match(rig.said.join("\n"), /5\.0GB뿐/);
});

test("설치: 단계가 실패하거나, 받은 커밋이 다르거나, PyTorch가 GPU를 못 쓰면 쓸 수 있다고 하지 않는다", async () => {
  let rig = installRig();
  let result = await withEnv({ FAKE_PIP_FAIL: "1" }, () => rig.go());
  assert.equal(result.why, "step_failed"); assert.equal(result.step, 6); assert.equal(readInstall(rig.dir, { python: PY }), null);
  assert.ok(!rig.ran.some((l) => l.includes("fetch_weights.py")), "실패한 뒤의 단계는 하지 않는다");
  rig = installRig({ head: "1".repeat(40) });
  assert.equal((await withEnv({}, () => rig.go())).why, "wrong_commit"); assert.equal(readInstall(rig.dir, { python: PY }), null);
  rig = installRig();
  result = await withEnv({ FAKE_TORCH_CUDA: "0" }, () => rig.go());
  assert.deepEqual(result, { ok: false, why: "no_torch_cuda" });
  assert.equal(judge(GPU_OK, readInstall(rig.dir, { python: PY })).state, "not_installed");
});

test("Python 찾기: 3.10만 고른다", async () => {
  await withEnv({}, async () => assert.equal((await findPython({ candidates: [PY] })).python.version, "3.10.14"));
  await withEnv({ FAKE_PY_VERSION: "3.12.4" }, async () => assert.deepEqual(await findPython({ candidates: [{ cmd: join(tmpdir(), "no-python-here"), args: [] }, PY] }), { python: null, others: ["3.12.4"] }));
});

test("지우기: 확인을 받은 뒤 이 기능의 폴더만 지운다", async () => {
  const home = process.env.DALGRAK_HELPER_HOME;
  const dir = join(home, "shape3d");
  mkdirSync(join(dir, "venv"), { recursive: true }); writeFileSync(join(home, "settings.json"), "{}");
  assert.equal((await remove({ dir, say: () => {}, ask: async () => false, canAsk: () => true })).removed, false);
  assert.ok(existsSync(dir));
  assert.equal((await remove({ dir, say: () => {}, ask: async () => true, canAsk: () => false })).removed, false);
  assert.equal((await remove({ dir, say: () => {}, ask: async () => true, canAsk: () => true })).removed, true);
  assert.equal(existsSync(dir), false); assert.ok(existsSync(join(home, "settings.json")));
  // 이 앱의 폴더가 아니면 지우지 않는다
  const other = mkdtempSync(join(tmpdir(), "dalgrak-other-"));
  await assert.rejects(remove({ dir: other, say: () => {}, ask: async () => true, canAsk: () => true }));
  assert.ok(existsSync(other));
});

// ── 그림 검사 ────────────────────────────────────────────────────────────────

test("그림 검사: PNG·JPEG만, 4MB까지, 첫머리와 크기를 본다", () => {
  assert.deepEqual((({ ext, width, height, name }) => ({ ext, width, height, name }))(checkImage(imageOf())), { ext: "png", width: 512, height: 512, name: "고양이 로봇.png" });
  assert.deepEqual((({ ext, width, height }) => ({ ext, width, height }))(checkImage(imageOf(jpeg(), "image/jpeg", "a.jpg"))), { ext: "jpg", width: 640, height: 480 });
  const bad = (image, pattern) => assert.throws(() => checkImage(image), (e) => e.code === "tool_error" && pattern.test(e.message));
  bad(imageOf(png(), "image/webp"), /PNG나 JPEG/);
  bad(imageOf(jpeg(), "image/png"), /PNG 그림이 아니에요/);
  bad(imageOf(png(), "image/jpeg"), /JPEG 그림이 아니에요/);
  bad(imageOf(png(512, 512, LIMITS.imageBytes)), /4MB/);
  bad(imageOf(png(9000, 100)), /픽셀/);
  bad(imageOf(png(4, 4)), /픽셀/);
  bad({ name: "x.png", mime: "image/png", base64: "###" }, /깨져/);
  bad(null, /받지 못했어요/);
  // 이름에 든 경로 글자는 지운다
  assert.equal(checkImage(imageOf(png(), "image/png", "../../etc/pass\nwd.png")).name, "....etcpasswd.png");
  assert.equal(checkImage({ mime: "image/png", base64: png().toString("base64") }).name, "image.png");
});

test("면 수·파일 이름·실행 인자·메모리 부족 알아보기", () => {
  assert.equal(facesOf({}), 100_000); assert.equal(facesOf(undefined), 100_000); assert.equal(facesOf({ faces: "많이" }), 100_000);
  assert.equal(facesOf({ faces: 5000 }), 5000); assert.equal(facesOf({ faces: 10 }), 1000); assert.equal(facesOf({ faces: 9_999_999 }), 150_000);
  // 15만 개면 이진 STL이 달그락의 8MB 한도 안이다
  assert.ok(84 + LIMITS.facesMax * 50 <= LIMITS.stlBytes);
  assert.equal(stlName("고양이 로봇.png"), "고양이 로봇-triposg.stl"); assert.equal(stlName("???.jpg"), "shape-triposg.stl");
  assert.deepEqual(inferenceArgs({ image: "/w/in.png", output: "/w/out.glb", faces: 5000 }), ["-m", "scripts.inference_triposg", "--image-input", "/w/in.png", "--output-path", "/w/out.glb", "--faces", "5000"]);
  assert.ok(isOutOfMemory("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB"));
  assert.ok(isOutOfMemory("RuntimeError: CUDA error: out of memory"));
  assert.ok(!isOutOfMemory("RuntimeError: shape mismatch"));
  assert.equal(lastLine("a\n  RuntimeError: bad file /data/shape3d/TripoSG/x.py  \n", "/data/shape3d"), "RuntimeError: bad file …/TripoSG/x.py");
});

// ── 일 처리 ──────────────────────────────────────────────────────────────────

test("일: 사건을 약속한 순서로 보내고, STL을 출처와 함께 올리고, 그림은 지운다", async () => {
  const { result, events, uploads, calls, dir } = await runJob();
  assert.deepEqual(states(events), ["started", "generating", "converting", "uploading", "done"]);
  for (const e of events) { assert.equal(e.type, "shape3d"); assert.ok(Object.keys(e).every((k) => ["type", "state", "note", "uploadId", "code"].includes(k)), JSON.stringify(e)); }
  const done = events.at(-1);
  assert.equal(done.uploadId, "up-1");
  assert.match(done.note, /삼각형 12개 · 닫힌 덩어리예요\. 실제 치수는 없어요/);
  assert.deepEqual(result, { ok: true, uploadId: "up-1", note: done.note });
  // 올리기: 약속한 길, 이름, 출처, 이진 STL
  assert.equal(uploads.length, 1);
  const url = new URL(`https://x${uploads[0].path}`);
  assert.equal(url.pathname, "/api/projects/proj-1/uploads");
  assert.equal(url.searchParams.get("name"), "고양이 로봇-triposg.stl");
  assert.deepEqual(JSON.parse(url.searchParams.get("generated")), { kind: "generated", tool: "TripoSG", license: "MIT (코드)", image: "고양이 로봇.png" });
  assert.equal(uploads[0].bytes.length, 84 + 12 * 50); assert.equal(uploads[0].bytes.readUInt32LE(80), 12);
  // TripoSG는 약속한 인자로, TripoSG 폴더에서, 못박은 환경으로 돌았다
  const run = calls.find((c) => c.python?.[1] === "scripts.inference_triposg");
  assert.deepEqual(run.python.filter((a, i) => i !== 3 && i !== 5), ["-m", "scripts.inference_triposg", "--image-input", "--output-path", "--faces", "100000"]);
  assert.match(run.python[3], /input\.png$/); assert.match(run.python[5], /out\.glb$/);
  assert.ok(run.cwd.endsWith("TripoSG")); assert.equal(run.env.HF_ENDPOINT, "https://huggingface.co"); assert.equal(run.env.PIP_EXTRA_INDEX_URL, null);
  assert.equal(calls.filter((c) => c.python).length, 1, "가중치가 있으면 다시 받지 않는다");
  // 그림과 중간 파일은 남지 않는다
  assert.deepEqual(readdirSync(pathsOf(dir).jobs), []);
});

test("일: 면 수를 주면 그 값으로(한도 안에서) 돌린다", async () => {
  const { calls } = await runJob({ job: jobOf({ options: { faces: 5000 } }) });
  assert.equal(calls.find((c) => c.python?.[1] === "scripts.inference_triposg").python.at(-1), "5000");
  const big = await runJob({ job: jobOf({ options: { faces: 5_000_000 } }) });
  assert.equal(big.calls.find((c) => c.python?.[1] === "scripts.inference_triposg").python.at(-1), "150000");
});

test("일: 가중치가 없으면 먼저 받고(downloading_weights), 못 받으면 tool_error", async () => {
  const ok = await runJob({ dir: installedDir({ weights: false }) });
  assert.deepEqual(states(ok.events), ["started", "downloading_weights", "generating", "converting", "uploading", "done"]);
  assert.ok(ok.calls[0].python[0].endsWith("fetch_weights.py")); assert.ok(ok.calls[0].cwd.endsWith("TripoSG"));
  const fail = await runJob({ dir: installedDir({ weights: false }), env: { FAKE_WEIGHTS: "fail" } });
  assert.deepEqual(states(fail.events), ["started", "downloading_weights", "failed"]);
  assert.equal(fail.events.at(-1).code, "tool_error"); assert.match(fail.events.at(-1).note, /가중치를 받다가 실패했어요: ConnectionError/);
});

test("일: 사양이 안 되거나 설치가 안 됐으면 돌리지 않고 그 코드로 실패한다", async () => {
  for (const [options, code] of [
    [{ gpu: { found: "none" } }, "no_gpu"],
    [{ gpu: { found: "gpu", gpu: { name: "GTX 1650", vramMb: 4096 } } }, "low_vram"],
    [{ dir: mkdtempSync(join(tmpdir(), "dalgrak-none-")) }, "not_installed"],
    [{ dir: installedDir({ torchCuda: false }) }, "not_installed"],
    [{ dir: installedDir({ commit: "2".repeat(40) }) }, "not_installed"]
  ]) {
    const { result, events, uploads, calls } = await runJob(options);
    assert.deepEqual(states(events), ["started", "failed"], code);
    assert.equal(events.at(-1).code, code); assert.ok(events.at(-1).note.length > 5);
    assert.deepEqual(result.ok, false); assert.equal(uploads.length, 0); assert.equal(calls.length, 0, "python을 띄우지 않는다");
  }
  // GPU를 확인하지 못했어도 설치돼 있으면 해 본다
  assert.equal((await runJob({ gpu: { found: "unknown" } })).result.ok, true);
});

test("일: 메모리 부족은 out_of_memory, 그 밖의 실패는 tool_error(폴더 이름은 보내지 않는다)", async () => {
  const oom = await runJob({ env: { FAKE_MODE: "oom" } });
  assert.deepEqual(states(oom.events), ["started", "generating", "failed"]);
  assert.equal(oom.events.at(-1).code, "out_of_memory"); assert.match(oom.events.at(-1).note, /GPU 메모리가 모자랐어요/);
  const fail = await runJob({ env: { FAKE_MODE: "fail" } });
  assert.equal(fail.events.at(-1).code, "tool_error");
  assert.match(fail.events.at(-1).note, /RuntimeError: something broke in …/);
  for (const e of fail.events) assert.ok(!JSON.stringify(e).includes(fail.dir) && !JSON.stringify(e).includes(tmpdir()), "이 컴퓨터의 폴더 이름이 나가지 않는다");
  assert.ok(fail.logLines.some((l) => l.includes("Traceback")), "자세한 내용은 연결 앱 창에 남는다");
  assert.deepEqual(readdirSync(pathsOf(fail.dir).jobs), [], "실패해도 그림을 지운다");
});

test("일: GLB가 없거나 깨졌으면 tool_error, 닫히지 않은 모양은 올리되 note에 적는다", async () => {
  const junk = await runJob({ env: { FAKE_MODE: "junk" } });
  assert.deepEqual(states(junk.events), ["started", "generating", "converting", "failed"]);
  assert.equal(junk.events.at(-1).code, "tool_error"); assert.match(junk.events.at(-1).note, /GLB\)을 읽지 못했어요/);
  const none = await runJob({ env: { FAKE_MODE: "none" } });
  assert.equal(none.events.at(-1).code, "tool_error"); assert.match(none.events.at(-1).note, /결과 파일/);
  const open = await runJob({ env: { FAKE_MODE: "open" } });
  assert.equal(open.events.at(-1).state, "done");
  assert.match(open.events.at(-1).note, /삼각형 11개 · 닫힌 덩어리가 아니에요 \(열린 변 3개\)/);
  assert.equal(open.uploads[0].bytes.readUInt32LE(80), 11);
});

test("일: 그림이 잘못됐으면 돌리지 않는다", async () => {
  const { events, calls } = await runJob({ job: jobOf({ image: imageOf(jpeg(), "image/png") }) });
  assert.deepEqual(states(events), ["started", "failed"]); assert.equal(events.at(-1).code, "tool_error"); assert.equal(calls.length, 0);
  const noProject = await runJob({ job: jobOf({ projectId: null }) });
  assert.equal(noProject.events.at(-1).code, "tool_error");
  // 약속의 jobId 이름으로 와도 받는다
  const byJobId = await runJob({ job: { kind: "shape3d", jobId: "j9", projectId: "p", image: imageOf(), options: {} } });
  assert.equal(byJobId.result.ok, true);
});

test("일: 시간 상한을 넘으면 프로그램을 끝내고 timeout", async () => {
  const started = Date.now();
  const { events, dir } = await runJob({ env: { FAKE_MODE: "hang" }, timeouts: { generate: 400 } });
  assert.deepEqual(states(events), ["started", "generating", "failed"]);
  assert.equal(events.at(-1).code, "timeout");
  assert.ok(Date.now() - started < 8000);
  assert.deepEqual(readdirSync(pathsOf(dir).jobs), []);
});

test("일: 연결 앱을 끄면(신호) 프로그램을 끝내고 cancelled", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 400);
  const started = Date.now();
  const { events, uploads } = await runJob({ env: { FAKE_MODE: "hang" }, signal: stop.signal });
  assert.deepEqual(states(events), ["started", "generating", "failed"]);
  assert.equal(events.at(-1).code, "cancelled"); assert.equal(uploads.length, 0);
  assert.ok(Date.now() - started < 8000);
  // 시작 전에 이미 꺼졌으면 아무것도 돌리지 않는다
  const already = new AbortController(); already.abort();
  const early = await runJob({ signal: already.signal });
  assert.deepEqual(states(early.events), ["started", "failed"]); assert.equal(early.events.at(-1).code, "cancelled"); assert.equal(early.calls.length, 0);
});

test("일: 조용한 동안 같은 상태를 다시 보내 소식을 잇고, 서버가 그만두라고 하면 멈춘다", async () => {
  // 소식(같은 상태 + 몇 분째)에 서버가 cancel로 답하면 cancelled
  const byAnswer = await runJob({ env: { FAKE_MODE: "hang" }, timeouts: { heartbeat: 150 }, send: async (event, _options, all) => ({ ok: true, cancel: all.filter((e) => e.state === "generating").length >= 3 }) });
  const s = states(byAnswer.events);
  assert.deepEqual([s[0], s.at(-1)], ["started", "failed"]);
  assert.ok(s.filter((x) => x === "generating").length >= 3, s.join(","));
  assert.match(byAnswer.events.filter((e) => e.state === "generating")[1].note, /모양을 만들고 있어요 \(1분째\)/);
  assert.equal(byAnswer.events.at(-1).code, "cancelled");
  // 서버에 그 일이 더 없으면(404) 멈춘다
  const gone = await runJob({ env: { FAKE_MODE: "hang" }, timeouts: { heartbeat: 150 }, send: async (event) => (event.state === "generating" && event.note?.includes("분째") ? { ok: false, gone: true } : { ok: true }) });
  assert.equal(gone.events.at(-1).code, "cancelled");
  // 시작하자마자 그만두라고 하면 python을 띄우지 않는다
  const first = await runJob({ send: async () => ({ ok: true, cancel: true }) });
  assert.deepEqual(states(first.events), ["started", "failed"]); assert.equal(first.calls.length, 0);
});

test("일: 올리기가 거절되면 tool_error와 서버가 준 이유", async () => {
  const refused = await runJob({ upload: async () => new Response(JSON.stringify({ error: "파일 하나는 8MB까지 올릴 수 있어요." }), { status: 413 }) });
  assert.deepEqual(states(refused.events), ["started", "generating", "converting", "uploading", "failed"]);
  assert.equal(refused.events.at(-1).code, "tool_error"); assert.match(refused.events.at(-1).note, /올리지 못했어요: 파일 하나는 8MB/);
  const broken = await runJob({ upload: async () => { throw new Error("fetch failed"); } });
  assert.equal(broken.events.at(-1).code, "tool_error");
  // 올렸다는 답에 uploadId가 없어도 실패로 본다
  const noId = await runJob({ upload: async () => new Response("{}", { status: 200 }) });
  assert.equal(noId.events.at(-1).state, "failed");
});

test("사건 보내기: 404는 gone, 응답의 cancel을 읽고, 끝 사건은 몇 번 더 보낸다", async () => {
  const seen = [];
  const call = (answers) => async (path, body) => { seen.push([path, body]); const next = answers.shift(); if (next instanceof Error) throw next; return next; };
  assert.deepEqual(await postEvent("j1", { type: "shape3d", state: "started" }, { call: call([new Response("{\"ok\":true}", { status: 200 })]) }), { ok: true, gone: false, cancel: false });
  assert.deepEqual(seen[0], ["/api/helper/jobs/j1", { events: [{ type: "shape3d", state: "started" }] }]);
  assert.equal((await postEvent("j1", {}, { call: call([new Response("{}", { status: 404 })]) })).gone, true);
  assert.equal((await postEvent("j1", {}, { call: call([new Response("{\"cancel\":true}", { status: 200 })]) })).cancel, true);
  assert.equal((await postEvent("j1", {}, { call: call([new Response("{}", { status: 400 })]) })).ok, false);
  const before = seen.length;
  assert.equal((await postEvent("j1", {}, { tries: 3, call: call([new Error("net"), new Response("{}", { status: 502 }), new Response("{}", { status: 200 })]) })).ok, true);
  assert.equal(seen.length - before, 3);
});

test("올리기: 본문은 STL 그대로, 이름과 출처는 주소에 싣는다", async () => {
  const seen = [];
  const id = await uploadStl({ projectId: "p/1", name: "a b.stl", bytes: Buffer.from("x"), origin: { kind: "generated", tool: "TripoSG", license: "MIT (코드)", image: "그림.png" }, upload: async (path, bytes, options) => { seen.push({ path, bytes, options }); return new Response(JSON.stringify({ uploadId: "u7" }), { status: 200 }); } });
  assert.equal(id, "u7");
  assert.ok(seen[0].path.startsWith("/api/projects/p%2F1/uploads?name=a+b.stl&generated="));
  assert.equal(seen[0].options.contentType, "model/stl");
});

test("오류 글: 폴더가 링크여도 진짜 경로의 이름이 나가지 않는다", { skip: process.platform === "win32" }, () => {
  const base = mkdtempSync(join(tmpdir(), "dalgrak-link-")); const hidden = join(base, "진짜-이름"); const link = join(base, "link");
  mkdirSync(hidden); symlinkSync(hidden, link);
  // 프로그램이 찍는 것은 받은 경로 그대로이거나 링크를 모두 푼 경로다
  for (const shown of [link, realpathSync(link)]) assert.equal(lastLine(`RuntimeError: ${shown}/x.py`, link), "RuntimeError: …/x.py");
});
