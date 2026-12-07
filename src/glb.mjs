// GLB(glTF 2.0 이진) 파일에서 삼각형을 꺼내 이진 STL로 바꾼다. 다른 꾸러미 없이 순수 JS로 한다.
// 읽는 것: 메시의 정점 위치(POSITION)와 인덱스, 노드의 변환(행렬 또는 이동·회전·크기)과 부모·자식 관계.
// 읽지 않는 것: 색·재질·법선·UV·애니메이션·스킨. STL에는 모양만 들어간다.
// 좌표는 바꾸지 않는다(glTF의 값 그대로). 단위도 없다: 만든 메시에는 실제 치수가 없다.

export class GlbError extends Error {
  constructor(message) { super(message); this.code = "bad_glb"; }
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMPONENTS = { 5120: [1, "getInt8"], 5121: [1, "getUint8"], 5122: [2, "getInt16"], 5123: [2, "getUint16"], 5125: [4, "getUint32"], 5126: [4, "getFloat32"] };
const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
export const GLB_LIMITS = Object.freeze({ bytes: 300 * 1024 * 1024, triangles: 5_000_000, nodes: 100_000, depth: 64 });

const bytesOf = (data) => (data instanceof Uint8Array ? data : new Uint8Array(data));

/** GLB를 뜯어 { json, bin } 으로 돌려준다. bin은 파일 안에 든 이진 덩어리(없으면 null) */
export function parseGlb(data) {
  const bytes = bytesOf(data);
  if (bytes.length > GLB_LIMITS.bytes) throw new GlbError("GLB 파일이 너무 커요.");
  if (bytes.length < 20) throw new GlbError("GLB 파일이 아니에요(너무 짧아요).");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new GlbError("GLB 파일이 아니에요(첫머리가 달라요).");
  if (view.getUint32(4, true) !== 2) throw new GlbError("glTF 2.0만 읽을 수 있어요.");
  const total = Math.min(view.getUint32(8, true), bytes.length);
  let json = null; let bin = null;
  for (let at = 12; at + 8 <= total;) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + length > bytes.length) throw new GlbError("GLB 파일이 중간에 끊겼어요.");
    if (type === CHUNK_JSON && json === null) {
      try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, start + length))); }
      catch { throw new GlbError("GLB 안의 설명(JSON)을 읽지 못했어요."); }
    } else if (type === CHUNK_BIN && bin === null) bin = bytes.subarray(start, start + length);
    at = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json || typeof json !== "object") throw new GlbError("GLB 안에 설명(JSON)이 없어요.");
  return { json, bin };
}

function bufferBytes(gltf, bin, index) {
  const buffer = gltf.buffers?.[index];
  if (!buffer) throw new GlbError("GLB가 없는 자료 덩어리를 가리켜요.");
  if (buffer.uri === undefined) { if (index !== 0 || !bin) throw new GlbError("GLB 안에 자료 덩어리가 없어요."); return bin; }
  // 파일 안에 글자로 넣은 자료(data:)만 읽는다. 바깥 파일이나 주소는 읽지 않는다.
  const match = /^data:[^;,]*;base64,(.*)$/s.exec(String(buffer.uri));
  if (!match) throw new GlbError("GLB가 바깥 파일을 가리켜요. 한 파일로 된 GLB만 읽어요.");
  return new Uint8Array(Buffer.from(match[1], "base64"));
}

