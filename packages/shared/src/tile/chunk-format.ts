import {
  CHUNK_FLAG_HAS_COAST_VECTORS,
  CHUNK_FLAG_HAS_ROAD_MASK,
  CHUNK_FLAG_HAS_WATER_MASK,
  CHUNK_FLAG_IS_FLAT,
  CHUNK_MAGIC,
  CHUNK_VERSION,
  CHUNK_VERSION_MIN,
  COAST_KIND_COASTLINE,
  COAST_KIND_WATER_RING,
  CubeFace,
  OSM_MASK_SIZE,
  PATCH_SIZE,
  PATCH_VERTS,
  TileKey,
} from '../constants.js';

export type CoastKind = 'coastline' | 'waterRing';

export interface CoastPolyline {
  kind: CoastKind;
  /** Tile-local UV pairs [u0,v0,u1,v1,...]. */
  points: Float32Array;
}

export interface ChunkHeader {
  magic: number;
  version: number;
  face: CubeFace;
  lod: number;
  x: number;
  y: number;
  flags: number;
  minHeight: number;
  maxHeight: number;
  edgeHeights: Float32Array[];
}

export interface DecodedChunk {
  key: TileKey;
  header: ChunkHeader;
  heights: Float32Array;
  normals: Int16Array;
  roughness: Uint8Array;
  osmRoadMask: Uint8Array | null;
  osmWaterMask: Uint8Array | null;
  coastPolylines: CoastPolyline[];
}

const HEADER_SIZE = 24;
const HEIGHT_BYTES = PATCH_VERTS * 4;
const NORMAL_BYTES = PATCH_VERTS * 4;
const ROUGHNESS_BYTES = PATCH_VERTS;
const EDGE_BYTES = PATCH_SIZE * 4 * 4;
const OSM_MASK_BYTES = OSM_MASK_SIZE * OSM_MASK_SIZE;

export function encodeChunk(data: {
  key: TileKey;
  heights: Float32Array;
  normals: Int16Array;
  roughness: Uint8Array;
  osmRoadMask?: Uint8Array | null;
  osmWaterMask?: Uint8Array | null;
  coastPolylines?: CoastPolyline[];
  edgeHeights?: Float32Array[];
  /** Mark tile as flat (skip finer LOD children in pyramid). */
  isFlat?: boolean;
}): Buffer {
  const hasRoad = data.osmRoadMask != null;
  const hasWater = data.osmWaterMask != null;
  const coasts = data.coastPolylines ?? [];
  const hasCoast = coasts.length > 0;
  let flags = 0;
  if (hasRoad) flags |= CHUNK_FLAG_HAS_ROAD_MASK;
  if (hasWater) flags |= CHUNK_FLAG_HAS_WATER_MASK;
  if (data.isFlat) flags |= CHUNK_FLAG_IS_FLAT;
  if (hasCoast) flags |= CHUNK_FLAG_HAS_COAST_VECTORS;

  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (let i = 0; i < data.heights.length; i++) {
    const h = data.heights[i];
    if (h < minHeight) minHeight = h;
    if (h > maxHeight) maxHeight = h;
  }

  const edges = data.edgeHeights ?? computeEdgeHeights(data.heights);
  const coastBytes = hasCoast ? measureCoastSection(coasts) : 0;
  const totalSize =
    HEADER_SIZE +
    HEIGHT_BYTES +
    NORMAL_BYTES +
    ROUGHNESS_BYTES +
    EDGE_BYTES +
    (hasRoad ? OSM_MASK_BYTES : 0) +
    (hasWater ? OSM_MASK_BYTES : 0) +
    coastBytes;

  const buf = Buffer.alloc(totalSize);
  let offset = 0;

  buf.writeUInt32LE(CHUNK_MAGIC, offset);
  offset += 4;
  buf.writeUInt16LE(CHUNK_VERSION, offset);
  offset += 2;
  buf.writeUInt8(data.key.face, offset);
  offset += 1;
  buf.writeUInt8(data.key.lod, offset);
  offset += 1;
  buf.writeUInt16LE(data.key.x, offset);
  offset += 2;
  buf.writeUInt16LE(data.key.y, offset);
  offset += 2;
  buf.writeUInt16LE(flags, offset);
  offset += 2;
  buf.writeFloatLE(minHeight, offset);
  offset += 4;
  buf.writeFloatLE(maxHeight, offset);
  offset += 4;
  buf.writeUInt16LE(0, offset);
  offset += 2;

  copyFloat32(buf, offset, data.heights);
  offset += HEIGHT_BYTES;
  copyInt16(buf, offset, data.normals);
  offset += NORMAL_BYTES;
  buf.set(data.roughness, offset);
  offset += ROUGHNESS_BYTES;

  for (const edge of edges) {
    copyFloat32(buf, offset, edge);
    offset += PATCH_SIZE * 4;
  }

  if (hasRoad && data.osmRoadMask) {
    buf.set(data.osmRoadMask, offset);
    offset += OSM_MASK_BYTES;
  }
  if (hasWater && data.osmWaterMask) {
    buf.set(data.osmWaterMask, offset);
    offset += OSM_MASK_BYTES;
  }
  if (hasCoast) {
    offset = writeCoastSection(buf, offset, coasts);
  }

  return buf;
}

