import { describe, expect, it } from 'vitest';
import {
  CHUNK_FLAG_IS_FLAT,
  CubeFace,
  PATCH_SIZE,
  computeNormals,
  computeRoughness,
  decodeChunk,
  encodeChunk,
} from '../index.js';
import {
  DEFAULT_FLAT_THRESHOLD_M,
  ancestorTileKey,
  isChunkFlat,
  isFlatHeightRange,
  isFlatHeights,
  isUnderFlatAncestor,
} from './lod-compression.js';

describe('lod compression', () => {
  it('detects flat height ranges', () => {
    expect(isFlatHeightRange(100, 120, 25)).toBe(true);
    expect(isFlatHeightRange(100, 130, 25)).toBe(false);
    expect(isFlatHeightRange(100, 100, DEFAULT_FLAT_THRESHOLD_M)).toBe(true);
  });

  it('detects flat height arrays', () => {
    const flat = new Float32Array(16);
    flat.fill(42);
    expect(isFlatHeights(flat, 5)).toBe(true);

    const rough = new Float32Array(16);
    for (let i = 0; i < rough.length; i++) rough[i] = i * 10;
    expect(isFlatHeights(rough, 50)).toBe(false);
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
});
