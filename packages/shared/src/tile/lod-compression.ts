import {
  TileKey,
  childTileKey,
  tileBounds,
  tileKeyString,
} from '../constants.js';
import type { DecodedChunk } from './chunk-format.js';

export const DEFAULT_FLAT_THRESHOLD_M = 35;

export interface PlanarFit {
  a: number;
  b: number;
  c: number;
}

/** Least-squares plane z = a·x + b·y + c over grid indices (x, y). */
export function fitPlanarHeightField(heights: Float32Array, gridSize: number): PlanarFit {
  let n = 0;
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let sumXX = 0;
  let sumYY = 0;
  let sumXY = 0;
  let sumXZ = 0;
  let sumYZ = 0;

  for (let iy = 0; iy < gridSize; iy++) {
    for (let ix = 0; ix < gridSize; ix++) {
      const x = ix;
      const y = iy;
      const z = heights[iy * gridSize + ix];
      n++;
      sumX += x;
      sumY += y;
      sumZ += z;
      sumXX += x * x;
      sumYY += y * y;
      sumXY += x * y;
      sumXZ += x * z;
      sumYZ += y * z;
    }
  }

  const solved = solvePlane3x3(sumXX, sumXY, sumX, sumXZ, sumXY, sumYY, sumY, sumYZ, sumX, sumY, n, sumZ);
  if (solved) return solved;

  return { a: 0, b: 0, c: sumZ / n };
}

/**
 * Max absolute deviation from the best-fit plane (meters):
 * Error = max |Z(x,y) − Z_interpolated(x,y)|
 */
export function computePlanarDeviation(
  heights: Float32Array,
  gridSize: number,
  fit?: PlanarFit,
): number {
  const plane = fit ?? fitPlanarHeightField(heights, gridSize);
  let maxError = 0;

  for (let iy = 0; iy < gridSize; iy++) {
    for (let ix = 0; ix < gridSize; ix++) {
      const z = heights[iy * gridSize + ix];
      const predicted = plane.a * ix + plane.b * iy + plane.c;
      maxError = Math.max(maxError, Math.abs(z - predicted));
    }
  }

  return maxError;
}

export function isPlanarFlat(heights: Float32Array, gridSize: number, thresholdM = DEFAULT_FLAT_THRESHOLD_M): boolean {
  return computePlanarDeviation(heights, gridSize) <= thresholdM;
}

/** @deprecated Use planar deviation; kept for quick header checks. */
export function isFlatHeightRange(
  minHeight: number,
  maxHeight: number,
  thresholdM = DEFAULT_FLAT_THRESHOLD_M,
): boolean {
  return maxHeight - minHeight < thresholdM;
}

export function isFlatHeights(heights: Float32Array, thresholdM = DEFAULT_FLAT_THRESHOLD_M, gridSize?: number): boolean {
  const size = gridSize ?? Math.round(Math.sqrt(heights.length));
  return isPlanarFlat(heights, size, thresholdM);
}

export function isChunkFlat(chunk: DecodedChunk, thresholdM = DEFAULT_FLAT_THRESHOLD_M): boolean {
  const gridSize = Math.round(Math.sqrt(chunk.heights.length));
  return isPlanarFlat(chunk.heights, gridSize, thresholdM);
}

export function ancestorTileKey(key: TileKey, ancestorLod: number): TileKey {
  const shift = key.lod - ancestorLod;
  return {
    face: key.face,
    lod: ancestorLod,
    x: key.x >> shift,
    y: key.y >> shift,
  };
}

/** True if any ancestor tile was marked flat (compressed subtree). */
export function isUnderFlatAncestor(key: TileKey, flatTiles: ReadonlySet<string>): boolean {
  for (let lod = key.lod - 1; lod >= 0; lod--) {
    if (flatTiles.has(tileKeyString(ancestorTileKey(key, lod)))) return true;
  }
  return false;
}

type TileEdge = 'east' | 'west' | 'north' | 'south';
export type { TileEdge };

function intervalsOverlap(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return aMin < bMax - 1e-10 && bMin < aMax - 1e-10;
}

/** True when two same-face tiles share the given edge in UV space. */
export function tilesShareEdge(a: TileKey, b: TileKey, edge: TileEdge): boolean {
  if (a.face !== b.face) return false;
  const ba = tileBounds(a);
  const bb = tileBounds(b);
  const eps = 1e-10;

  switch (edge) {
    case 'east':
      return Math.abs(bb.uMin - ba.uMax) < eps && intervalsOverlap(ba.vMin, ba.vMax, bb.vMin, bb.vMax);
    case 'west':
      return Math.abs(bb.uMax - ba.uMin) < eps && intervalsOverlap(ba.vMin, ba.vMax, bb.vMin, bb.vMax);
    case 'north':
      return Math.abs(bb.vMin - ba.vMax) < eps && intervalsOverlap(ba.uMin, ba.uMax, bb.uMin, bb.uMax);
    case 'south':
      return Math.abs(bb.vMax - ba.vMin) < eps && intervalsOverlap(ba.uMin, ba.uMax, bb.uMin, bb.uMax);
  }
}

