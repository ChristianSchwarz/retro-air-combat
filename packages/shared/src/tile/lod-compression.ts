import { CHUNK_FLAG_IS_FLAT, TileKey, tileKeyString } from '../constants.js';
import type { DecodedChunk } from './chunk-format.js';

export const DEFAULT_FLAT_THRESHOLD_M = 35;

/** True when elevation span within a tile is below the flat threshold (meters). */
export function isFlatHeightRange(
  minHeight: number,
  maxHeight: number,
  thresholdM = DEFAULT_FLAT_THRESHOLD_M,
): boolean {
  return maxHeight - minHeight < thresholdM;
}

export function isFlatHeights(heights: Float32Array, thresholdM = DEFAULT_FLAT_THRESHOLD_M): boolean {
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    if (h < minHeight) minHeight = h;
    if (h > maxHeight) maxHeight = h;
  }
  return isFlatHeightRange(minHeight, maxHeight, thresholdM);
}

export function isChunkFlat(chunk: DecodedChunk, thresholdM = DEFAULT_FLAT_THRESHOLD_M): boolean {
  if (chunk.header.flags & CHUNK_FLAG_IS_FLAT) return true;
  return isFlatHeightRange(chunk.header.minHeight, chunk.header.maxHeight, thresholdM);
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