/** 접근자(accessor) 하나를 읽는 함수를 만든다: get(i, k) → i번째 항목의 k번째 숫자 */
function accessorReader(gltf, bin, index, cache) {
  const accessor = gltf.accessors?.[index];
  if (!accessor) throw new GlbError("GLB가 없는 자료를 가리켜요.");
  if (accessor.sparse) throw new GlbError("이 GLB는 듬성듬성 적은 자료(sparse)를 써서 읽지 못해요.");
  const component = COMPONENTS[accessor.componentType];
  const width = TYPE_SIZE[accessor.type];
  const count = accessor.count;
  if (!component || !width || !Number.isInteger(count) || count < 0) throw new GlbError("GLB의 자료 모양을 읽지 못했어요.");
  const viewDef = gltf.bufferViews?.[accessor.bufferView];
  if (!viewDef) throw new GlbError("GLB의 자료 위치가 빠져 있어요.");
  const key = viewDef.buffer ?? 0;
  if (!cache.has(key)) cache.set(key, bufferBytes(gltf, bin, key));
  const source = cache.get(key);
  const [size, method] = component;
  const stride = viewDef.byteStride || size * width;
  const base = (viewDef.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  if (!Number.isInteger(base) || base < 0 || stride < size * width) throw new GlbError("GLB의 자료 위치가 이상해요.");
  if (count > 0 && base + stride * (count - 1) + size * width > source.length) throw new GlbError("GLB의 자료가 파일 밖을 가리켜요.");
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  return { count, width, get: (i, k = 0) => view[method](base + stride * i + size * k, true) };
}

// ── 4×4 행렬 (glTF처럼 열 우선) ──────────────────────────────────────────────
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}
const numbers = (value, n) => Array.isArray(value) && value.length === n && value.every((v) => Number.isFinite(v));
/** 노드 하나의 변환 행렬. matrix가 있으면 그것, 없으면 이동·회전(사원수)·크기로 만든다 */
export function nodeMatrix(node) {
  if (numbers(node?.matrix, 16)) return node.matrix.slice();
  const [tx, ty, tz] = numbers(node?.translation, 3) ? node.translation : [0, 0, 0];
  const [x, y, z, w] = numbers(node?.rotation, 4) ? node.rotation : [0, 0, 0, 1];
  const [sx, sy, sz] = numbers(node?.scale, 3) ? node.scale : [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1
  ];
}

/**
 * GLB에서 삼각형을 모두 꺼낸다. 노드 변환을 적용한 좌표다.
 * @returns {{ positions: Float32Array, triangles: number, meshes: number }} positions: 삼각형마다 숫자 9개(x y z × 3)
 */
export function glbToTriangles(data) {
  const { json: gltf, bin } = parseGlb(data);
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  if (nodes.length > GLB_LIMITS.nodes) throw new GlbError("GLB의 노드가 너무 많아요.");
  const cache = new Map();
  const parts = [];
  let triangles = 0; let meshes = 0;

  const addPrimitive = (primitive, matrix) => {
    const mode = primitive.mode ?? 4;
    if (mode !== 4 && mode !== 5 && mode !== 6) return; // 점·선은 모양이 아니다
    if (!Number.isInteger(primitive.attributes?.POSITION)) return;
    const position = accessorReader(gltf, bin, primitive.attributes.POSITION, cache);
    if (position.width !== 3) throw new GlbError("GLB의 정점 자료가 3차원이 아니에요.");
    const index = Number.isInteger(primitive.indices) ? accessorReader(gltf, bin, primitive.indices, cache) : null;
    const n = index ? index.count : position.count;
    const at = index ? (i) => index.get(i) : (i) => i;
    const count = mode === 4 ? Math.floor(n / 3) : Math.max(0, n - 2);
    triangles += count;
    if (triangles > GLB_LIMITS.triangles) throw new GlbError("삼각형이 너무 많아요.");
    const out = new Float32Array(count * 9);
    // 뒤집는 변환(행렬식이 음수)이면 삼각형의 도는 방향을 바꿔 겉과 속이 뒤집히지 않게 한다.
    const m = matrix;
    const flipped = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]) < 0;
    const put = (slot, vertex) => {
      if (!(vertex >= 0 && vertex < position.count)) throw new GlbError("GLB의 인덱스가 정점 수를 넘어요.");
      const x = position.get(vertex, 0); const y = position.get(vertex, 1); const z = position.get(vertex, 2);
      out[slot] = m[0] * x + m[4] * y + m[8] * z + m[12];
      out[slot + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      out[slot + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    };
    for (let t = 0; t < count; t++) {
      let a; let b; let c;
      if (mode === 4) { a = at(t * 3); b = at(t * 3 + 1); c = at(t * 3 + 2); }
      else if (mode === 5) { a = at(t); b = at(t + 1); c = at(t + 2); if (t % 2) [a, b] = [b, a]; }
      else { a = at(0); b = at(t + 1); c = at(t + 2); }
      if (flipped) [b, c] = [c, b];
      put(t * 9, a); put(t * 9 + 3, b); put(t * 9 + 6, c);
    }
    parts.push(out);
  };

  const seen = new Set();
  const visit = (nodeIndex, parent, depth) => {
    const node = nodes[nodeIndex];
    if (!node || depth > GLB_LIMITS.depth || seen.has(nodeIndex)) return;
    seen.add(nodeIndex);
    const matrix = multiply(parent, nodeMatrix(node));
    const mesh = Number.isInteger(node.mesh) ? gltf.meshes?.[node.mesh] : null;
    if (mesh) { meshes++; for (const primitive of mesh.primitives ?? []) addPrimitive(primitive, matrix); }
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child, matrix, depth + 1);
  };
  // 장면의 뿌리 노드부터. 장면이 없으면 부모가 없는 노드부터.
  const scene = gltf.scenes?.[gltf.scene ?? 0];
  const children = new Set(nodes.flatMap((n) => (Array.isArray(n?.children) ? n.children : [])));
  const roots = Array.isArray(scene?.nodes) ? scene.nodes : nodes.map((_, i) => i).filter((i) => !children.has(i));
  for (const root of roots) visit(root, IDENTITY, 0);

  const positions = new Float32Array(triangles * 9);
  let offset = 0;
  for (const part of parts) { positions.set(part, offset); offset += part.length; }
  for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i])) throw new GlbError("GLB에 숫자가 아닌 좌표가 있어요.");
  return { positions, triangles, meshes };
}

