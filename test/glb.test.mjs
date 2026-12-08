import assert from "node:assert/strict";
import { test } from "node:test";
import { GlbError, glbToTriangles, meshCheck, meshNote, nodeMatrix, parseGlb, stlFromTriangles } from "../src/glb.mjs";
import { CUBE, makeGlb } from "./glb-fixture.mjs";

// GLB → STL 변환. 고정 자료는 glb-fixture.mjs가 코드로 만든 작은 GLB다(진짜 TripoSG 결과가 아니다).

const near = (a, b) => Math.abs(a - b) < 1e-5;
const bounds = (positions) => { const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < positions.length; i++) { min[i % 3] = Math.min(min[i % 3], positions[i]); max[i % 3] = Math.max(max[i % 3], positions[i]); } return { min, max }; };

test("GLB: 정육면체의 정점과 인덱스를 삼각형 12개로 읽는다", () => {
  const { json, bin } = parseGlb(makeGlb());
  assert.equal(json.asset.version, "2.0");
  assert.ok(bin.length >= CUBE.positions.length * 4);
  const mesh = glbToTriangles(makeGlb());
  assert.equal(mesh.triangles, 12);
  assert.equal(mesh.meshes, 1);
  assert.equal(mesh.positions.length, 12 * 9);
  // 첫 삼각형은 인덱스 0, 2, 1
  assert.deepEqual([...mesh.positions.slice(0, 9)], [-1, -1, -1, 1, 1, -1, 1, -1, -1]);
  assert.deepEqual(bounds(mesh.positions), { min: [-1, -1, -1], max: [1, 1, 1] });
});

test("GLB: 16비트 인덱스, 인덱스 없는 메시, 삼각형 띠도 읽는다", () => {
  assert.deepEqual([...glbToTriangles(makeGlb({ indexType: 5123 })).positions], [...glbToTriangles(makeGlb()).positions]);
  const flat = glbToTriangles(makeGlb({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1], indices: null }));
  assert.equal(flat.triangles, 2);
  const strip = glbToTriangles(makeGlb({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], indices: [0, 1, 2, 3], mode: 5 }));
  assert.equal(strip.triangles, 2);
  // 띠의 두 번째 삼각형은 방향을 맞춰 (2,1,3)
  assert.deepEqual([...strip.positions.slice(9)], [0, 1, 0, 1, 0, 0, 1, 1, 0]);
  // 점·선(mode 0, 1)은 모양이 아니라서 건너뛴다
  assert.equal(glbToTriangles(makeGlb({ mode: 1 })).triangles, 0);
});

test("GLB: 노드의 이동·크기·회전과 부모 변환을 적용한다", () => {
  const moved = glbToTriangles(makeGlb({ node: { translation: [10, 0, -5], scale: [2, 3, 0.5] } }));
  assert.deepEqual(bounds(moved.positions), { min: [8, -3, -5.5], max: [12, 3, -4.5] });
  // z축으로 90도 돌리면 (1,0,0)이 (0,1,0)으로 간다
  const s = Math.SQRT1_2;
  const turned = glbToTriangles(makeGlb({ positions: [1, 0, 0, 2, 0, 0, 1, 0, 1], indices: [0, 1, 2], node: { rotation: [0, 0, s, s] } }));
  assert.ok([0, 1, 0, 0, 2, 0, 0, 1, 1].every((v, i) => near(turned.positions[i], v)), [...turned.positions].join(","));
  // 행렬로 준 변환(열 우선): x로 5 옮기기
  const byMatrix = glbToTriangles(makeGlb({ node: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] } }));
  assert.deepEqual(bounds(byMatrix.positions), { min: [4, -1, -1], max: [6, 1, 1] });
  // 부모가 2배로 키우고 자식이 1만큼 옮기면: (정점 + 1) × 2
  const nested = glbToTriangles(makeGlb({ parent: { scale: [2, 2, 2] }, node: { translation: [1, 0, 0] } }));
  assert.deepEqual(bounds(nested.positions), { min: [0, -2, -2], max: [4, 2, 2] });
  assert.deepEqual(nodeMatrix({}), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

test("GLB: 뒤집는 변환이면 삼각형의 방향을 바꿔 닫힌 덩어리로 남는다", () => {
  const mirrored = glbToTriangles(makeGlb({ node: { scale: [-1, 1, 1] } }));
  const check = meshCheck(mirrored.positions);
  assert.equal(check.closed, true);
  // 바깥을 보는지: 첫 삼각형(아래 z=-1 면)의 법선이 -z
  const stl = stlFromTriangles(mirrored.positions);
  assert.ok(near(stl.readFloatLE(84 + 8), -1), "법선 z");
});

test("GLB: 깨진 파일은 알아듣게 거절한다", () => {
  assert.throws(() => parseGlb(Buffer.from("this is not a glb file at all")), GlbError);
  assert.throws(() => parseGlb(Buffer.alloc(4)), GlbError);
  const cut = makeGlb().subarray(0, 60);
  assert.throws(() => glbToTriangles(cut), GlbError);
  // 인덱스가 정점 수를 넘음
  assert.throws(() => glbToTriangles(makeGlb({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 7] })), /인덱스/);
  // 버전 1
  const old = makeGlb(); old.writeUInt32LE(1, 4);
  assert.throws(() => parseGlb(old), /2\.0/);
  // 숫자가 아닌 좌표
  assert.throws(() => glbToTriangles(makeGlb({ positions: [0, 0, 0, NaN, 0, 0, 0, 1, 0], indices: [0, 1, 2] })), /숫자가 아닌/);
});

