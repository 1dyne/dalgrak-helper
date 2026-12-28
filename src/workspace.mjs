import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { sha256 } from "./approvals.mjs";
import { read, write } from "./store.mjs";

// 프로젝트 작업 폴더. 달그락 프로젝트마다 이 컴퓨터의 정해진 폴더 하나가 있고, Claude Code와 Codex가
// 둘 다 그 안에서 일한다. 폴더와 그 안의 파일은 사용자의 것이고, 턴이 끝나도 남는다.
//
//   ~/Dalgrak/<프로젝트 이름>/
//     DALGRAK.md            달그락의 설계를 옮겨 적은 것(보드·핀·데이터 약속·전원). 턴마다 새로 쓴다
//     SPEC.md CLAUDE.md AGENTS.md   write_dev_spec이 만든 것(서버가 내려 줄 때)
//     dalgrak/              boards.json, contract.h, contract.ts 등 설계에서 온 참고 파일
//     firmware/<보드>/      보드마다 하나씩. 펌웨어
//     linux/<기기>/         리눅스 기기(라즈베리 파이 등)마다 하나씩. 설정·서비스 파일과 install.sh
//     .dalgrak/             연결 앱의 기록(지난번 설계의 지문, 빌드 결과, 백업). 사람이 볼 일은 없다

const MAP_FILE = "workspaces.json";
export const workRoot = () => process.env.DALGRAK_WORK_DIR || join(homedir(), "Dalgrak");
const safeName = (raw) => String(raw).replace(/[\\/:*?"<>|\r\n\t]/g, "-").replace(/^\.+/, "").trim().slice(0, 60) || "project";
const readJson = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };

/**
 * 프로젝트의 작업 폴더. 한 번 정해지면 프로젝트 이름이 바뀌어도 같은 폴더를 쓴다(프로젝트 ID로 기억).
 * 이름이 같은 다른 프로젝트가 이미 그 폴더를 쓰고 있으면 ID 앞 여덟 글자를 붙인 폴더를 쓴다.
 */
export function projectDir(job, root = workRoot()) {
  const id = job.projectId ?? null;
  const map = id ? read(MAP_FILE) ?? {} : {};
  const remembered = id ? map[id] : null;
  if (remembered && remembered.root === root && existsSync(remembered.dir)) return remembered.dir;
  let dir = join(root, safeName(job.projectName || job.projectId || "새 프로젝트"));
  if (id) {
    const owner = readJson(join(dir, ".dalgrak", "project.json"))?.projectId;
    if (owner && owner !== id) dir = `${dir}-${String(id).slice(0, 8)}`;
  }
  mkdirSync(dir, { recursive: true });
  if (id) {
    mkdirSync(join(dir, ".dalgrak"), { recursive: true });
    if (!existsSync(join(dir, ".dalgrak", "project.json"))) writeFileSync(join(dir, ".dalgrak", "project.json"), JSON.stringify({ projectId: id, name: job.projectName ?? null, createdAt: new Date().toISOString() }, null, 2));
    write(MAP_FILE, { ...map, [id]: { root, dir } });
  }
  return dir;
}

// ── 이번 턴에 만들어지거나 바뀐 파일 ─────────────────────────────────────────

const SKIP_DIRS = new Set(["node_modules", ".git", ".codex", ".claude", ".dalgrak", ".pio", "__pycache__", ".venv", "dist", "build"]);
export function snapshot(dir, limit = 5000) {
  const seen = new Map();
  const walk = (current) => {
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (seen.size >= limit) return;
      const full = join(current, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(full); }
      else if (entry.isFile()) { try { const s = statSync(full); seen.set(relative(dir, full).split(sep).join("/"), `${s.mtimeMs}:${s.size}`); } catch { /* 사라진 파일 */ } }
    }
  };
  walk(dir);
  return seen;
}
export const changedFiles = (before, after) => [...after.keys()].filter((path) => before.get(path) !== after.get(path)).sort();
export const removedFiles = (before, after) => [...before.keys()].filter((path) => !after.has(path)).sort();

// ── 보드 ────────────────────────────────────────────────────────────────────

