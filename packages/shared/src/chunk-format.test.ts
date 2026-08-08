import { describe, expect, it } from 'vitest';
import {
  CHUNK_MAGIC,
  CubeFace,
  PATCH_SIZE,
  decodeChunk,
  encodeChunk,
  computeNormals,
  computeRoughness,
  directionToLatLon,
  faceUvToDirection,
  latLonToFaceUv,
} from './index.js';

describe('cube-sphere projection', () => {
  it('round-trips lat/lon through face UV', () => {
    const lat = 48.137;
    const lon = 11.575;
    const { face, u, v } = latLonToFaceUv(lat, lon);
    const dir = faceUvToDirection(face, u, v);
    const result = directionToLatLon(dir);
    expect(result.lat).toBeCloseTo(lat, 1);
    expect(result.lon).toBeCloseTo(lon, 1);
  });
});

describe('chunk format', () => {
  it('encodes and decodes a chunk', () => {
    const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    for (let i = 0; i < heights.length; i++) {
      heights[i] = Math.sin(i * 0.01) * 100;
    }
    const normals = computeNormals(heights, PATCH_SIZE);
    const roughness = computeRoughness(heights, PATCH_SIZE);

    const key = { face: CubeFace.PosZ, lod: 2, x: 1, y: 0 };
    const encoded = encodeChunk({ key, heights, normals, roughness });
    const decoded = decodeChunk(encoded);

    expect(decoded.header.magic).toBe(CHUNK_MAGIC);
    expect(decoded.key).toEqual(key);
    expect(decoded.heights[0]).toBeCloseTo(heights[0], 4);
    expect(decoded.normals[0]).toBe(normals[0]);
    expect(decoded.roughness[10]).toBe(roughness[10]);
  });
});
