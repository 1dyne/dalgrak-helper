import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { devNull, homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { askYesNo, interactive } from "./approvals.mjs";
import { withHeartbeat } from "./compile.mjs";
import * as dalgrak from "./dalgrak.mjs";
import { GlbError, glbToTriangles, meshCheck, meshNote, stlFromTriangles } from "./glb.mjs";
import { configDir } from "./store.mjs";
import { real } from "./guard.mjs";

// 그림 한 장으로 캐릭터 3D 외형(STL)을 만든다. 만드는 일은 이 컴퓨터의 GPU에서 TripoSG가 한다.
//   - 그림은 이 컴퓨터 밖으로 나가지 않는다. 달그락으로 올라가는 것은 결과 STL뿐이다.
//   - 사양(CUDA GPU, VRAM 8GB 이상)이 안 되면 돌리지 않는다. 달그락에 알리는 것은 GPU 이름과 VRAM(MB)뿐이다.
//   - TripoSG와 Python 꾸러미, 모델 가중치는 사람이 연결 앱 창에서 허락한 뒤에만 받는다(dalgrak-helper shape3d install).
//   - 받는 곳은 아래 HOSTS에 적은 곳뿐이다. 달그락 서버나 AI가 주소를 정하지 못한다.
// 웹과의 약속: 인사의 shape3d { state, gpu?, reason? }, 일 kind "shape3d", 사건 { type: "shape3d", state, note?, uploadId?, code? }.

// ── 고정해 둔 것 ─────────────────────────────────────────────────────────────

/** TripoSG 저장소와 고정한 커밋. 2026-12-07에 github.com에서 직접 받아 확인한 main의 맨 끝 커밋(2025-04-18)이다 */
export const TRIPOSG = Object.freeze({
  repo: "https://github.com/VAST-AI-Research/TripoSG.git",
  commit: "fc5c40990181e2a756c4e0b1c2f4d6b5202faf8c",
  weights: Object.freeze([{ repo: "VAST-AI/TripoSG", dir: "pretrained_weights/TripoSG" }, { repo: "briaai/RMBG-1.4", dir: "pretrained_weights/RMBG-1.4" }])
});
/** 내려받는 곳. 이 밖의 주소에서는 받지 않는다 */
export const HOSTS = Object.freeze({
  code: "github.com/VAST-AI-Research/TripoSG",
  torch: "download.pytorch.org",
  pypi: "pypi.org",
  weights: "huggingface.co"
});
export const PYPI_INDEX = "https://pypi.org/simple";
export const torchIndex = (cuda) => `https://download.pytorch.org/whl/${cuda}`;
export const DEFAULT_CUDA = "cu121";
export const MIN_VRAM_MB = 8000;
/** TripoSG의 requirements.txt가 numpy==1.22.3으로 고정돼 있고, 그 버전은 Python 3.10까지만 미리 만든 꾸러미가 있다(pypi.org에서 확인) */
export const PYTHON_VERSION = "3.10";
export const MIN_FREE_BYTES = 20 * 1024 ** 3;

export const LIMITS = Object.freeze({
  imageBytes: 4 * 1024 * 1024, imageSide: 8192,
  // 달그락의 외형 파일 올리기는 파일 하나 8MB·삼각형 40만 개까지다. 이진 STL은 삼각형 하나에 50바이트라 16만 개가 한도다.
  facesDefault: 100_000, facesMin: 1_000, facesMax: 150_000,
  stlBytes: 8_000_000, triangles: 400_000, glbBytes: 300 * 1024 * 1024,
  note: 300, output: 64 * 1024
});
export const TIMEOUTS = Object.freeze({ gpu: 10_000, probe: 20_000, weights: 40 * 60_000, generate: 20 * 60_000, heartbeat: 60_000, clone: 10 * 60_000, venv: 5 * 60_000, pip: 90 * 60_000, installWeights: 3 * 60 * 60_000 });

/** 라이선스. 원문을 직접 읽어 확인한 것과 확인하지 못한 것을 나눠 적는다. 지어내지 않는다 */
export const LICENSE_LINES = Object.freeze([
  "TripoSG 코드: MIT 라이선스 (github.com/VAST-AI-Research/TripoSG 의 LICENSE 원문으로 확인했어요).",
  "TripoSG 모델 가중치(huggingface.co/VAST-AI/TripoSG): 라이선스를 확인하지 못했어요. 그 페이지에서 직접 확인해 주세요.",
  "배경 지우기 모델 RMBG-1.4(huggingface.co/briaai/RMBG-1.4): TripoSG의 NOTICE 파일에는 라이선스 이름이 \"bria-rmbg-1.4\"라고만 적혀 있어요. 조건 원문(상업적으로 써도 되는지 등)은 확인하지 못했어요. 그 페이지에서 직접 확인해 주세요.",
  "TripoSG의 NOTICE 파일은 Diffusers(Apache 2.0), Tencent HunyuanDiT·FlashVDM(각각 Tencent의 커뮤니티 라이선스)에서 가져온 코드가 들어 있다고 적어요. 그 조건의 원문은 확인하지 못했어요."
]);

export class Shape3dFailure extends Error {
  /** @param {"low_vram"|"no_gpu"|"not_installed"|"out_of_memory"|"timeout"|"tool_error"|"cancelled"} code */
  constructor(code, message) { super(message); this.code = code; }
}

// ── 폴더 ─────────────────────────────────────────────────────────────────────

/** 이 기능의 모든 것(TripoSG 코드, Python 가상환경, 가중치, 받아 둔 캐시, 일하는 동안의 그림)이 들어가는 폴더 */
export const shape3dDir = () => join(configDir(), "shape3d");
export function pathsOf(dir = shape3dDir(), platform = process.platform) {
  const venv = join(dir, "venv");
  return {
    dir, src: join(dir, "TripoSG"), venv,
    python: platform === "win32" ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python"),
    marker: join(dir, "install.json"), weightsScript: join(dir, "fetch_weights.py"), jobs: join(dir, "jobs"),
    hfHome: join(dir, "hf-cache"), torchHome: join(dir, "torch-cache")
  };
}

/** 가중치를 받는 작은 Python 스크립트. TripoSG의 scripts/inference_triposg.py가 처음 실행 때 하는 것과 같은 두 줄이다 */
export const WEIGHTS_SCRIPT = `# 달그락 연결 앱이 만든 파일이에요. TripoSG가 쓰는 모델 가중치를 huggingface.co 에서 받아요.
from huggingface_hub import snapshot_download
${TRIPOSG.weights.map((w) => `snapshot_download(repo_id="${w.repo}", local_dir="${w.dir}")`).join("\n")}
print("weights ok")
`;

/**
 * 도구를 돌릴 때의 환경. 사용자의 pip·Hugging Face 설정이 다른 주소(미러, 추가 색인)를 가리켜도 따르지 않게 하고,
 * 캐시를 이 기능의 폴더 안에만 둔다.
 */
export function toolEnv(dir = shape3dDir(), base = process.env) {
  const p = pathsOf(dir);
  const env = { ...base, PIP_CONFIG_FILE: devNull, PIP_DISABLE_PIP_VERSION_CHECK: "1", PIP_NO_INPUT: "1", PYTHONNOUSERSITE: "1", PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", HF_ENDPOINT: "https://huggingface.co", HF_HOME: p.hfHome, HF_HUB_DISABLE_TELEMETRY: "1", TORCH_HOME: p.torchHome };
  for (const name of ["PIP_INDEX_URL", "PIP_EXTRA_INDEX_URL", "PIP_FIND_LINKS", "PIP_TRUSTED_HOST", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HF_HUB_OFFLINE"]) delete env[name];
  return env;
}

// ── 프로그램 실행 ────────────────────────────────────────────────────────────

/** 프로그램과 그 자식들을 끝낸다. 윈도우의 venv python은 진짜 python을 따로 띄우므로 가지째 끝낸다 */
function killTree(child, platform = process.platform) {
  if (!child?.pid) return;
  if (platform === "win32") { try { spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch { /* 아래에서 한 번 더 */ } }
  try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ }
}

/**
 * 프로그램 하나를 실행한다. 셸을 거치지 않는다(인자 배열 그대로). 시간이 넘거나 signal이 오면 끝낸다.
 * show: true면 출력을 이 창에 그대로 보여 준다(설치할 때). 아니면 끝부분만 붙든다.
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string, timedOut: boolean, aborted: boolean, missing: boolean }>}
 */
export function runTool(cmd, args, { cwd, env = process.env, timeoutMs = 60_000, signal, show = false, maxOutput = LIMITS.output } = {}) {
  return new Promise((done) => {
    if (signal?.aborted) return done({ code: null, stdout: "", stderr: "", timedOut: false, aborted: true, missing: false });
    let child;
    try { child = spawn(cmd, args, { shell: false, windowsHide: true, cwd, env, stdio: show ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"] }); }
    catch (error) { return done({ code: -1, stdout: "", stderr: String(error?.message ?? error), timedOut: false, aborted: false, missing: error?.code === "ENOENT" }); }
    const tail = { stdout: "", stderr: "" };
    const keep = (which) => (chunk) => { tail[which] = (tail[which] + chunk.toString("utf8")).slice(-maxOutput); };
    child.stdout?.on("data", keep("stdout"));
    child.stderr?.on("data", keep("stderr"));
    let timedOut = false; let aborted = false; let missing = false; let settled = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const onAbort = () => { aborted = true; killTree(child); };
    signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (code) => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
      done({ code: timedOut || aborted ? null : code, stdout: tail.stdout, stderr: tail.stderr, timedOut, aborted, missing });
    };
    child.on("error", (error) => { missing = error?.code === "ENOENT"; tail.stderr += `\n${error.message}`; finish(-1); });
    child.on("close", (code) => finish(code));
  });
}

// ── GPU 알아보기 ─────────────────────────────────────────────────────────────

export const NVIDIA_SMI_ARGS = Object.freeze(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);

/** nvidia-smi의 "이름, MiB" 줄들을 읽는다. 메모리를 숫자로 읽지 못하면 vramMb는 null */
export function parseGpus(stdout) {
  return String(stdout ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const cut = line.lastIndexOf(",");
    const name = (cut < 0 ? line : line.slice(0, cut)).trim().slice(0, 80);
    const memory = cut < 0 ? "" : line.slice(cut + 1).trim();
    return { name, vramMb: /^\d+(\.\d+)?$/.test(memory) ? Math.round(Number(memory)) : null };
  }).filter((gpu) => gpu.name);
}

/** 여러 장이면 VRAM이 가장 큰 것 */
export const biggestGpu = (gpus) => gpus.reduce((best, gpu) => (!best || (gpu.vramMb ?? -1) > (best.vramMb ?? -1) ? gpu : best), null);

/**
 * 이 컴퓨터의 NVIDIA GPU를 알아본다. 알아내는 것은 이름과 VRAM(MB)뿐이다.
 * @returns {Promise<{ found: "gpu", gpu: { name: string, vramMb: number|null } } | { found: "none" } | { found: "unknown" }>}
 */
export async function detectGpu({ run = runTool, nvidiaSmi = { cmd: "nvidia-smi", args: [] }, platform = process.platform } = {}) {
  // 맥에는 CUDA가 없다.
  if (platform === "darwin") return { found: "none" };
  const result = await run(nvidiaSmi.cmd, [...(nvidiaSmi.args ?? []), ...NVIDIA_SMI_ARGS], { timeoutMs: TIMEOUTS.gpu });
  if (result.missing) return { found: "none" };
  if (result.code !== 0) return { found: "unknown" };
  const gpu = biggestGpu(parseGpus(result.stdout));
  return gpu ? { found: "gpu", gpu } : { found: "unknown" };
}

// ── 설치돼 있나 ──────────────────────────────────────────────────────────────

/** 설치 기록(install.json). 사람이 허락했고, 고정한 커밋으로 받았고, 파일이 그대로 있을 때만 돌려준다 */
export function readInstall(dir = shape3dDir(), { python } = {}) {
  const p = pathsOf(dir);
  let saved;
  try { saved = JSON.parse(readFileSync(p.marker, "utf8")); } catch { return null; }
  if (!saved || saved.consent !== true || saved.commit !== TRIPOSG.commit) return null;
  if (!existsSync(join(p.src, "scripts", "inference_triposg.py"))) return null;
  if (!python && !existsSync(p.python)) return null;
  return saved;
}

const INSTALL_HINT = "컴퓨터의 터미널에서 `dalgrak-helper shape3d install`을 실행해 주세요. 무엇을 받는지 보여 드리고 허락을 받은 뒤에 설치해요.";

/**
 * 약속 1절의 상태를 정한다.
 * @param {{ found: "gpu"|"none"|"unknown", gpu?: { name: string, vramMb: number|null } }} gpu
 * @param {object|null} install readInstall의 결과
 * @returns {{ state: "ready"|"not_installed"|"low_vram"|"no_gpu"|"unknown", gpu?: { name: string, vramMb: number|null }, reason?: string }}
 */
export function judge(gpu, install) {
  if (gpu.found === "none") return { state: "no_gpu", reason: "이 컴퓨터에서 NVIDIA(CUDA) GPU를 찾지 못했어요." };
  if (gpu.found !== "gpu") return { state: "unknown", reason: "GPU를 확인하지 못했어요(nvidia-smi가 대답하지 않았어요)." };
  const card = { name: String(gpu.gpu.name).slice(0, 80), vramMb: gpu.gpu.vramMb };
  if (card.vramMb === null) return { state: "unknown", gpu: card, reason: "GPU의 메모리 크기를 읽지 못했어요." };
  if (card.vramMb < MIN_VRAM_MB) return { state: "low_vram", gpu: card, reason: `GPU 메모리가 ${card.vramMb}MB예요. 8GB(${MIN_VRAM_MB}MB) 이상이 필요해요.` };
  if (!install) return { state: "not_installed", gpu: card, reason: `TripoSG가 설치돼 있지 않아요. ${INSTALL_HINT}` };
  if (install.torchCuda !== true) return { state: "not_installed", gpu: card, reason: "설치는 했지만 PyTorch가 GPU를 쓰지 못해요. `dalgrak-helper shape3d install --cuda <버전>`으로 내 그래픽 드라이버에 맞는 CUDA 버전을 골라 다시 설치해 주세요." };
  return { state: "ready", gpu: card };
}

let gpuCache = null;
/** 인사에 실을 상태. GPU는 10분에 한 번만 다시 알아보고, 설치 여부는 매번 본다 */
export async function shape3dStatus({ dir = shape3dDir(), detect = detectGpu, ttlMs = 10 * 60_000, python } = {}) {
  if (!gpuCache || Date.now() - gpuCache.at > ttlMs) {
    let found;
    try { found = await detect(); } catch { found = { found: "unknown" }; }
    gpuCache = { at: Date.now(), found };
  }
  return judge(gpuCache.found, readInstall(dir, { python }));
}
export const forgetGpu = () => { gpuCache = null; };

// ── 설치 ─────────────────────────────────────────────────────────────────────

const VERSION_CODE = "import sys;print('%d.%d.%d'%sys.version_info[:3])";
const TORCH_CODE = "import torch;print(torch.__version__, torch.cuda.is_available())";

/** Python 3.10을 찾는다. 없으면 null과, 찾은 다른 버전을 돌려준다 */
export async function findPython({ run = runTool, platform = process.platform, candidates } = {}) {
  const list = candidates ?? (platform === "win32" ? [{ cmd: "py", args: ["-3.10"] }, { cmd: "python", args: [] }, { cmd: "python3", args: [] }] : [{ cmd: "python3.10", args: [] }, { cmd: "python3", args: [] }, { cmd: "python", args: [] }]);
  const others = [];
  for (const candidate of list) {
    const result = await run(candidate.cmd, [...candidate.args, "-c", VERSION_CODE], { timeoutMs: TIMEOUTS.probe });
    const version = /^(\d+)\.(\d+)\.(\d+)\s*$/.exec(result.stdout ?? "");
    if (result.code !== 0 || !version) continue;
    if (`${version[1]}.${version[2]}` === PYTHON_VERSION) return { python: { ...candidate, version: version[0].trim() }, others };
    others.push(version[0].trim());
  }
  return { python: null, others };
}

export const PYTHON_HINT = (others = []) => `Python ${PYTHON_VERSION}이 필요해요${others.length ? ` (이 컴퓨터에서 찾은 것: ${[...new Set(others)].join(", ")})` : ""}. TripoSG가 쓰는 꾸러미(numpy 1.22.3)가 Python ${PYTHON_VERSION}까지만 맞아요.
  - 윈도우: python.org 에서 Python ${PYTHON_VERSION} 설치 파일을 받아 설치해요.
  - 리눅스: 배포판의 꾸러미 관리자로 python${PYTHON_VERSION} 과 python${PYTHON_VERSION}-venv 를 설치해요.
설치한 뒤에 다시 실행해 주세요. 이 앱이 Python을 대신 설치하지는 않아요.`;

/**
 * 설치 단계. 사람이 읽을 수 있게 그대로 보여 주고, 그대로 실행한다.
 * @returns {{ title: string, from: string, cmd: string, args: string[], cwd?: string, timeoutMs: number, skip?: () => boolean, write?: { path: string, text: string } }[]}
 */
export function installPlan({ dir = shape3dDir(), python, venvPython, cuda = DEFAULT_CUDA, platform = process.platform }) {
  if (!/^cu\d{2,3}$/.test(cuda)) throw new Error("CUDA 버전은 cu118, cu121, cu124 처럼 적어 주세요.");
  const p = pathsOf(dir, platform);
  const vpy = venvPython ?? { cmd: p.python, args: [] };
  const git = (args) => ({ cmd: "git", args });
  const code = `받는 곳: ${HOSTS.code}`;
  const pip = ["-m", "pip", "install", "--isolated", "--no-cache-dir", "--no-input"];
  return [
    { title: "TripoSG 코드를 받을 빈 저장소를 만들어요", from: "내려받지 않아요", ...git(["init", p.src]), timeoutMs: TIMEOUTS.probe, skip: () => existsSync(join(p.src, ".git")) },
    { title: "받을 곳을 TripoSG 저장소로 정해요", from: "내려받지 않아요", ...git(["-C", p.src, "remote", "add", "origin", TRIPOSG.repo]), timeoutMs: TIMEOUTS.probe, skip: () => existsSync(join(p.src, ".git", "FETCH_HEAD")) || /url = /.test(readSafe(join(p.src, ".git", "config"))) },
    { title: `고정한 커밋(${TRIPOSG.commit.slice(0, 12)}…) 하나만 받아요 (약 35MB)`, from: code, ...git(["-C", p.src, "fetch", "--depth", "1", "origin", TRIPOSG.commit]), timeoutMs: TIMEOUTS.clone },
    { title: "받은 커밋을 펼쳐 놓아요", from: "내려받지 않아요", ...git(["-C", p.src, "checkout", "--detach", "--force", TRIPOSG.commit]), timeoutMs: TIMEOUTS.probe },
    { title: "이 기능만 쓰는 Python 가상환경을 만들어요", from: "내려받지 않아요", cmd: python.cmd, args: [...python.args, "-m", "venv", p.venv], timeoutMs: TIMEOUTS.venv, skip: () => !venvPython && existsSync(p.python) },
    { title: `PyTorch(CUDA ${cuda})를 가상환경에 설치해요 (수 GB)`, from: `받는 곳: ${HOSTS.torch}`, cmd: vpy.cmd, args: [...vpy.args, ...pip, "torch", "torchvision", "--index-url", torchIndex(cuda)], timeoutMs: TIMEOUTS.pip },
    { title: "TripoSG의 requirements.txt에 적힌 꾸러미를 가상환경에 설치해요", from: `받는 곳: ${HOSTS.pypi} (꾸러미 파일은 PyPI의 파일 서버 files.pythonhosted.org)`, cmd: vpy.cmd, args: [...vpy.args, ...pip, "--index-url", PYPI_INDEX, "-r", join(p.src, "requirements.txt")], timeoutMs: TIMEOUTS.pip },
    { title: "모델 가중치를 받아요 (수 GB. 정확한 크기는 확인하지 못했어요)", from: `받는 곳: ${HOSTS.weights} (${TRIPOSG.weights.map((w) => w.repo).join(", ")}. 큰 파일은 Hugging Face의 파일 서버에서 와요)`, cmd: vpy.cmd, args: [...vpy.args, p.weightsScript], cwd: p.src, timeoutMs: TIMEOUTS.installWeights, write: { path: p.weightsScript, text: WEIGHTS_SCRIPT } }
  ];
}
const readSafe = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const shown = (arg) => (/^[A-Za-z0-9_./:=@%+,\\-]+$/.test(arg) ? arg : `"${arg}"`);
/** 설치 단계를 사람이 읽을 글로 */
export const planText = (steps) => steps.map((step, i) => `  ${i + 1}. ${step.title}\n     ${step.from}\n     $ ${[step.cmd, ...step.args].map(shown).join(" ")}${step.write ? `\n     (이 단계 전에 ${step.write.path} 파일을 만들어요. 내용:\n${step.write.text.trimEnd().split("\n").map((l) => `       │ ${l}`).join("\n")})` : ""}`).join("\n");

const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)}GB`;
export function freeBytes(dir) {
  let at = resolve(dir);
  while (!existsSync(at)) { const up = resolve(at, ".."); if (up === at) break; at = up; }
  try { const s = statfsSync(at); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

export const installQuestion = ({ dir, steps, free, gpu }) => `그림으로 3D 외형을 만드는 도구(TripoSG)를 이 컴퓨터에 설치할까요?

무엇을 하나요
  - 달그락 화면에서 사람이 "그림으로 외형 만들기"를 누르면, 이 컴퓨터의 GPU로 그림 한 장을 3D 모양(STL)으로 바꿔요.
  - 그림은 이 컴퓨터 밖으로 나가지 않아요. 달그락으로 올라가는 것은 만들어진 STL 파일뿐이에요.
  - GPU: ${gpu}

무엇을 받나요 (모두 ${dir} 안에만 둬요)
${planText(steps)}

얼마나 받나요
  - PyTorch(CUDA)와 모델 가중치가 각각 수 GB예요. 정확한 크기는 확인하지 못했어요. 인터넷 속도에 따라 수십 분에서 몇 시간 걸려요.
  - 지금 디스크 여유: ${free === null ? "확인하지 못했어요" : gb(free)} (${gb(MIN_FREE_BYTES)} 이상을 권해요)

라이선스 (직접 확인해 주세요)
${LICENSE_LINES.map((l) => `  - ${l}`).join("\n")}

지우려면: dalgrak-helper shape3d remove
설치할까요? (y/n) `;

/**
 * 설치한다. 사람이 이 창에서 y라고 해야만 받는다.
 * @returns {Promise<{ ok: boolean, why?: string }>}
 */
export async function install({ dir = shape3dDir(), cuda = DEFAULT_CUDA, say = console.log, ask = askYesNo, canAsk = interactive, run = runTool, detect = detectGpu, free = freeBytes, platform = process.platform, pythonCandidates, venvPython } = {}) {
  const found = await detect();
  const status = judge(found, null);
  const gpuText = status.gpu ? `${status.gpu.name} · ${status.gpu.vramMb ?? "?"}MB` : "찾지 못했어요";
  if (status.state === "no_gpu" || status.state === "low_vram") { say(`${status.reason}\n이 컴퓨터에서는 그림으로 외형 만들기를 돌릴 수 없어 설치하지 않았어요. 달그락 화면의 "개발자에게 건의하기"로 알려 주세요.`); return { ok: false, why: status.state }; }
  if (status.state === "unknown") say(`${status.reason} 설치는 할 수 있지만, GPU가 맞지 않으면 만들기가 실패해요.`);
  const git = await run("git", ["--version"], { timeoutMs: TIMEOUTS.probe });
  if (git.code !== 0) { say("git이 필요해요. git-scm.com 에서 설치한 뒤 다시 실행해 주세요. 이 앱이 git을 대신 설치하지는 않아요."); return { ok: false, why: "no_git" }; }
  const { python, others } = await findPython({ run, platform, candidates: pythonCandidates });
  if (!python) { say(PYTHON_HINT(others)); return { ok: false, why: "no_python" }; }
  const space = free(dir);
  if (space !== null && space < MIN_FREE_BYTES) { say(`디스크 여유가 ${gb(space)}뿐이에요. ${gb(MIN_FREE_BYTES)} 이상 비운 뒤 다시 실행해 주세요.`); return { ok: false, why: "no_space" }; }
  const steps = installPlan({ dir, python, venvPython, cuda, platform });
  if (!canAsk()) { say(`설치는 터미널 창에서 직접 허락해 주셔야 해요. 터미널에서 다시 실행해 주세요.\n\n할 일은 이래요:\n${planText(steps)}`); return { ok: false, why: "no_window" }; }
  const answer = await ask(installQuestion({ dir, steps, free: space, gpu: gpuText }));
  if (answer !== true) { say(answer === null ? "대답이 없어 설치하지 않았어요." : "설치하지 않았어요."); return { ok: false, why: answer === null ? "no_answer" : "denied" }; }

  const p = pathsOf(dir, platform);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // 다시 설치하는 동안에는 "설치됨"으로 보이지 않게 한다.
  rmSync(p.marker, { force: true });
  const env = toolEnv(dir);
  for (const [i, step] of steps.entries()) {
    if (step.skip?.()) { say(`\n[${i + 1}/${steps.length}] ${step.title} — 이미 돼 있어 건너뛰어요.`); continue; }
    say(`\n[${i + 1}/${steps.length}] ${step.title}\n  ${step.from}\n  $ ${[step.cmd, ...step.args].map(shown).join(" ")}`);
    if (step.write) writeFileSync(step.write.path, step.write.text, { mode: 0o600 });
    const result = await run(step.cmd, step.args, { cwd: step.cwd, env, timeoutMs: step.timeoutMs, show: true });
    if (result.code !== 0) { say(`\n이 단계에서 멈췄어요${result.timedOut ? " (시간이 너무 오래 걸렸어요)" : ""}. 위에 나온 글을 확인해 주세요. 고친 뒤 다시 실행하면 이어서 해요.${result.stderr ? `\n${result.stderr.slice(-600)}` : ""}`); return { ok: false, why: "step_failed", step: i + 1 }; }
  }
  const head = await run("git", ["-C", p.src, "rev-parse", "HEAD"], { timeoutMs: TIMEOUTS.probe });
  if (head.code !== 0 || head.stdout.trim() !== TRIPOSG.commit) { say("받은 TripoSG 코드가 고정한 커밋과 달라요. 설치를 마치지 않았어요."); return { ok: false, why: "wrong_commit" }; }
  const vpy = venvPython ?? { cmd: p.python, args: [] };
  const torch = await run(vpy.cmd, [...vpy.args, "-c", TORCH_CODE], { env, timeoutMs: 5 * 60_000 });
  const torchCuda = torch.code === 0 && /\bTrue\s*$/.test(torch.stdout);
  writeFileSync(p.marker, JSON.stringify({ consent: true, commit: TRIPOSG.commit, cuda, python: python.version, torch: torch.code === 0 ? torch.stdout.trim().split(/\s+/)[0].slice(0, 40) : null, torchCuda, weights: true, at: new Date().toISOString() }, null, 2), { mode: 0o600 });
  forgetGpu();
  say(torchCuda
    ? "\n설치를 마쳤어요. 연결 앱을 켜 두면 달그락 화면에서 \"그림으로 외형 만들기\"를 쓸 수 있어요."
    : `\n설치는 했지만 PyTorch가 GPU를 쓰지 못해요. 그래픽 드라이버를 최신으로 올리거나, 드라이버에 맞는 CUDA 버전으로 다시 설치해 주세요. 예: dalgrak-helper shape3d install --cuda cu118`);
  return { ok: torchCuda, why: torchCuda ? undefined : "no_torch_cuda" };
}

/** 설치한 것을 모두 지운다(코드, 가상환경, 가중치, 캐시). 이 기능의 폴더만 지운다 */
export async function remove({ dir = shape3dDir(), say = console.log, ask = askYesNo, canAsk = interactive } = {}) {
  if (!existsSync(dir)) { say("설치된 것이 없어요."); return { ok: true, removed: false }; }
  // 연결 앱의 설정 폴더 안에 있는 shape3d 폴더만 지운다.
  if (resolve(dir) !== resolve(shape3dDir()) && !resolve(dir).startsWith(resolve(configDir()) + sep)) throw new Error("이 앱의 폴더가 아니라 지우지 않았어요.");
  if (!canAsk()) { say("지우는 것은 터미널 창에서 직접 확인해 주셔야 해요."); return { ok: false, removed: false }; }
  const answer = await ask(`${dir} 폴더를 통째로 지워요(TripoSG 코드, Python 가상환경, 모델 가중치). 지울까요? (y/n) `);
  if (answer !== true) { say("지우지 않았어요."); return { ok: false, removed: false }; }
  rmSync(dir, { recursive: true, force: true });
  forgetGpu();
  say("지웠어요. 다시 쓰려면: dalgrak-helper shape3d install");
  return { ok: true, removed: true };
}

/** `dalgrak-helper shape3d status`에 보여 줄 글 */
export async function statusText({ dir = shape3dDir(), detect = detectGpu, run = runTool } = {}) {
  forgetGpu();
  const status = await shape3dStatus({ dir, detect });
  const saved = readInstall(dir);
  const label = { ready: "쓸 수 있어요", not_installed: "설치가 필요해요", low_vram: "GPU 메모리가 모자라요", no_gpu: "쓸 수 있는 GPU가 없어요", unknown: "확인하지 못했어요" }[status.state];
  const { python, others } = saved ? { python: null, others: [] } : await findPython({ run });
  return [
    `그림으로 외형 만들기(TripoSG): ${label}${status.reason ? `\n  ${status.reason}` : ""}`,
    `GPU: ${status.gpu ? `${status.gpu.name} · ${status.gpu.vramMb ?? "?"}MB` : "찾지 못했어요"} (달그락에는 이 이름과 메모리 크기만 알려요)`,
    saved ? `설치: ${saved.at} · TripoSG 커밋 ${saved.commit.slice(0, 12)} · PyTorch ${saved.torch ?? "?"} (${saved.cuda}) · Python ${saved.python}` : `설치: 안 됨${python ? ` (Python ${python.version} 있음)` : `\n  ${PYTHON_HINT(others).split("\n")[0]}`}`,
    `폴더: ${dir}`,
    "라이선스:", ...LICENSE_LINES.map((l) => `  - ${l}`)
  ].join("\n");
}

// ── 일 처리 ──────────────────────────────────────────────────────────────────

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const tool = (message) => new Shape3dFailure("tool_error", message);

/** JPEG의 가로·세로를 읽는다. 못 읽으면 null */
function jpegSize(bytes) {
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker >= 0xd0 && marker <= 0xd9) { at += 2; continue; }
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8] };
    at += 2 + length;
  }
  return null;
}

/**
 * 받은 그림을 검사한다: PNG·JPEG만, 4MB까지, 파일의 첫머리가 형식과 맞아야 하고, 한 변이 8192픽셀을 넘지 않아야 한다.
 * @returns {{ bytes: Buffer, ext: "png"|"jpg", width: number, height: number, name: string }}
 */
export function checkImage(image) {
  if (!image || typeof image !== "object" || typeof image.base64 !== "string") throw tool("그림을 받지 못했어요. 다시 올려 주세요.");
  if (image.mime !== "image/png" && image.mime !== "image/jpeg") throw tool("PNG나 JPEG 그림만 쓸 수 있어요.");
  if (image.base64.length > Math.ceil(LIMITS.imageBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.base64)) throw tool("그림이 너무 크거나(4MB까지) 깨져 있어요.");
  const bytes = Buffer.from(image.base64, "base64");
  if (!bytes.length || bytes.length > LIMITS.imageBytes) throw tool("그림은 4MB까지 쓸 수 있어요.");
  let size = null;
  if (image.mime === "image/png") {
    if (bytes.length < 33 || !PNG_HEAD.every((b, i) => bytes[i] === b) || bytes.toString("latin1", 12, 16) !== "IHDR") throw tool("PNG 그림이 아니에요. 파일이 깨졌을 수 있어요.");
    size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } else {
    if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw tool("JPEG 그림이 아니에요. 파일이 깨졌을 수 있어요.");
    size = jpegSize(bytes);
    if (!size) throw tool("JPEG 그림의 크기를 읽지 못했어요. 파일이 깨졌을 수 있어요.");
  }
  if (!(size.width >= 16 && size.height >= 16 && size.width <= LIMITS.imageSide && size.height <= LIMITS.imageSide)) throw tool(`그림의 한 변은 16픽셀에서 ${LIMITS.imageSide}픽셀 사이여야 해요.`);
  const name = String(image.name ?? "").replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 120) || (image.mime === "image/png" ? "image.png" : "image.jpg");
  return { bytes, ext: image.mime === "image/png" ? "png" : "jpg", ...size, name };
}

/** 면 수. 안 주면 10만, 주면 1천~15만 사이로 맞춘다(달그락의 올리기 한도 8MB에 들어가게) */
export function facesOf(options) {
  const asked = Number(options?.faces);
  if (!Number.isFinite(asked) || asked <= 0) return LIMITS.facesDefault;
  return Math.min(LIMITS.facesMax, Math.max(LIMITS.facesMin, Math.round(asked)));
}

/** TripoSG를 부르는 인자. 약속에 적힌 그대로다 */
export const inferenceArgs = ({ image, output, faces }) => ["-m", "scripts.inference_triposg", "--image-input", image, "--output-path", output, "--faces", String(faces)];

/** 메모리가 모자라서 난 오류인가 (PyTorch의 CUDA 메모리 부족 글) */
export const isOutOfMemory = (text) => /CUDA out of memory|OutOfMemoryError|CUDA error: out of memory|CUBLAS_STATUS_ALLOC_FAILED|DefaultCPUAllocator: (can't|not enough memory)/i.test(String(text ?? ""));

/** 오류 글의 마지막 줄에서 이 컴퓨터의 폴더 이름을 지우고 짧게 줄인다. 달그락에는 이것만 간다 */
export function lastLine(text, dir = shape3dDir()) {
  const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let line = lines.at(-1) ?? "";
  // 폴더가 링크면 오류 글에는 링크를 푼 진짜 경로가 나온다. 둘 다, 긴 것부터 지운다(짧은 것을 먼저 지우면 앞부분이 남는다)
  const secrets = [dir, configDir(), homedir()].filter(Boolean).flatMap((path) => [path, real(path)]);
  for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) line = line.split(secret).join("…");
  return line.replace(/\s+/g, " ").slice(0, 160);
}

/** STL 파일 이름. 그림 이름에서 만든다 */
export const stlName = (imageName) => `${String(imageName).replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 60) || "shape"}-triposg.stl`;

/** 올린 파일에 붙는 출처 (약속 2절) */
export const originOf = (imageName) => ({ kind: "generated", tool: "TripoSG", license: "MIT (코드)", image: imageName });

/**
 * STL을 달그락의 외형 파일 올리기 길로 올린다: POST /api/projects/<id>/uploads?name=…&generated=<출처 JSON>, 본문은 파일 그대로.
 * 인증은 연결 앱의 달그락 로그인(Bearer).
 * @returns {Promise<string>} uploadId
 */
export async function uploadStl({ projectId, name, bytes, origin, upload = dalgrak.uploadBytes, signal }) {
  const query = new URLSearchParams({ name, generated: JSON.stringify(origin) });
  let response;
  try { response = await upload(`/api/projects/${encodeURIComponent(projectId)}/uploads?${query}`, bytes, { contentType: "model/stl", signal }); }
  catch (error) { if (signal?.aborted) throw new Shape3dFailure("cancelled", "그만두었어요."); throw tool(`달그락에 올리지 못했어요: ${String(error?.message ?? error).slice(0, 120)}`); }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body?.uploadId !== "string") throw tool(`달그락에 올리지 못했어요${typeof body?.error === "string" ? `: ${body.error.slice(0, 200)}` : ` (${response.status})`}`);
  return body.uploadId;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * 사건 하나를 달그락에 보낸다. 돌려주는 것: { ok, gone, cancel }.
 * gone: 서버에 그 일이 더 없다(404). cancel: 서버가 그만두라고 알렸다(응답의 cancel 또는 cancelled가 true).
 */
export async function postEvent(jobId, event, { call = dalgrak.call, tries = 1 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const response = await call(`/api/helper/jobs/${jobId}`, { events: [event] });
      if (response.status === 404) return { ok: false, gone: true, cancel: false };
      if (response.ok) { const body = await response.json().catch(() => ({})); return { ok: true, gone: false, cancel: body?.cancel === true || body?.cancelled === true }; }
      if (response.status === 400) return { ok: false, gone: false, cancel: false };
    } catch { /* 다시 */ }
    if (attempt + 1 < tries) await sleep(500 * 2 ** attempt);
  }
  return { ok: false, gone: false, cancel: false };
}

const FAIL_NOTE = {
  no_gpu: "이 컴퓨터에는 쓸 수 있는 NVIDIA(CUDA) GPU가 없어 만들지 않았어요.",
  low_vram: "GPU 메모리가 8GB보다 적어 만들지 않았어요.",
  not_installed: `TripoSG가 설치돼 있지 않아요. ${INSTALL_HINT}`,
  out_of_memory: "만드는 도중에 GPU 메모리가 모자랐어요. 다른 프로그램(게임, 브라우저의 영상 등)을 닫고 다시 해 보세요.",
  timeout: "너무 오래 걸려 멈췄어요.",
  cancelled: "그만두었어요.",
  tool_error: "만들지 못했어요."
};

/**
 * 일 하나(kind "shape3d")를 처리한다. 사건을 약속대로 보낸다:
 *   started → (downloading_weights) → generating → converting → uploading → done | failed(code)
 * 오래 걸리는 단계에서는 같은 상태를 note(몇 분째)와 함께 다시 보내 소식을 잇는다.
 * @returns {Promise<{ ok: boolean, code?: string, uploadId?: string, note: string }>}
 */
export async function handleShape3d(job, { log = () => {}, signal, send, dir = shape3dDir(), status = shape3dStatus, run = runTool, upload = dalgrak.uploadBytes, python, timeouts = TIMEOUTS, keepFiles = false } = {}) {
  const jobId = job?.id ?? job?.jobId;
  const post = send ?? ((event, options) => postEvent(jobId, event, options));
  const stop = new AbortController();
  const outer = () => stop.abort("shutdown");
  if (signal?.aborted) outer(); else signal?.addEventListener("abort", outer, { once: true });
  const emit = async (state, extra = {}, options) => {
    const event = { type: "shape3d", state, ...(extra.note ? { note: String(extra.note).slice(0, LIMITS.note) } : {}), ...(extra.uploadId ? { uploadId: extra.uploadId } : {}), ...(extra.code ? { code: extra.code } : {}) };
    const answer = await Promise.resolve(post(event, options)).catch(() => null);
    // 서버가 그만두라고 했거나 그 일이 없어졌으면 하던 것을 멈춘다.
    if ((answer?.cancel || answer?.gone) && state !== "done" && state !== "failed") stop.abort("cancelled");
  };
  const alive = () => { if (stop.signal.aborted) throw new Shape3dFailure("cancelled", FAIL_NOTE.cancelled); };
  const beat = (state, text, work) => withHeartbeat({ heartbeatMs: timeouts.heartbeat, say: (note) => (stop.signal.aborted ? null : emit(state, { note })) }, text, work);
  const failed = (result, what) => {
    if (result.aborted || stop.signal.aborted) return new Shape3dFailure("cancelled", FAIL_NOTE.cancelled);
    if (result.timedOut) return new Shape3dFailure("timeout", `${what} 너무 오래 걸려 멈췄어요.`);
    if (isOutOfMemory(`${result.stderr}\n${result.stdout}`)) return new Shape3dFailure("out_of_memory", FAIL_NOTE.out_of_memory);
    const line = lastLine(result.stderr || result.stdout, dir);
    return tool(`${what} 실패했어요${line ? `: ${line}` : "."} 자세한 내용은 컴퓨터의 연결 앱 창에 있어요.`);
  };

  let work = null;
  try {
    await emit("started");
    alive();
    if (!jobId || typeof job.projectId !== "string" || !job.projectId) throw tool("어느 프로젝트의 일인지 알 수 없어요.");
    const image = checkImage(job.image);
    const faces = facesOf(job.options);
    // 사양이 안 되거나 설치가 안 됐으면 돌리지 않는다.
    const now = await status({ dir, python });
    if (now.state === "no_gpu" || now.state === "low_vram") throw new Shape3dFailure(now.state, now.reason ?? FAIL_NOTE[now.state]);
    const installed = readInstall(dir, { python });
    if (!installed || installed.torchCuda !== true) throw new Shape3dFailure("not_installed", now.state === "not_installed" && now.reason ? now.reason : FAIL_NOTE.not_installed);

    const p = pathsOf(dir);
    const py = python ?? { cmd: p.python, args: [] };
    mkdirSync(p.jobs, { recursive: true, mode: 0o700 });
    work = mkdtempSync(join(p.jobs, "job-"));
    const imagePath = join(work, `input.${image.ext}`);
    const glbPath = join(work, "out.glb");
    writeFileSync(imagePath, image.bytes, { mode: 0o600 });
    const env = toolEnv(dir);

    // 가중치가 없으면(설치 뒤에 지워졌으면) 먼저 받는다. 설치할 때 이미 허락받은 것과 같은 것이다.
    if (!TRIPOSG.weights.every((w) => existsSync(join(p.src, w.dir)))) {
      await emit("downloading_weights", { note: "모델 가중치를 받고 있어요. 수 GB라 오래 걸려요." });
      alive();
      if (!existsSync(p.weightsScript)) writeFileSync(p.weightsScript, WEIGHTS_SCRIPT, { mode: 0o600 });
      const fetched = await beat("downloading_weights", (m) => `모델 가중치를 받고 있어요 (${m}분째).`, run(py.cmd, [...py.args, p.weightsScript], { cwd: p.src, env, timeoutMs: timeouts.weights, signal: stop.signal }));
      if (fetched.code !== 0) { log(`가중치 받기 실패:\n${fetched.stderr.slice(-2000)}`); throw failed(fetched, "모델 가중치를 받다가"); }
    }

    await emit("generating", { note: `이 컴퓨터의 GPU(${now.gpu?.name ?? "GPU"})로 모양을 만들고 있어요. 몇 분 걸려요.` });
    alive();
    const made = await beat("generating", (m) => `모양을 만들고 있어요 (${m}분째).`, run(py.cmd, [...py.args, ...inferenceArgs({ image: imagePath, output: glbPath, faces })], { cwd: p.src, env, timeoutMs: timeouts.generate, signal: stop.signal }));
    if (made.code !== 0) { if (!made.aborted) log(`TripoSG 실행 실패:\n${made.stderr.slice(-2000)}`); throw failed(made, "모양을 만들다가"); }
    alive();

    await emit("converting");
    let glbBytes;
    try { if (statSync(glbPath).size > LIMITS.glbBytes) throw new Error("too big"); glbBytes = readFileSync(glbPath); }
    catch { throw tool("TripoSG가 결과 파일(GLB)을 만들지 않았거나 너무 커요."); }
    let mesh;
    try { mesh = glbToTriangles(glbBytes); } catch (error) { throw tool(error instanceof GlbError ? `만든 모양(GLB)을 읽지 못했어요: ${error.message}` : "만든 모양(GLB)을 읽지 못했어요."); }
    if (!mesh.triangles) throw tool("만든 모양 안에 삼각형이 없어요.");
    if (mesh.triangles > LIMITS.triangles) throw tool(`만든 모양의 삼각형이 ${mesh.triangles.toLocaleString("ko-KR")}개라 달그락에 올릴 수 없어요(40만 개까지). 면 수를 줄여 다시 만들어 주세요.`);
    const check = meshCheck(mesh.positions);
    const stl = stlFromTriangles(mesh.positions);
    if (stl.length > LIMITS.stlBytes) throw tool(`만든 STL이 ${(stl.length / 1_000_000).toFixed(1)}MB라 달그락에 올릴 수 없어요(8MB까지). 면 수를 줄여 다시 만들어 주세요.`);
    const note = meshNote(check);
    if (keepFiles) writeFileSync(join(work, "out.stl"), stl);
    alive();

    await emit("uploading");
    alive();
    const uploadId = await uploadStl({ projectId: job.projectId, name: stlName(image.name), bytes: stl, origin: originOf(image.name), upload, signal: stop.signal });
    await emit("done", { uploadId, note }, { tries: 4 });
    log(`그림으로 외형 만들기 완료: ${note}`);
    return { ok: true, uploadId, note };
  } catch (error) {
    const code = stop.signal.aborted ? "cancelled" : error instanceof Shape3dFailure ? error.code : "tool_error";
    const note = code === "cancelled" ? FAIL_NOTE.cancelled : error instanceof Shape3dFailure ? error.message : FAIL_NOTE.tool_error;
    if (!(error instanceof Shape3dFailure)) log(`그림으로 외형 만들기에서 문제가 났어요: ${error?.message ?? error}`);
    log(`그림으로 외형 만들기 실패: ${code}`);
    await emit("failed", { code, note }, { tries: 4 });
    return { ok: false, code, note };
  } finally {
    signal?.removeEventListener("abort", outer);
    // 그림과 중간 파일은 일이 끝나면 지운다.
    if (work && !keepFiles) { try { rmSync(work, { recursive: true, force: true }); } catch { /* 다음 설치·지우기 때 지워진다 */ } }
  }
}
