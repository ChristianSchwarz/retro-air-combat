/** Planet and tile constants shared between pipeline and runtime. */
/** Height-field resolution baked into each tile chunk. */
export const PATCH_SIZE = 65;
export const PATCH_VERTS = PATCH_SIZE * PATCH_SIZE;
export const PATCH_CELLS = PATCH_SIZE - 1;
/** Render mesh grid resolution (samples PATCH_SIZE height field in shader). */
export const MESH_GRID_SIZE = 33;
export const MESH_GRID_VERTS = MESH_GRID_SIZE * MESH_GRID_SIZE;
export const MESH_GRID_CELLS = MESH_GRID_SIZE - 1;
export const MAX_LOD = 16;
export const DEFAULT_PLANET_RADIUS = 6_371_000; // meters (Earth)
export const OSM_MASK_SIZE = 256;

export const CHUNK_MAGIC = 0x4348524b; // 'CHRK'
/** Current encode version. Decoders accept 1 and 2. */
export const CHUNK_VERSION = 2;
export const CHUNK_VERSION_MIN = 1;

export const CHUNK_FLAG_HAS_ROAD_MASK = 1 << 0;
export const CHUNK_FLAG_HAS_WATER_MASK = 1 << 1;
export const CHUNK_FLAG_IS_FLAT = 1 << 2;
export const CHUNK_FLAG_HAS_COAST_VECTORS = 1 << 3;

/** Coast polyline kinds stored in chunk coast section. */
export const COAST_KIND_COASTLINE = 0;
export const COAST_KIND_WATER_RING = 1;

/** Cube face indices: +X, -X, +Y, -Y, +Z, -Z */
export enum CubeFace {
  PosX = 0,
  NegX = 1,
  PosY = 2,
  NegY = 3,
  PosZ = 4,
  NegZ = 5,
}

export interface TileKey {
  face: CubeFace;
  lod: number;
  x: number;
  y: number;
}

export function tileKeyString(key: TileKey): string {
  return `${key.face}/${key.lod}/${key.x}/${key.y}`;
}

export function tilePath(outDir: string, key: TileKey): string {
  return `${outDir}/${key.face}/${key.lod}/${key.x}/${key.y}.chunk`;
}

export function tilesAtLod(lod: number): number {
  return 1 << lod;
}

export function childTileKey(parent: TileKey, childX: 0 | 1, childY: 0 | 1): TileKey {
  return {
    face: parent.face,
    lod: parent.lod + 1,
    x: parent.x * 2 + childX,
    y: parent.y * 2 + childY,
  };
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface LatLon {
  lat: number;
  lon: number;
}

export interface TileBounds {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

export function tileBounds(key: TileKey): TileBounds {
  const count = tilesAtLod(key.lod);
  const du = 1 / count;
  return {
    uMin: key.x * du,
    uMax: (key.x + 1) * du,
    vMin: key.y * du,
    vMax: (key.y + 1) * du,
  };
}