const ESP32_URL = "https://espressif.github.io/arduino-esp32/package_esp32_index.json";
const RP2040_URL = "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json";
/** 달그락 서버의 보드 표(apps/web/lib/firmware-shared.ts)와 같은 FQBN. 서버가 보드 정보를 내려 주면 그쪽을 쓴다 */
const BOARD_TABLE = [
  { match: /raspberry\s*pi(?!\s*pico)|라즈베리\s*파이(?!\s*피코)|jetson|orange\s*pi|radxa|rock\s*(pi|\d)|beaglebone|luckfox|milk-?v|리눅스|linux/i, kind: "linux" },
  { match: /atom\s*s3/i, kind: "mcu", fqbn: "esp32:esp32:m5stack_atoms3:CDCOnBoot=cdc,PartitionScheme=default_8MB", core: "esp32:esp32", coreUrl: ESP32_URL, baud: 115200 },
  { match: /xiao.*esp32[-\s]?s3/i, kind: "mcu", fqbn: "esp32:esp32:XIAO_ESP32S3", core: "esp32:esp32", coreUrl: ESP32_URL, baud: 115200 },
  { match: /xiao.*esp32[-\s]?c3/i, kind: "mcu", fqbn: "esp32:esp32:XIAO_ESP32C3", core: "esp32:esp32", coreUrl: ESP32_URL, baud: 115200 },
  { match: /esp32.*(devkit|wroom)|devkit\s*v1/i, kind: "mcu", fqbn: "esp32:esp32:esp32", core: "esp32:esp32", coreUrl: ESP32_URL, baud: 115200 },
  { match: /arduino\s*uno|\buno\s*r3\b/i, kind: "mcu", fqbn: "arduino:avr:uno", core: "arduino:avr", coreUrl: null, baud: 9600 },
  { match: /arduino\s*nano(?!\s*(33|esp|every|rp))/i, kind: "mcu", fqbn: "arduino:avr:nano:cpu=atmega328", core: "arduino:avr", coreUrl: null, baud: 9600 },
  { match: /pico\s*w|피코\s*w/i, kind: "mcu", fqbn: "rp2040:rp2040:rpipicow", core: "rp2040:rp2040", coreUrl: RP2040_URL, baud: 115200 },
  { match: /raspberry\s*pi\s*pico|라즈베리\s*파이\s*피코|\bpico\b/i, kind: "mcu", fqbn: "rp2040:rp2040:rpipico", core: "rp2040:rp2040", coreUrl: RP2040_URL, baud: 115200 },
  // 아래는 보드인 것은 알지만 FQBN을 확인하지 못한 것. 지어내지 않고 null로 둔다.
  { match: /esp32|esp8266|stm32|nrf52|teensy|arduino|feather|seeeduino|attiny|m5stack|m5stick|wemos|nodemcu/i, kind: "mcu", fqbn: null, core: null, coreUrl: null, baud: null }
];
export const slugOf = (text) => String(text).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "board";

/**
 * 이 프로젝트의 보드들과 보드별 하위 폴더. 마이크로컨트롤러 보드는 firmware/<이름>/, 리눅스 기기는 linux/<이름>/.
 * @param {{ board?: string|null, components?: Array<{ref:string, valueOrModel:string}> }} design
 * @param {Array<object>|null} serverBoards 서버(POST /api/helper/workspace)가 내려 준 보드 목록:
 *   { name, id, ref, kind: "mcu"|"linux", fqbn, core, coreUrl, coreVersion, baud }. 모르는 값은 null로 온다.
 *   부품 카드로 찾은 보드(id가 있음)가 있으면 그대로 따른다: 폴더 이름은 카드 id에서, 컴파일 정보는 서버의 값(null이면 null 그대로).
 *   빈 배열(회로 없음)이거나, 카드로 찾지 못해 설계도의 보드 이름만 알려 준 것(id: null, 컴파일 정보 전부 null)뿐이면
 *   이 앱의 표로 찾는다. 이 앱의 표로도 찾지 못하면 서버가 알려 준 이름을 그대로 쓴다.
 */
export function boardsOf(design, serverBoards = null) {
  const found = [];
  const add = (name, info, ref = null) => {
    const kind = info.kind === "linux" ? "linux" : "mcu";
    let slug = slugOf(info.id ?? name); const taken = new Set(found.map((b) => b.slug));
    for (let n = 2; taken.has(slug); n++) slug = `${slugOf(info.id ?? name).slice(0, 29)}_${n}`;
    found.push({ slug, name: String(name).slice(0, 80), ref, kind, folder: `${kind === "linux" ? "linux" : "firmware"}/${slug}`, fqbn: info.fqbn ?? null, core: info.core ?? null, coreUrl: info.coreUrl ?? null, coreVersion: info.coreVersion ?? null, baud: info.baud ?? null });
  };
  const given = (Array.isArray(serverBoards) ? serverBoards : []).filter((b) => b && typeof b === "object" && typeof b.name === "string" && b.name.trim()).slice(0, 8);
  const text = (value) => (typeof value === "string" && value ? value : null);
  const addGiven = (b) => add(b.name, { id: text(b.id), kind: b.kind, fqbn: text(b.fqbn), core: text(b.core), coreUrl: text(b.coreUrl), coreVersion: text(b.coreVersion), baud: Number.isInteger(b.baud) ? b.baud : null }, text(b.ref));
  if (given.some((b) => text(b.id))) { for (const b of given) addGiven(b); return found; }
  const lookup = (text) => BOARD_TABLE.find((row) => row.match.test(String(text ?? "")));
  for (const c of design.components ?? []) { const info = lookup(c.valueOrModel); if (info && !found.some((b) => b.name === c.valueOrModel)) add(c.valueOrModel, info, c.ref); }
  // 부품 목록에서 보드를 찾지 못했으면 설계도의 보드 이름을 쓴다("A + B"처럼 여럿이면 나눈다).
  if (!found.length && design.board) for (const part of String(design.board).split(/\s*(?:\+|,|&| 와 | 과 )\s*/).filter(Boolean)) add(part, lookup(part) ?? { kind: "mcu" });
  if (!found.length) for (const b of given) addGiven(b);
  return found.slice(0, 8);
}