/** 삼각형들을 이진 STL로 쓴다. 법선은 삼각형에서 계산한다 */
export function stlFromTriangles(positions, { header = "dalgrak-helper: generated mesh, no real-world units" } = {}) {
  const count = Math.floor(positions.length / 9);
  const out = Buffer.alloc(84 + count * 50);
  // 첫머리가 "solid"로 시작하면 글자 STL로 잘못 읽는 프로그램이 있다.
  out.write(String(header).replace(/^solid/i, "mesh_").slice(0, 80), 0, "ascii");
  out.writeUInt32LE(count, 80);
  for (let t = 0; t < count; t++) {
    const p = t * 9; const at = 84 + t * 50;
    const ux = positions[p + 3] - positions[p]; const uy = positions[p + 4] - positions[p + 1]; const uz = positions[p + 5] - positions[p + 2];
    const vx = positions[p + 6] - positions[p]; const vy = positions[p + 7] - positions[p + 1]; const vz = positions[p + 8] - positions[p + 2];
    let nx = uy * vz - uz * vy; let ny = uz * vx - ux * vz; let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length > 0) { nx /= length; ny /= length; nz /= length; } else { nx = 0; ny = 0; nz = 0; }
    out.writeFloatLE(nx, at); out.writeFloatLE(ny, at + 4); out.writeFloatLE(nz, at + 8);
    for (let k = 0; k < 9; k++) out.writeFloatLE(positions[p + k], at + 12 + k * 4);
  }
  return out;
}

/**
 * 닫힌 덩어리인지 간단히 본다. 같은 자리의 정점을 하나로 보고, 변마다 삼각형 두 개가 서로 반대 방향으로 만나는지 센다.
 * 간단 검사다: 면이 서로 뚫고 지나가는지(자기 교차)는 보지 않는다.
 * @returns {{ triangles: number, vertices: number, degenerate: number, openEdges: number, crowdedEdges: number, flippedEdges: number,
 *   parts: number, closed: boolean, size: [number, number, number] }}
 */