test("STL: 이진 STL의 크기·삼각형 수·법선·정점이 맞다", () => {
  const mesh = glbToTriangles(makeGlb());
  const stl = stlFromTriangles(mesh.positions);
  assert.equal(stl.length, 84 + 12 * 50);
  assert.equal(stl.readUInt32LE(80), 12);
  assert.ok(!stl.toString("ascii", 0, 5).toLowerCase().startsWith("solid"));
  // 첫 삼각형: 아래 면이라 법선이 (0,0,-1)
  assert.deepEqual([stl.readFloatLE(84), stl.readFloatLE(88), stl.readFloatLE(92)].map((v) => Math.round(v) + 0), [0, 0, -1]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => stl.readFloatLE(96 + k * 4)), [-1, -1, -1, 1, 1, -1, 1, -1, -1]);
  assert.equal(stl.readUInt16LE(84 + 48), 0);
  // 모든 법선이 바깥(가운데에서 멀어지는 쪽)을 본다
  for (let t = 0; t < 12; t++) { const at = 84 + t * 50; const n = [0, 1, 2].map((k) => stl.readFloatLE(at + k * 4)); const c = [0, 1, 2].map((k) => (stl.readFloatLE(at + 12 + k * 4) + stl.readFloatLE(at + 24 + k * 4) + stl.readFloatLE(at + 36 + k * 4)) / 3); assert.ok(n[0] * c[0] + n[1] * c[1] + n[2] * c[2] > 0, `삼각형 ${t}`); }
});

test("닫힌 덩어리 검사: 닫힘, 열림, 뒤집힘, 넓이 없는 삼각형, 덩어리 수", () => {
  const cube = glbToTriangles(makeGlb()).positions;
  const ok = meshCheck(cube);
  assert.deepEqual({ triangles: ok.triangles, vertices: ok.vertices, openEdges: ok.openEdges, crowdedEdges: ok.crowdedEdges, flippedEdges: ok.flippedEdges, degenerate: ok.degenerate, parts: ok.parts, closed: ok.closed }, { triangles: 12, vertices: 8, openEdges: 0, crowdedEdges: 0, flippedEdges: 0, degenerate: 0, parts: 1, closed: true });
  assert.deepEqual(ok.size, [2, 2, 2]);
  assert.match(meshNote(ok), /삼각형 12개 · 닫힌 덩어리예요\. 실제 치수는 없어요/);
  // 면 하나를 빼면 열린 변 3개
  const open = meshCheck(glbToTriangles(makeGlb({ indices: CUBE.indices.slice(3) })).positions);
  assert.equal(open.closed, false); assert.equal(open.openEdges, 3);
  assert.match(meshNote(open), /닫힌 덩어리가 아니에요 \(열린 변 3개\)/);
  // 삼각형 하나의 방향을 뒤집으면 변 3개의 방향이 맞지 않는다
  const flipped = meshCheck(glbToTriangles(makeGlb({ indices: [0, 1, 2, ...CUBE.indices.slice(3)] })).positions);
  assert.equal(flipped.closed, false); assert.equal(flipped.flippedEdges, 3); assert.equal(flipped.openEdges, 0);
  // 같은 정점을 두 번 쓴 삼각형은 세기만 하고 뺀다(나머지가 닫혀 있으면 닫힌 것이다)
  const thin = meshCheck(glbToTriangles(makeGlb({ indices: [...CUBE.indices, 0, 0, 1] })).positions);
  assert.equal(thin.degenerate, 1); assert.equal(thin.closed, true);
  assert.match(meshNote(thin), /닫힌 덩어리예요 \(넓이가 없는 삼각형 1개가 섞여 있어요\)/);
  // 떨어진 정육면체 두 개
  const two = meshCheck(glbToTriangles(makeGlb({ positions: [...CUBE.positions, ...CUBE.positions.map((v, i) => (i % 3 === 0 ? v + 10 : v))], indices: [...CUBE.indices, ...CUBE.indices.map((i) => i + 8)] })).positions);
  assert.equal(two.closed, true); assert.equal(two.parts, 2);
  assert.match(meshNote(two), /따로 떨어진 덩어리 2개/);
  // 한 변에 면이 셋
  const crowded = meshCheck(glbToTriangles(makeGlb({ indices: [...CUBE.indices, 0, 1, 6] })).positions);
  assert.ok(crowded.crowdedEdges >= 1); assert.equal(crowded.closed, false);
  assert.equal(meshCheck(new Float32Array(0)).closed, false);
});