// ── 설계 내려놓기 ────────────────────────────────────────────────────────────

const DROP_KEYS = new Set(["at", "updatedAt", "createdAt", "runs", "id"]);
/** 지문을 낼 때 쓰는 글: 키 순서를 맞추고, 시각처럼 설계가 아닌 값은 뺀다 */
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter((k) => !DROP_KEYS.has(k)).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

/** get_project의 결과에서 코드와 맞물리는 설계만 고른다. 없는 값은 null로 둔다(지어내지 않는다) */
export function designOf(summary) {
  const s = summary ?? {};
  return {
    project: { id: s.id ?? null, name: s.name ?? null, oneLiner: s.oneLiner ?? null, phase: s.phase ?? null },
    circuitStatus: s.circuit?.status ?? null,
    circuitApprovedAt: s.approvals?.circuit ?? null,
    board: s.circuit?.board ?? null,
    supplyVoltage: s.circuit?.supplyVoltage ?? null,
    components: (s.circuit?.components ?? []).map((c) => ({ ref: c.ref, valueOrModel: c.valueOrModel })),
    nets: [...(s.circuit?.nets ?? [])],
    dataContract: s.dataContract ?? null,
    dataContractFindings: s.dataContractFindings ?? [],
    power: s.power ?? null,
    firmwareNotes: s.firmware?.notes ?? null,
    lastFlash: s.firmware?.lastFlash ?? null,
    blockedChecks: s.blockedChecks ?? [],
    openTasks: (s.openTasks ?? []).slice(0, 12)
  };
}

const SECTIONS = {
  board: { title: "보드", pick: (d) => ({ board: d.board, supplyVoltage: d.supplyVoltage }), check: "보드 종류에 맞춘 설정(FQBN, platformio.ini의 board, 보드별 폴더 이름)과 동작 전압에 맞춘 코드(ADC 기준 전압, 로직 레벨)를 다시 확인하세요." },
  parts: { title: "부품", pick: (d) => d.components, check: "바뀐 부품의 드라이버·라이브러리(#include)와 초기화 코드를 다시 확인하세요." },
  pins: { title: "핀 연결", pick: (d) => d.nets, check: "코드에서 핀 번호를 정한 곳(#define, const int …_PIN, pinMode, Wire.begin·SPI 핀, gpiozero·RPi.GPIO의 핀 번호)을 DALGRAK.md의 '핀 연결'과 다시 맞춰 보세요." },
  contract: { title: "데이터 약속", pick: (d) => d.dataContract, check: "보내고 읽는 줄을 만드는 코드(Serial.print, parseLine, make_*)와 통신 속도(Serial.begin)를 다시 확인하세요. contract.h·contract.ts가 있으면 새것으로 바꿔 쓰세요." },
  power: { title: "전원 조건", pick: (d) => d.power, check: "절전(sleep)·측정 주기·전압을 읽는 코드와, 전원이 약할 때의 동작을 다시 확인하세요." },
  spec: { title: "SW 명세(SPEC.md)", pick: (d, files) => (files ?? []).map((f) => [f.filename, sha256(f.content)]), check: "SPEC.md의 기능과 완료 기준을 다시 읽고, 이미 만든 코드가 새 명세와 맞는지 확인하세요." }
};

const listDiff = (before = [], after = []) => ({ added: after.filter((x) => !before.includes(x)), removed: before.filter((x) => !after.includes(x)) });