export function meshCheck(positions) {
  const triangles = Math.floor(positions.length / 9);
  const ids = new Map();
  const bits = new Uint32Array(new Float32Array(positions.buffer, positions.byteOffset, positions.length).slice().buffer);
  const vertexOf = new Uint32Array(triangles * 3);
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < triangles * 3; v++) {
    for (let k = 0; k < 3; k++) { const value = positions[v * 3 + k]; if (value < min[k]) min[k] = value; if (value > max[k]) max[k] = value; }
    // -0과 0은 같은 자리다
    const key = `${bits[v * 3] === 0x80000000 ? 0 : bits[v * 3]},${bits[v * 3 + 1] === 0x80000000 ? 0 : bits[v * 3 + 1]},${bits[v * 3 + 2] === 0x80000000 ? 0 : bits[v * 3 + 2]}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    vertexOf[v] = id;
  }
  const vertices = ids.size;
  const parent = new Uint32Array(vertices).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  // 변마다: 작은 번호→큰 번호 방향으로 쓰인 횟수와 그 반대 방향으로 쓰인 횟수
  const edges = new Map();
  let degenerate = 0;
  for (let t = 0; t < triangles; t++) {
    const a = vertexOf[t * 3]; const b = vertexOf[t * 3 + 1]; const c = vertexOf[t * 3 + 2];
    if (a === b || b === c || a === c) { degenerate++; continue; }
    parent[find(a)] = find(b); parent[find(b)] = find(c);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const forward = from < to;
      const key = forward ? from * vertices + to : to * vertices + from;
      const entry = edges.get(key) ?? [0, 0];
      entry[forward ? 0 : 1]++;
      edges.set(key, entry);
    }
  }
  let openEdges = 0; let crowdedEdges = 0; let flippedEdges = 0;
  for (const [forward, backward] of edges.values()) {
    const uses = forward + backward;
    if (uses === 1) openEdges++;
    else if (uses > 2) crowdedEdges++;
    else if (forward !== 1) flippedEdges++;
  }
  const used = new Set();
  for (let t = 0; t < triangles; t++) { const a = vertexOf[t * 3]; if (a !== vertexOf[t * 3 + 1] && a !== vertexOf[t * 3 + 2] && vertexOf[t * 3 + 1] !== vertexOf[t * 3 + 2]) used.add(find(a)); }
  const size = triangles ? [max[0] - min[0], max[1] - min[1], max[2] - min[2]] : [0, 0, 0];
  return { triangles, vertices, degenerate, openEdges, crowdedEdges, flippedEdges, parts: used.size, closed: triangles > 0 && degenerate < triangles && openEdges === 0 && crowdedEdges === 0 && flippedEdges === 0, size };
}

/** 검사 결과를 사람이 읽을 한두 문장으로 */
export function meshNote(check) {
  const problems = [check.openEdges ? `열린 변 ${check.openEdges}개` : "", check.crowdedEdges ? `면이 셋 넘게 만나는 변 ${check.crowdedEdges}개` : "", check.flippedEdges ? `방향이 뒤집힌 변 ${check.flippedEdges}개` : "", check.degenerate ? `넓이가 없는 삼각형 ${check.degenerate}개` : ""].filter(Boolean);
  const closed = check.closed ? `닫힌 덩어리예요${check.parts > 1 ? ` (따로 떨어진 덩어리 ${check.parts}개)` : ""}${check.degenerate ? ` (넓이가 없는 삼각형 ${check.degenerate}개가 섞여 있어요)` : ""}` : `닫힌 덩어리가 아니에요 (${problems.join(", ") || "삼각형이 없어요"}${check.parts > 1 ? `, 덩어리 ${check.parts}개` : ""}). 출력 전에 슬라이서에서 고쳐야 할 수 있어요`;
  return `삼각형 ${check.triangles.toLocaleString("ko-KR")}개 · ${closed}. 실제 치수는 없어요(단위 없는 모양이에요). 달그락 화면에서 가장 긴 변의 길이를 정해 주세요.`;
}