export function decodeChunk(buffer: ArrayBuffer | Buffer): DecodedChunk {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const magic = view.getUint32(0, true);
  if (magic !== CHUNK_MAGIC) {
    throw new Error(`Invalid chunk magic: 0x${magic.toString(16)}`);
  }

  const version = view.getUint16(4, true);
  if (version < CHUNK_VERSION_MIN || version > CHUNK_VERSION) {
    throw new Error(`Unsupported chunk version: ${version}`);
  }

  const face = view.getUint8(6) as CubeFace;
  const lod = view.getUint8(7);
  const x = view.getUint16(8, true);
  const y = view.getUint16(10, true);
  const flags = view.getUint16(12, true);
  const minHeight = view.getFloat32(14, true);
  const maxHeight = view.getFloat32(18, true);

  let offset = HEADER_SIZE;

  const heights = readFloat32View(view, offset, PATCH_VERTS);
  offset += HEIGHT_BYTES;
  const normals = readInt16View(view, offset, PATCH_VERTS * 2);
  offset += NORMAL_BYTES;
  const roughness = bytes.slice(offset, offset + ROUGHNESS_BYTES);
  offset += ROUGHNESS_BYTES;

  const edgeHeights: Float32Array[] = [];
  for (let i = 0; i < 4; i++) {
    edgeHeights.push(readFloat32View(view, offset, PATCH_SIZE));
    offset += PATCH_SIZE * 4;
  }

  let osmRoadMask: Uint8Array | null = null;
  let osmWaterMask: Uint8Array | null = null;

  if (flags & CHUNK_FLAG_HAS_ROAD_MASK) {
    osmRoadMask = bytes.slice(offset, offset + OSM_MASK_BYTES);
    offset += OSM_MASK_BYTES;
  }
  if (flags & CHUNK_FLAG_HAS_WATER_MASK) {
    osmWaterMask = bytes.slice(offset, offset + OSM_MASK_BYTES);
    offset += OSM_MASK_BYTES;
  }

  let coastPolylines: CoastPolyline[] = [];
  if (version >= 2 && flags & CHUNK_FLAG_HAS_COAST_VECTORS) {
    const parsed = readCoastSection(view, offset);
    coastPolylines = parsed.polylines;
    offset = parsed.offset;
  }

  return {
    key: { face, lod, x, y },
    header: {
      magic,
      version,
      face,
      lod,
      x,
      y,
      flags,
      minHeight,
      maxHeight,
      edgeHeights,
    },
    heights,
    normals,
    roughness,
    osmRoadMask: osmRoadMask ? new Uint8Array(osmRoadMask) : null,
    osmWaterMask: osmWaterMask ? new Uint8Array(osmWaterMask) : null,
    coastPolylines,
  };
}

function measureCoastSection(coasts: CoastPolyline[]): number {
  let size = 2; // polylineCount
  for (const c of coasts) {
    const n = Math.floor(c.points.length / 2);
    size += 1 + 2 + n * 8; // kind + pointCount + u,v floats
  }
  return size;
}