/** 지난번 내려놓은 설계와 견주어 바뀐 곳을 찾는다 */
export function designChanges(previous, design, files) {
  if (!previous?.sections) return [];
  const changes = [];
  for (const [key, section] of Object.entries(SECTIONS)) {
    const now = sha256(stable(section.pick(design, files)));
    if (previous.sections[key] === now) continue;
    // 서버가 명세 파일을 내려 주지 않은 턴에는 명세가 "없어졌다"고 하지 않는다.
    if (key === "spec" && files === null) continue;
    const detail = [];
    if (key === "pins") { const d = listDiff(previous.nets ?? [], design.nets); detail.push(...d.added.slice(0, 10).map((x) => `새로 생기거나 바뀐 연결: ${x}`), ...d.removed.slice(0, 10).map((x) => `없어진 연결: ${x}`)); }
    if (key === "parts") { const d = listDiff(previous.parts ?? [], design.components.map((c) => `${c.ref} ${c.valueOrModel}`)); detail.push(...d.added.slice(0, 10).map((x) => `새로 생기거나 바뀐 부품: ${x}`), ...d.removed.slice(0, 10).map((x) => `없어진 부품: ${x}`)); }
    if (key === "board") detail.push(`지금: ${design.board ?? "확인하지 못함"} · 동작 전압 ${design.supplyVoltage ?? "확인하지 못함"}`);
    changes.push({ section: key, title: section.title, check: section.check, detail });
  }
  return changes;
}

/** 지침에 넣을 글: 설계가 바뀌었어요, 코드의 이 부분을 다시 확인하세요 */
export function changeNote(changes) {
  if (!changes.length) return "";
  return [
    "# 설계가 바뀌었어요",
    "지난번 코드 작업 뒤에 달그락 대장간의 설계가 바뀌었어요. 새 설계는 작업 폴더의 DALGRAK.md에 있어요. 이번 일을 하기 전에 코드의 아래 부분을 다시 확인하세요.",
    ...changes.map((c) => [`- 바뀐 것: ${c.title}. ${c.check}`, ...c.detail.map((d) => `  - ${d}`)].join("\n")),
    "확인한 것과 고친 것은 log_dev_progress로 달그락에 남겨 주세요. 설계와 코드가 서로 맞지 않는데 설계 쪽이 틀린 것 같으면 코드를 설계에 억지로 맞추지 말고, 사용자에게 알리고 달그락에 변경 제안으로 남겨 주세요."
  ].join("\n");
}

const orUnknown = (value) => (value === null || value === undefined || value === "" ? "확인하지 못함" : String(value));

