import { describe, expect, it } from 'vitest';
import {
  CHUNK_FLAG_IS_FLAT,
  CubeFace,
  MESH_GRID_SIZE,
  PATCH_SIZE,
  computeNormals,
  computeRoughness,
  decodeChunk,
  encodeChunk,
} from '../index.js';
import {
  FLAT_MESH_GRID_SIZE,
  isChunkMarkedFlat,
  meshGridSizeForChunk,
  meshGridSizeForDisplay,
  meshGridSizeForHeights,
} from './adaptive-mesh.js';

describe('adaptive mesh', () => {
  it('returns flat grid size for marked-flat chunks', () => {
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
    const chunk = decodeChunk(encoded);
    expect(isChunkMarkedFlat(chunk)).toBe(true);
    expect(meshGridSizeForChunk(chunk, 500)).toBe(FLAT_MESH_GRID_SIZE);
  });

  it('returns flat grid size for runtime planar chunks', () => {
    const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    heights.fill(1200);
    const chunk = decodeChunk(
      encodeChunk({
        key: { face: CubeFace.PosZ, lod: 4, x: 1, y: 1 },
        heights,
        normals: computeNormals(heights, PATCH_SIZE),
        roughness: computeRoughness(heights, PATCH_SIZE),
      }),
    );
    expect(meshGridSizeForChunk(chunk, 500)).toBe(FLAT_MESH_GRID_SIZE);
  });

  it('returns full grid size for rough terrain', () => {
    const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    for (let i = 0; i < heights.length; i++) {
      heights[i] = Math.sin(i * 0.17) * 120;
    }
    const chunk = decodeChunk(
      encodeChunk({
        key: { face: CubeFace.PosZ, lod: 4, x: 1, y: 1 },
        heights,
        normals: computeNormals(heights, PATCH_SIZE),
        roughness: computeRoughness(heights, PATCH_SIZE),
      }),
    );
    expect((chunk.header.flags & CHUNK_FLAG_IS_FLAT) === 0).toBe(true);
    expect(meshGridSizeForChunk(chunk, 5)).toBe(MESH_GRID_SIZE);
  });

  it('uses display heights for subsampled flat quadrants', () => {
    const parentHeights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    for (let i = 0; i < parentHeights.length; i++) {
      parentHeights[i] = Math.sin(i * 0.17) * 120;
    }
    expect(meshGridSizeForDisplay(parentHeights, 5, { gridSize: PATCH_SIZE })).toBe(MESH_GRID_SIZE);

    const flatQuadrant = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    flatQuadrant.fill(800);
    expect(meshGridSizeForDisplay(flatQuadrant, 500, { gridSize: PATCH_SIZE })).toBe(
      FLAT_MESH_GRID_SIZE,
    );
  });

  it('forces flat grid under flat ancestor', () => {
    const rough = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    for (let i = 0; i < rough.length; i++) rough[i] = Math.sin(i * 0.3) * 100;
    expect(
      meshGridSizeForDisplay(rough, 5, { gridSize: PATCH_SIZE, underFlatAncestor: true }),
    ).toBe(FLAT_MESH_GRID_SIZE);
  });

  it('graduates near-flat terrain to intermediate grids', () => {
    const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    for (let iy = 0; iy < PATCH_SIZE; iy++) {
      for (let ix = 0; ix < PATCH_SIZE; ix++) {
        heights[iy * PATCH_SIZE + ix] = 1000 + ix * 0.5 + iy * 0.3;
      }
    }
    expect(meshGridSizeForHeights(heights, 500, PATCH_SIZE)).toBe(FLAT_MESH_GRID_SIZE);

    for (let i = 0; i < heights.length; i++) {
      heights[i] += Math.sin(i * 0.4) * 80;
    }
    const mid = meshGridSizeForHeights(heights, 50, PATCH_SIZE);
    expect(mid).toBeGreaterThan(FLAT_MESH_GRID_SIZE);
    expect(mid).toBeLessThan(MESH_GRID_SIZE);
  });
});
