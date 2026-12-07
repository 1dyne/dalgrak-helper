#!/usr/bin/env node
// 시험용 가짜 python. 진짜 TripoSG나 PyTorch는 돌리지 않는다.
//   -c <코드>                 버전(FAKE_PY_VERSION, 기본 3.10.14)을, 코드에 torch가 있으면 "2.5.1+cu121 True"(FAKE_TORCH_CUDA=0이면 False)를 찍는다
//   -m venv <폴더>            폴더를 만든다
//   -m pip …                  아무것도 받지 않는다 (FAKE_PIP_FAIL=1이면 실패)
//   <…fetch_weights.py>       pretrained_weights 폴더를 만든다 (FAKE_WEIGHTS=fail이면 실패)
//   -m scripts.inference_triposg --image-input … --output-path … --faces N
//       FAKE_MODE: ok(기본, 정육면체 GLB) | open(면 하나가 빠진 GLB) | oom | fail | hang | junk(GLB가 아닌 파일) | none(파일을 안 만듦)
// FAKE_LOG: 받은 인자를 한 줄씩 적는 파일
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { CUBE, makeGlb } from "./glb-fixture.mjs";

const args = process.argv.slice(2);
const log = (entry) => { if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(entry)}\n`); };
log({ python: args, cwd: process.cwd(), env: { HF_ENDPOINT: process.env.HF_ENDPOINT ?? null, PIP_CONFIG_FILE: process.env.PIP_CONFIG_FILE ?? null, PIP_EXTRA_INDEX_URL: process.env.PIP_EXTRA_INDEX_URL ?? null, HF_HOME: process.env.HF_HOME ?? null } });
const value = (name) => args[args.indexOf(name) + 1];

if (args[0] === "-c") {
  console.log(args[1].includes("torch") ? `2.5.1+cu121 ${process.env.FAKE_TORCH_CUDA === "0" ? "False" : "True"}` : process.env.FAKE_PY_VERSION ?? "3.10.14");
} else if (args[0] === "-m" && args[1] === "venv") {
  mkdirSync(args[2], { recursive: true });
} else if (args[0] === "-m" && args[1] === "pip") {
  if (process.env.FAKE_PIP_FAIL === "1") { console.error("ERROR: Could not find a version that satisfies the requirement"); process.exit(1); }
} else if (args[0]?.endsWith("fetch_weights.py")) {
  if (process.env.FAKE_WEIGHTS === "fail") { console.error("ConnectionError: could not reach huggingface.co"); process.exit(1); }
  mkdirSync("pretrained_weights/TripoSG", { recursive: true }); mkdirSync("pretrained_weights/RMBG-1.4", { recursive: true });
  console.log("weights ok");
} else if (args[0] === "-m" && args[1] === "scripts.inference_triposg") {
  const mode = process.env.FAKE_MODE ?? "ok";
  if (!existsSync(value("--image-input"))) { console.error("FileNotFoundError: image"); process.exit(1); }
  if (mode === "hang") { setInterval(() => {}, 1000); }
  else if (mode === "oom") { console.error("Traceback (most recent call last):\n  File \"x.py\", line 1\ntorch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB. GPU 0 has a total capacity of 7.78 GiB"); process.exit(1); }
  else if (mode === "fail") { console.error(`Traceback (most recent call last):\nRuntimeError: something broke in ${process.cwd()}/triposg`); process.exit(1); }
  else if (mode === "junk") { writeFileSync(value("--output-path"), "this is not a glb file at all"); console.log("Mesh saved"); }
  else if (mode === "none") { console.log("Mesh saved"); }
  else { writeFileSync(value("--output-path"), makeGlb(mode === "open" ? { indices: CUBE.indices.slice(3) } : {})); console.log(`Mesh saved to ${value("--output-path")}`); }
} else { console.error(`fake python: 모르는 인자 ${args.join(" ")}`); process.exit(2); }