/** Same-LOD neighbor across `edge`, or null at the face boundary. */
function sameLodNeighbor(key: TileKey, edge: TileEdge): TileKey | null {
  const n = 1 << key.lod;
  let x = key.x;
  let y = key.y;
  switch (edge) {
    case 'east':
      x += 1;
      break;
    case 'west':
      x -= 1;
      break;
    case 'north':
      y += 1;
      break;
    case 'south':
      y -= 1;
      break;
  }
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  return { face: key.face, lod: key.lod, x, y };
}

/**
 * For each tile cell (including ancestors of leaves), the finest leaf LOD covered by that cell.
 * Built in O(leaves × lod); lookups are O(1).
 */
function buildFinestLodIndex(leaves: ReadonlySet<string>): Map<string, number> {
  const finest = new Map<string, number>();
  for (const id of leaves) {
    const key = parseTileKeyFromString(id);
    for (let lod = key.lod; lod >= 0; lod--) {
      const ancId = tileKeyString(ancestorTileKey(key, lod));
      const prev = finest.get(ancId);
      if (prev === undefined || key.lod > prev) finest.set(ancId, key.lod);
    }
  }
  return finest;
}

/** Finest adjacent leaf LOD along an edge, or null if no adjacent leaf shares that edge. */
export function maxAdjacentLeafLodAlongEdge(
  key: TileKey,
  edge: TileEdge,
  leaves: ReadonlySet<string>,
  finestIndex?: ReadonlyMap<string, number>,
): number | null {
  const neighbor = sameLodNeighbor(key, edge);
  if (!neighbor) return null;

  if (finestIndex) {
    return finestIndex.get(tileKeyString(neighbor)) ?? null;
  }

  // Fallback without index (tests / one-off queries).
  const selfId = tileKeyString(key);
  let maxLod: number | null = null;
  for (const id of leaves) {
    if (id === selfId) continue;
    const other = parseTileKeyFromString(id);
    if (!tilesShareEdge(key, other, edge)) continue;
    maxLod = maxLod === null ? other.lod : Math.max(maxLod, other.lod);
  }
  return maxLod;
}

/** True when a leaf is more than one LOD level coarser than an edge neighbor (T-junction risk). */
export function needsRestrictedSplit(
  key: TileKey,
  leaves: ReadonlySet<string>,
  finestIndex?: ReadonlyMap<string, number>,
): boolean {
  const edges: TileEdge[] = ['east', 'west', 'north', 'south'];
  for (const edge of edges) {
    const neighborLod = maxAdjacentLeafLodAlongEdge(key, edge, leaves, finestIndex);
    if (neighborLod !== null && neighborLod - key.lod > 1) return true;
  }
  return false;
}

/**
 * Restricted / balanced quadtree: adjacent leaves differ by at most one LOD level.
 * Coarser leaves that violate the 2:1 rule are split until balanced.
 */
export function enforceRestrictedQuadtree(leaves: Set<string>, maxLod: number): void {
  let changed = true;
  let guard = 0;

  while (changed && guard++ < maxLod + 4) {
    changed = false;
    const finestIndex = buildFinestLodIndex(leaves);
    const toSplit: TileKey[] = [];

    for (const id of leaves) {
      const key = parseTileKeyFromString(id);
      if (key.lod >= maxLod) continue;
      if (needsRestrictedSplit(key, leaves, finestIndex)) toSplit.push(key);
    }

    for (const key of toSplit) {
      const id = tileKeyString(key);
      if (!leaves.has(id)) continue;
      leaves.delete(id);
      for (const cx of [0, 1] as const) {
        for (const cy of [0, 1] as const) {
          leaves.add(tileKeyString(childTileKey(key, cx, cy)));
        }
      }
      changed = true;
    }
  }
}

function parseTileKeyFromString(id: string): TileKey {
  const [face, lod, x, y] = id.split('/').map(Number);
  return { face: face as TileKey['face'], lod, x, y };
}

function solvePlane3x3(
  m00: number,
  m01: number,
  m02: number,
  b0: number,
  m10: number,
  m11: number,
  m12: number,
  b1: number,
  m20: number,
  m21: number,
  m22: number,
  b2: number,
): PlanarFit | null {
  const a = [
    [m00, m01, m02, b0],
    [m10, m11, m12, b1],
    [m20, m21, m22, b2],
  ];

  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      [a[col], a[pivot]] = [a[pivot], a[col]];
    }

    const div = a[col][col];
    for (let j = col; j < 4; j++) a[col][j] /= div;

    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j < 4; j++) a[row][j] -= factor * a[col][j];
    }
  }

  return { a: a[0][3], b: a[1][3], c: a[2][3] };
}