/** 작업 폴더에 내려놓는 설계 글 */
export function designDoc(design, boards, { changes = [], syncedAt = new Date().toISOString(), serverFiles = null, skipped = [] } = {}) {
  const dc = design.dataContract;
  const lines = [
    `# ${design.project.name ?? "달그락 프로젝트"} · 달그락 대장간의 설계`,
    "",
    "> 이 파일은 달그락 연결 앱이 턴을 시작할 때마다 달그락 대장간의 설계를 옮겨 새로 써요. 직접 고치지 마세요(다음 턴에 덮어써요).",
    `> 내려놓은 때: ${syncedAt} · 달그락 프로젝트 ID: ${orUnknown(design.project.id)} · 단계: ${orUnknown(design.project.phase)}`,
    "> 여기 없는 값은 달그락에 아직 없는 값이에요. 지어내지 말고 '확인하지 못함'으로 두고 사용자에게 물어보세요.",
    ""
  ];
  if (changes.length) lines.push(changeNote(changes).replace(/^# /, "## "), "");
  lines.push("## 보드", `- 설계도의 보드: ${orUnknown(design.board)}`, `- 동작 전압: ${orUnknown(design.supplyVoltage)}`, `- 회로 상태: ${orUnknown(design.circuitStatus)}${design.circuitApprovedAt ? ` · 사람이 승인함 (${design.circuitApprovedAt})` : " · 아직 사람이 승인하지 않았어요. 핀이 바뀔 수 있어요."}`, "");
  if (design.blockedChecks.length) lines.push("### 회로에 꼭 고칠 문제가 남아 있어요", ...design.blockedChecks.map((c) => `- ${c}`), "");
  lines.push("## 보드별 폴더");
  if (!boards.length) lines.push("- 보드를 확인하지 못했어요. 회로(설계도)가 아직 없을 수 있어요. 펌웨어를 만들기 전에 사용자에게 보드를 물어보세요.");
  for (const b of boards) lines.push(`- \`${b.folder}/\` · ${b.name}${b.ref ? ` (${b.ref})` : ""} · ${b.kind === "linux" ? "리눅스 기기: 설정·서비스 파일과 install.sh를 여기에 둬요" : `펌웨어: Arduino 스케치면 \`${b.folder}/${b.slug}.ino\`로 시작해요 · FQBN ${orUnknown(b.fqbn)}${b.baud ? ` · 시리얼 ${b.baud}` : ""}`}`);
  lines.push("", "## 부품", ...(design.components.length ? design.components.map((c) => `- ${c.ref}: ${c.valueOrModel}`) : ["- 확인하지 못함 (회로가 아직 없어요)"]), "");
  lines.push("## 핀 연결", ...(design.nets.length ? design.nets.map((n) => `- ${n}`) : ["- 확인하지 못함 (회로가 아직 없어요). 핀 번호를 지어내지 마세요."]), "");
  lines.push("## 데이터 약속 (보드와 앱이 주고받는 한 줄 메시지)");
  if (!dc) lines.push("- 아직 정해지지 않았어요. 보드와 앱이 데이터를 주고받는다면 먼저 달그락에서 set_data_contract로 정해야 해요.");
  else {
    lines.push(`- 방식: ${orUnknown(dc.transport)} · 형식: ${orUnknown(dc.format)} · 통신 속도: ${orUnknown(dc.baud)}`);
    for (const m of dc.messages ?? []) lines.push(`- ${m.direction === "app_to_device" ? "앱 → 보드" : "보드 → 앱"} \`${m.prefix ?? ""}\` ${m.description ?? ""}${m.every ? ` (${m.every})` : ""}`, ...(m.fields ?? []).map((f) => `  - ${f.name}: ${f.type ?? ""}${f.unit ? ` ${f.unit}` : ""}${f.min !== undefined && f.min !== null || f.max !== undefined && f.max !== null ? ` (${f.min ?? ""}~${f.max ?? ""})` : ""}`), `  - 예시: \`${m.example ?? ""}\``);
    if ((design.dataContractFindings ?? []).length) lines.push("- 달그락이 찾은 어긋남:", ...design.dataContractFindings.slice(0, 10).map((f) => `  - ${typeof f === "string" ? f : f.message ?? f.text ?? JSON.stringify(f)}`));
  }
  lines.push("", "## 전원 조건", design.power ? `\`\`\`json\n${JSON.stringify(design.power, null, 2).slice(0, 4000)}\n\`\`\`` : "- 확인하지 못함 (전원 계산이 아직 없어요)", "");
  if (design.firmwareNotes) lines.push("## 지금 펌웨어 설명 (달그락에 적힌 것)", `\`\`\`json\n${JSON.stringify(design.firmwareNotes, null, 2).slice(0, 4000)}\n\`\`\``, "");
  if (design.openTasks.length) lines.push("## 사람이 할 일로 남아 있는 것", ...design.openTasks.map((t) => `- ${t.title}: ${t.plain ?? ""}`), "");
  lines.push("## 함께 내려놓은 파일", ...(serverFiles?.length ? serverFiles.map((f) => `- \`${f.path}\``) : ["- SPEC.md·CLAUDE.md·AGENTS.md는 이번에 내려받지 못했어요(아직 write_dev_spec으로 만들지 않았거나, 달그락 서버가 내려 주지 않아요). 필요한 내용은 달그락 도구 get_project로 확인하세요."]), "");
  // 서버가 상한 때문에 빼거나 이 앱이 놓지 못한 파일. 말없이 빼지 않는다.
  if (skipped.length) lines.push("## 받지 못한 파일", "아래 파일은 이번에 작업 폴더에 놓지 못했어요. 이 파일의 내용을 짐작해 쓰지 말고, 필요하면 달그락 도구 get_project로 확인하거나 사용자에게 물어보세요.", ...skipped.map((f) => `- \`${f.filename}\` · ${f.why}`), "");
  return `${lines.join("\n")}\n`;
}

