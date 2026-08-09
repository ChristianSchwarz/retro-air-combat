import { describe, expect, it } from 'vitest';
import {
  CHUNK_FLAG_IS_FLAT,
  CubeFace,
  PATCH_SIZE,
  computeNormals,
  computeRoughness,
  decodeChunk,
  encodeChunk,
  tileKeyString,
} from '../index.js';
import {
  DEFAULT_FLAT_THRESHOLD_M,
  ancestorTileKey,
  computePlanarDeviation,
  enforceRestrictedQuadtree,
  isChunkFlat,
  isFlatHeights,
  isFlatHeightRange,
  isUnderFlatAncestor,
  needsRestrictedSplit,
} from './lod-compression.js';

describe('lod compression', () => {
  it('detects zero planar deviation on constant heights', () => {
    const flat = new Float32Array(16);
    flat.fill(42);
    expect(computePlanarDeviation(flat, 4)).toBeLessThan(0.001);
    expect(isFlatHeights(flat, 5)).toBe(true);
  });

  it('detects zero planar deviation on a sloped plane (large height range)', () => {
    const heights = new Float32Array(16);
    for (let iy = 0; iy < 4; iy++) {
      for (let ix = 0; ix < 4; ix++) {
        heights[iy * 4 + ix] = 100 + 2 * ix + 3 * iy;
      }
    }
    expect(computePlanarDeviation(heights, 4)).toBeLessThan(0.001);
    expect(isFlatHeights(heights, DEFAULT_FLAT_THRESHOLD_M)).toBe(true);
    expect(isFlatHeightRange(100, 109, 5)).toBe(false);
  });

  it('rejects rough non-planar terrain', () => {
    const rough = new Float32Array(16);
    for (let iy = 0; iy < 4; iy++) {
      for (let ix = 0; ix < 4; ix++) {
        rough[iy * 4 + ix] = Math.sin(ix * 1.7) * Math.cos(iy * 2.1) * 80;
      }
    }
    expect(isFlatHeights(rough, 5)).toBe(false);
  });

  it('resolves ancestor tile keys', () => {
    const key = { face: CubeFace.PosZ, lod: 5, x: 12, y: 7 };
    expect(ancestorTileKey(key, 3)).toEqual({ face: CubeFace.PosZ, lod: 3, x: 3, y: 1 });
  });

  it('detects descendants of flat ancestors', () => {
    const flatParents = new Set(['4/2/1/0']);
    const child = { face: CubeFace.PosZ, lod: 4, x: 4, y: 2 };
    expect(isUnderFlatAncestor(child, flatParents)).toBe(true);
    expect(isUnderFlatAncestor({ face: CubeFace.PosZ, lod: 3, x: 2, y: 1 }, flatParents)).toBe(true);
    expect(isUnderFlatAncestor({ face: CubeFace.PosX, lod: 4, x: 4, y: 2 }, flatParents)).toBe(false);
  });

  it('encodes and reads flat chunk flag', () => {
    const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    heights.fill(250);
    const key = { face: CubeFace.PosY, lod: 3, x: 2, y: 1 };
    const encoded = encodeChunk({
      key,
      heights,
      normals: computeNormals(heights, PATCH_SIZE),
      roughness: computeRoughness(heights, PATCH_SIZE),
      isFlat: true,
    });
    const decoded = decodeChunk(encoded);
    expect(decoded.header.flags & CHUNK_FLAG_IS_FLAT).toBe(CHUNK_FLAG_IS_FLAT);
    expect(isChunkFlat(decoded)).toBe(true);
  });

  it('flags restricted split when edge neighbor is two LODs finer', () => {
    const coarse = { face: CubeFace.PosZ, lod: 5, x: 4, y: 3 };
    const fine = { face: CubeFace.PosZ, lod: 7, x: 20, y: 12 };
    const leaves = new Set([tileKeyString(coarse), tileKeyString(fine)]);
    expect(needsRestrictedSplit(coarse, leaves)).toBe(true);
  });

  it('enforces restricted quadtree by splitting coarse edge neighbors', () => {
    const coarse = { face: CubeFace.PosZ, lod: 5, x: 4, y: 3 };
    const fine = { face: CubeFace.PosZ, lod: 7, x: 20, y: 12 };
    const leaves = new Set([tileKeyString(coarse), tileKeyString(fine)]);

    enforceRestrictedQuadtree(leaves, 8);

    expect(leaves.has(tileKeyString(coarse))).toBe(false);
    expect(leaves.has(tileKeyString(fine))).toBe(true);
    for (const id of leaves) {
      const key = { face: CubeFace.PosZ, lod: Number(id.split('/')[1]), x: Number(id.split('/')[2]), y: Number(id.split('/')[3]) };
      expect(needsRestrictedSplit(key, leaves)).toBe(false);
    }
  });
});