function writeCoastSection(buf: Buffer, offset: number, coasts: CoastPolyline[]): number {
  buf.writeUInt16LE(coasts.length, offset);
  offset += 2;
  for (const c of coasts) {
    const kind = c.kind === 'waterRing' ? COAST_KIND_WATER_RING : COAST_KIND_COASTLINE;
    const n = Math.floor(c.points.length / 2);
    buf.writeUInt8(kind, offset);
    offset += 1;
    buf.writeUInt16LE(n, offset);
    offset += 2;
    for (let i = 0; i < n; i++) {
      buf.writeFloatLE(c.points[i * 2], offset);
      offset += 4;
      buf.writeFloatLE(c.points[i * 2 + 1], offset);
      offset += 4;
    }
  }
  return offset;
}

function readCoastSection(
  view: DataView,
  offset: number,
): { polylines: CoastPolyline[]; offset: number } {
  const count = view.getUint16(offset, true);
  offset += 2;
  const polylines: CoastPolyline[] = [];
  for (let i = 0; i < count; i++) {
    const kindByte = view.getUint8(offset);
    offset += 1;
    const n = view.getUint16(offset, true);
    offset += 2;
    const points = new Float32Array(n * 2);
    for (let p = 0; p < n; p++) {
      points[p * 2] = view.getFloat32(offset, true);
      offset += 4;
      points[p * 2 + 1] = view.getFloat32(offset, true);
      offset += 4;
    }
    polylines.push({
      kind: kindByte === COAST_KIND_WATER_RING ? 'waterRing' : 'coastline',
      points,
    });
  }
  return { polylines, offset };
}

export function computeNormals(heights: Float32Array, gridSize: number): Int16Array {
  const normals = new Int16Array(gridSize * gridSize * 2);
  const scale = 30000;

  for (let y = 0; y < gridSize; y++) {
    for (let x = 0; x < gridSize; x++) {
      const idx = y * gridSize + x;
      const hL = heights[idx - (x > 0 ? 1 : 0)] ?? heights[idx];
      const hR = heights[idx + (x < gridSize - 1 ? 1 : 0)] ?? heights[idx];
      const hD = heights[idx - (y > 0 ? gridSize : 0)] ?? heights[idx];
      const hU = heights[idx + (y < gridSize - 1 ? gridSize : 0)] ?? heights[idx];

      let nx = (hL - hR) / scale;
      let ny = 1;
      let nz = (hD - hU) / scale;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      normals[idx * 2] = Math.round(clamp(nx, -1, 1) * 32767);
      normals[idx * 2 + 1] = Math.round(clamp(nz, -1, 1) * 32767);
    }
  }
  return normals;
}

export function computeRoughness(heights: Float32Array, gridSize: number): Uint8Array {
  const roughness = new Uint8Array(gridSize * gridSize);
  for (let y = 0; y < gridSize; y++) {
    for (let x = 0; x < gridSize; x++) {
      const idx = y * gridSize + x;
      const h = heights[idx];
      const hL = heights[idx - (x > 0 ? 1 : 0)] ?? h;
      const hR = heights[idx + (x < gridSize - 1 ? 1 : 0)] ?? h;
      const hD = heights[idx - (y > 0 ? gridSize : 0)] ?? h;
      const hU = heights[idx + (y < gridSize - 1 ? gridSize : 0)] ?? h;
      const slope = Math.hypot(hL - hR, hD - hU);
      roughness[idx] = Math.min(255, Math.round(slope * 2));
    }
  }
  return roughness;
}

export function computeEdgeHeights(heights: Float32Array): Float32Array[] {
  const n = PATCH_SIZE;
  const north = new Float32Array(n);
  const east = new Float32Array(n);
  const south = new Float32Array(n);
  const west = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    north[i] = heights[i];
    east[i] = heights[i * n + (n - 1)];
    south[i] = heights[(n - 1) * n + i];
    west[i] = heights[i * n];
  }
  return [north, east, south, west];
}

function copyFloat32(buf: Buffer, offset: number, src: Float32Array): void {
  Buffer.from(src.buffer, src.byteOffset, src.byteLength).copy(buf, offset);
}

function copyInt16(buf: Buffer, offset: number, src: Int16Array): void {
  Buffer.from(src.buffer, src.byteOffset, src.byteLength).copy(buf, offset);
}

function readFloat32View(view: DataView, offset: number, count: number): Float32Array {
  const arr = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    arr[i] = view.getFloat32(offset + i * 4, true);
  }
  return arr;
}

function readInt16View(view: DataView, offset: number, count: number): Int16Array {
  const arr = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    arr[i] = view.getInt16(offset + i * 2, true);
  }
  return arr;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