const ROOT_FILES = new Set(["SPEC.md", "CLAUDE.md", "AGENTS.md"]);
const FILE_OK = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const MAX_FILE_BYTES = 200_000;
const MAX_FILES = 30;
const oneLine = (value, n) => String(value ?? "").replace(/[`\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

/**
 * 서버가 내려 준 파일 가운데 작업 폴더에 놓을 것과, 놓지 못한 것(이유와 함께).
 * 서버의 skipped([{ filename, why }])에 이 앱이 거른 것을 더한다.
 */
export function sortFiles(fetched) {
  const files = []; const skipped = [];
  const skip = (filename, why) => { if (skipped.length < MAX_FILES) skipped.push({ filename: oneLine(filename, 100) || "(이름 없음)", why: oneLine(why, 200) || "이유를 확인하지 못함" }); };
  for (const s of Array.isArray(fetched?.skipped) ? fetched.skipped : []) if (s && typeof s === "object") skip(s.filename, s.why);
  for (const f of Array.isArray(fetched?.files) ? fetched.files : []) {
    if (!f || typeof f !== "object") continue;
    if (!placeOf(f.filename)) skip(f.filename, "파일 이름을 작업 폴더에 둘 수 없어요");
    else if (typeof f.content !== "string") skip(f.filename, "내용이 글이 아니에요");
    else if (Buffer.byteLength(f.content) > MAX_FILE_BYTES) skip(f.filename, `파일 하나의 상한(${MAX_FILE_BYTES.toLocaleString("ko-KR")}바이트)을 넘어요`);
    else if (files.some((x) => x.filename === f.filename)) skip(f.filename, "같은 이름의 파일이 두 번 왔어요");
    else if (files.length >= MAX_FILES) skip(f.filename, `한 번에 ${MAX_FILES}개까지만 놓아요`);
    else files.push({ filename: f.filename, content: f.content });
  }
  return { files, skipped };
}

/** 서버가 내려 준 파일을 놓을 자리. 이상한 이름이면 null */
export function placeOf(filename) {
  if (typeof filename !== "string" || !FILE_OK.test(filename) || filename.includes("..")) return null;
  return ROOT_FILES.has(filename) ? filename : `dalgrak/${filename}`;
}

function writeAtomic(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

/**
 * 턴을 시작할 때 달그락의 설계를 작업 폴더에 최신으로 내려놓는다.
 * @param {{ job: object, dir: string, callData: (name: string, args: object) => Promise<{ok:boolean, text:string, data:object|null}>,
 *   fetchFiles?: (projectId: string) => Promise<{ files: Array<{filename:string, content:string}>, boards?: Array<object>|null, skipped?: Array<{filename:string, why:string}> }|null>, now?: () => Date }} options
 *   fetchFiles: 서버의 POST /api/helper/workspace 응답. 서버가 이 길을 모르면(404) null
 * @returns {Promise<{ ok: boolean, design: object|null, boards: Array<object>, changes: Array<object>, note: string, first: boolean, written: string[], skipped: Array<{filename:string, why:string}>, problem: string, commit: () => void }>}
 */
export async function syncDesign({ job, dir, callData, fetchFiles = async () => null, now = () => new Date() }) {
  const none = { ok: false, design: null, boards: [], changes: [], note: "", first: false, written: [], skipped: [], problem: "", commit: () => {} };
  if (!job.projectId) return none;
  const result = await callData("get_project", { projectId: job.projectId }).catch((error) => ({ ok: false, text: String(error?.message ?? error), data: null }));
  if (!result.ok || !result.data) return { ...none, problem: `달그락 대장간에서 설계를 읽지 못했어요 (${String(result.text ?? "").split("\n")[0].slice(0, 160)}). 작업 폴더의 DALGRAK.md는 지난번 것이라 지금 설계와 다를 수 있어요.` };
  const design = designOf(result.data);
  const fetched = await fetchFiles(job.projectId).catch(() => null);
  const sorted = fetched ? sortFiles(fetched) : null;
  const files = sorted ? sorted.files : null;
  const skipped = sorted ? sorted.skipped : [];
  const boards = boardsOf(design, fetched?.boards ?? null);
  const statePath = join(dir, ".dalgrak", "state.json");
  const previous = readJson(statePath);
  const changes = designChanges(previous, design, files);
  mkdirSync(join(dir, ".dalgrak"), { recursive: true });
  mkdirSync(join(dir, "dalgrak"), { recursive: true });
  const written = [];
  // 서버의 파일: 서버 쪽 내용이 바뀌었을 때만 덮어쓴다. 그 사이 이 컴퓨터에서 고친 것이 있으면 백업해 둔다.
  const fileHashes = { ...(previous?.files ?? {}) };
  const placed = [];
  for (const f of files ?? []) {
    const path = placeOf(f.filename); const full = join(dir, path); const hash = sha256(f.content);
    placed.push({ path });
    const local = existsSync(full) ? readFileSync(full, "utf8") : null;
    if (local !== null && fileHashes[path] === hash) continue;
    if (local !== null && sha256(local) !== hash && fileHashes[path] !== sha256(local)) {
      mkdirSync(join(dir, ".dalgrak", "backup"), { recursive: true });
      writeFileSync(join(dir, ".dalgrak", "backup", `${f.filename}.${now().toISOString().replace(/[:.]/g, "-")}`), local);
    }
    if (local !== f.content) { writeAtomic(full, f.content); written.push(path); }
    fileHashes[path] = hash;
  }
  for (const b of boards) mkdirSync(join(dir, ...b.folder.split("/")), { recursive: true });
  writeAtomic(join(dir, "dalgrak", "boards.json"), `${JSON.stringify(boards, null, 2)}\n`);
  const doc = designDoc(design, boards, { changes, syncedAt: now().toISOString(), serverFiles: files ? placed : null, skipped });
  writeAtomic(join(dir, "DALGRAK.md"), doc);
  written.push("DALGRAK.md");
  const sections = Object.fromEntries(Object.entries(SECTIONS).map(([key, s]) => [key, key === "spec" && files === null ? previous?.sections?.spec ?? sha256(stable([])) : sha256(stable(s.pick(design, files)))]));
  const next = { projectId: job.projectId, syncedAt: now().toISOString(), sections, nets: design.nets, parts: design.components.map((c) => `${c.ref} ${c.valueOrModel}`), files: fileHashes };
  // 바뀐 곳 알림은 턴이 끝까지 됐을 때만 "전했다"고 적는다. 턴이 실패하면 다음 턴에 다시 알린다.
  return { ok: true, design, boards, changes, note: changeNote(changes), first: !previous, written, skipped, problem: "", commit: () => { if (String(readJson(statePath)?.syncedAt ?? "") > next.syncedAt) return; /* 함께 일한 달그락이 더 새 설계를 받아 적었다 */ writeAtomic(statePath, `${JSON.stringify(next, null, 2)}\n`); } };
}

// ── 턴에서 한 일의 기록 ─────────────────────────────────────────────────────

/** 한 턴 동안 무엇을 실행했는지 모은다 */
export function newActivity() {
  return { commands: [], ops: [], denied: [], edits: new Set(), dalgrakTools: [] };
}

const clip = (text, n) => { const s = String(text ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/** 화면에 보일 구조(서버가 받으면 그대로 보낸다) */
export function activityData({ activity, changed = [], removed = [], dir }) {
  return {
    dir,
    commands: activity.commands.slice(0, 60).map((c) => ({ command: clip(c.command, 300), by: c.by ?? "ai" })),
    ops: activity.ops.slice(0, 40).map((o) => ({ op: o.op, ok: o.ok, summary: clip(o.summary, 300) })),
    denied: activity.denied.slice(0, 20).map((d) => ({ what: clip(d.what, 300), why: clip(d.why, 200) })),
    files: changed.slice(0, 200), removed: removed.slice(0, 100)
  };
}

/** 답의 끝에 붙이는 글: 실행한 명령, 연결 앱이 한 일, 막은 것, 바뀐 파일 */
export function activityText(data, { uploaded = [] } = {}) {
  const lines = [];
  if (data.ops.length) lines.push(`연결 앱이 한 일\n${data.ops.map((o) => `- ${o.ok ? "✓" : "✗"} ${o.summary}`).join("\n")}`);
  if (data.commands.length) lines.push(`실행한 명령 (작업 폴더 안에서)\n${data.commands.slice(0, 25).map((c) => `- \`${c.command.replace(/`/g, "'")}\``).join("\n")}${data.commands.length > 25 ? `\n- … 그 밖에 ${data.commands.length - 25}개` : ""}`);
  if (data.denied.length) lines.push(`하지 않은 것 (막았거나 허락을 받지 못했어요)\n${data.denied.map((d) => `- \`${d.what.replace(/`/g, "'")}\` · ${d.why}`).join("\n")}`);
  if (data.files.length) lines.push(`만들거나 바꾼 파일 (내 컴퓨터의 ${data.dir})\n${data.files.slice(0, 30).map((p) => `- ${p}${uploaded.includes(p.split("/").pop()) ? " · 달그락 대장간에도 올렸어요" : ""}`).join("\n")}${data.files.length > 30 ? `\n- … 그 밖에 ${data.files.length - 30}개` : ""}`);
  if (data.removed.length) lines.push(`지워진 파일\n${data.removed.slice(0, 20).map((p) => `- ${p}`).join("\n")}`);
  return lines.join("\n\n");
}

/** AI에게 주는 작업 폴더 규칙(두 엔진 공통) */
export function workspaceRules({ dir, boards, sync, engine }) {
  const mcu = boards.filter((b) => b.kind === "mcu"); const linux = boards.filter((b) => b.kind === "linux");
  return [
    "# 이 대화의 작업 방식 (코드 작업)",
    `- 작업 폴더는 ${dir} 이에요. 이 프로젝트 전용 폴더이고 사용자의 것이에요. 파일은 모두 이 폴더 안에만 만들고 고쳐요. 폴더 밖의 파일은 쓰지 않아요.`,
    "- 일을 시작하기 전에 작업 폴더의 DALGRAK.md를 읽어요. 달그락 대장간의 설계(보드, 핀 연결, 데이터 약속, 전원 조건)가 들어 있어요. SPEC.md·CLAUDE.md·AGENTS.md가 있으면 함께 읽어요. 코드의 핀 번호·통신 속도·메시지 형식은 반드시 여기서 가져오고, 없는 값은 지어내지 말고 사용자에게 물어요.",
    "- DALGRAK.md와 dalgrak/ 폴더의 파일은 고치지 않아요(턴마다 달그락의 설계로 덮어써요). 설계를 바꿔야 하면 달그락 도구로 변경을 제안해요.",
    boards.length > 1 ? `- 이 프로젝트는 보드가 여러 개예요. 보드마다 폴더를 나눠요: ${boards.map((b) => `${b.folder}/ (${b.name})`).join(", ")}. 한 보드의 코드를 다른 보드의 폴더에 섞지 않아요.` : boards.length ? `- 코드는 ${boards[0].folder}/ (${boards[0].name}) 아래에 둬요.` : "- 아직 보드를 확인하지 못했어요. 펌웨어를 만들기 전에 사용자에게 보드를 물어요.",
    mcu.length ? `- 펌웨어 컴파일·보드 올리기·시리얼 읽기는 셸에서 arduino-cli를 직접 부르지 말고 bench 도구를 써요: bench_compile(folder) → bench_ports → bench_upload(folder, port) → bench_serial(folder, seconds). 보드에 올리는 것은 연결 앱 창에서 사용자가 허락해야 돼요. 라이브러리가 없으면 bench_library(name, version)로 청해요.` : "",
    mcu.length ? "- 올린 뒤에는 bench_serial로 시리얼 줄을 읽어요. 연결 앱이 그 줄을 달그락의 데이터 약속 검사(check_data_contract)에 넣고 올린 기록(record_firmware_flash)을 남겨요. 검사에서 어긋난 줄이 나오면 코드를 고쳐요. 통과 여부는 사람이 정해요. 통과했다고 말하지 않아요." : "",
    mcu.length ? "- 펌웨어 소스에는 `#define FW_VERSION \"x.y.z\"`를 넣고, 고칠 때마다 올려요. 펌웨어를 만들거나 고치면 set_firmware_notes로 '이 펌웨어가 하는 일'도 고쳐요." : "",
    linux.length ? `- 리눅스 기기(${linux.map((b) => b.name).join(", ")})에 올릴 것은 ${linux.map((b) => `${b.folder}/`).join(", ")} 에 만들어요: 설정 파일, systemd 서비스 파일(.service), 그리고 그것들을 제자리에 놓고 서비스를 켜는 install.sh. install.sh는 여러 번 돌려도 같은 결과가 나오게 쓰고, 비밀번호·키를 넣지 않아요.` : "",
    linux.length ? "- 기기에 올려 실행하는 것은 device_check(host) → device_install(folder, host)로 해요. 사용자가 연결 앱 창에서 스크립트 내용을 보고 허락해야 실행돼요. host는 사용자가 알려 준 SSH 주소(예: pi@raspberrypi.local 또는 ~/.ssh/config의 이름)만 써요. 비밀번호를 묻거나 받지 않아요. 접속이 안 되면 사용자가 터미널에서 한 번 `ssh <host>`로 접속해 보도록 안내해요." : "",
    "- 지우기·권한 바꾸기·인터넷으로 내보내는 명령은 연결 앱 창에서 사용자에게 물어요. 거절되면 같은 명령을 모양만 바꿔 다시 시도하지 않아요. sudo는 쓰지 않아요.",
    "- 코드 작업을 한 턴의 끝에는 log_dev_progress로 한 일(done), 다음 할 일(next), 막힌 점(blockers), 사람이 하드웨어에서 해 줘야 할 확인(hardwareRequests)을 달그락에 남겨요.",
    "- 실행해 보지 않은 것을 됐다고 말하지 않아요. 컴파일·실행·시리얼로 확인한 것과 확인하지 못한 것을 나눠 말해요.",
    engine === "codex" ? "- 이 대화에서는 인터넷 연결과 작업 폴더 밖 쓰기가 막혀 있어요(Codex 샌드박스). 패키지를 받아야 하면 무엇이 필요한지 사용자에게 알려 줘요. 샌드박스 밖에서 꼭 실행해야 하는 명령은 허락을 청할 수 있지만, 사용자가 연결 앱 창에서 허락해야 실행돼요. 거절되면 같은 명령을 다시 청하지 않아요." : "",
    sync?.skipped?.length ? `- 알림: 달그락에서 받지 못한 파일이 있어요(${sync.skipped.slice(0, 6).map((f) => f.filename).join(", ")}). 이유는 DALGRAK.md의 '받지 못한 파일'에 있어요. 그 내용을 짐작해 쓰지 않아요.` : "",
    sync?.problem ? `- 알림: ${sync.problem}` : ""
  ].filter(Boolean).join("\n");
}
