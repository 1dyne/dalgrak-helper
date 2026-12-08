// 시험용 작은 GLB를 코드로 만든다. 진짜 TripoSG의 결과가 아니다.

/** 정육면체(한 변 2, 가운데가 원점). 삼각형 12개, 바깥을 보는 방향 */
export const CUBE = {
  positions: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1],
  indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7]
};

/**
 * GLB 하나를 만든다.
 * @param {{ positions?: number[], indices?: number[]|null, node?: object, parent?: object, indexType?: 5123|5125, mode?: number }} options
 */
export function makeGlb({ positions = CUBE.positions, indices = CUBE.indices, node = {}, parent = null, indexType = 5125, mode } = {}) {
  const vertexBytes = Buffer.alloc(positions.length * 4);
  positions.forEach((value, i) => vertexBytes.writeFloatLE(value, i * 4));
  const width = indexType === 5123 ? 2 : 4;
  const indexBytes = indices ? Buffer.alloc(indices.length * width) : Buffer.alloc(0);
  if (indices) indices.forEach((value, i) => (width === 2 ? indexBytes.writeUInt16LE(value, i * 2) : indexBytes.writeUInt32LE(value, i * 4)));
  const pad = (buffer, fill) => Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4, fill)]);
  const bin = Buffer.concat([pad(vertexBytes, 0), pad(indexBytes, 0)]);
  const gltf = {
    asset: { version: "2.0" }, scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: parent ? [{ ...parent, children: [1] }, { mesh: 0, ...node }] : [{ mesh: 0, ...node }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, ...(indices ? { indices: 1 } : {}), ...(mode === undefined ? {} : { mode }) }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: vertexBytes.length }, ...(indices ? [{ buffer: 0, byteOffset: pad(vertexBytes, 0).length, byteLength: indexBytes.length }] : [])],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3" }, ...(indices ? [{ bufferView: 1, componentType: indexType, count: indices.length, type: "SCALAR" }] : [])]
  };
  const json = pad(Buffer.from(JSON.stringify(gltf), "utf8"), 0x20);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  return Buffer.concat([head, chunk(0x4e4f534a, json), chunk(0x004e4942, bin)]);
}
