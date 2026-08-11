import { CHUNK_FLAG_IS_FLAT, MESH_GRID_SIZE, PATCH_SIZE } from '../constants.js';
import type { DecodedChunk } from './chunk-format.js';
import { computePlanarDeviation, isChunkFlat, isPlanarFlat } from './lod-compression.js';

/** Corner grid for planar tiles: 4 verts, 2 tris. */
export const FLAT_MESH_GRID_SIZE = 2;

/** Intermediate grids for near-flat terrain (deviation between threshold steps). */
const GRADUATED_MESH_SIZES = [FLAT_MESH_GRID_SIZE, 9, 17, MESH_GRID_SIZE] as const;
const GRADUATED_DEVIATION_MULT = [1, 4, 12, Number.POSITIVE_INFINITY] as const;

export function isChunkMarkedFlat(chunk: DecodedChunk): boolean {
  return (chunk.header.flags & CHUNK_FLAG_IS_FLAT) !== 0;
}

/** Pick grid resolution from planar deviation of a height field. */
export function meshGridSizeForHeights(
  heights: Float32Array,
  thresholdM: number,
  gridSize = Math.round(Math.sqrt(heights.length)),
): number {
  const dev = computePlanarDeviation(heights, gridSize);
  for (let i = 0; i < GRADUATED_MESH_SIZES.length; i++) {
    if (dev <= thresholdM * GRADUATED_DEVIATION_MULT[i]) {
      return GRADUATED_MESH_SIZES[i];
    }
  }
  return MESH_GRID_SIZE;
}

function chunkHasCoastlines(chunk?: DecodedChunk): boolean {
  const coasts = chunk?.coastPolylines;
  if (!coasts?.length) return false;
  return coasts.some((c) => c.kind === 'coastline' && c.points.length >= 4);
}

/** Pick render grid from the heights actually displayed on a patch. */
export function meshGridSizeForDisplay(
  heights: Float32Array,
  thresholdM: number,
  opts?: {
    gridSize?: number;
    chunk?: DecodedChunk;
    /** Tile is in flatTiles or under a flat ancestor in the quadtree. */
    underFlatAncestor?: boolean;
  },
): number {
  const gridSize = opts?.gridSize ?? PATCH_SIZE;
  // Coastline snap needs a dense lattice — don't collapse coastal tiles to a quad.
  if (chunkHasCoastlines(opts?.chunk)) return MESH_GRID_SIZE;
  if (opts?.underFlatAncestor) return FLAT_MESH_GRID_SIZE;
  if (opts?.chunk && heights === opts.chunk.heights && isChunkMarkedFlat(opts.chunk)) {
    return FLAT_MESH_GRID_SIZE;
  }
  return meshGridSizeForHeights(heights, thresholdM, gridSize);
}

/** Pick render grid resolution from chunk flatness and the runtime planar-error threshold. */
export function meshGridSizeForChunk(chunk: DecodedChunk, thresholdM: number): number {
  if (isChunkMarkedFlat(chunk) || isChunkFlat(chunk, thresholdM)) {
    return FLAT_MESH_GRID_SIZE;
  }
  return meshGridSizeForHeights(chunk.heights, thresholdM, Math.round(Math.sqrt(chunk.heights.length)));
}

/** Convenience check on a height field (used by tests and tooling). */
export function isHeightFieldFlat(
  heights: Float32Array,
  thresholdM: number,
  gridSize = Math.round(Math.sqrt(heights.length)),
): boolean {
  return isPlanarFlat(heights, gridSize, thresholdM);
}
