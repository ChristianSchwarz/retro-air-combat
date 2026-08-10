import { describe, expect, it } from 'vitest';
import { CubeFace } from '../constants.js';
import {
  classifyPoint,
  clipSegmentToRect,
  pointInRing,
  remapCoastPolylines,
  snapPointToGridBorder,
  triangulateGridWithCoasts,
} from './coast-mesh.js';

describe('coast-mesh', () => {
  it('clips a segment to a rect', () => {
    const clipped = clipSegmentToRect(-0.5, 0.5, 1.5, 0.5, 0, 0, 1, 1);
    expect(clipped).not.toBeNull();
    expect(clipped![0].u).toBeCloseTo(0, 5);
    expect(clipped![1].u).toBeCloseTo(1, 5);
  });

  it('detects points inside a water ring', () => {
    const ring = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    expect(pointInRing(0.5, 0.5, ring)).toBe(true);
    expect(pointInRing(1.5, 0.5, ring)).toBe(false);
  });

  it('classifies water on the right of a coastline', () => {
    const coasts = [
      {
        kind: 'coastline' as const,
        // Left→right along v=0.5; water on the right => below (smaller v)
        points: new Float32Array([0, 0.5, 1, 0.5]),
      },
    ];
    expect(classifyPoint(0.5, 0.25, [], coasts)).toBe(true);
    expect(classifyPoint(0.5, 0.75, [], coasts)).toBe(false);
  });

  it('splits a cell with a diagonal coastline into land and water tris', () => {
    const coasts = [
      {
        kind: 'coastline' as const,
        points: new Float32Array([0, 0, 1, 1]),
      },
    ];
    const tris = triangulateGridWithCoasts(2, coasts);
    expect(tris.length).toBeGreaterThanOrEqual(2);
    const water = tris.filter((t) => t.isWater);
    const land = tris.filter((t) => !t.isWater);
    expect(water.length).toBeGreaterThan(0);
    expect(land.length).toBeGreaterThan(0);
  });

  it('snaps border points to the mesh grid', () => {
    const p = snapPointToGridBorder({ u: 0, v: 0.37 }, 0, 0, 1 / 4, 1 / 4, 4);
    expect(p.u).toBe(0);
    expect(p.v).toBeCloseTo(0.25, 5);
  });

  it('remaps coast UV from parent tile into a child', () => {
    const parent = { face: CubeFace.PosZ, lod: 1, x: 0, y: 0 };
    const child = { face: CubeFace.PosZ, lod: 2, x: 0, y: 0 };
    const coasts = [
      {
        kind: 'waterRing' as const,
        // Parent UV covering the SW child quadrant roughly
        points: new Float32Array([0.1, 0.1, 0.4, 0.1, 0.4, 0.4, 0.1, 0.4, 0.1, 0.1]),
      },
    ];
    const remapped = remapCoastPolylines(coasts, parent, child);
    expect(remapped.length).toBeGreaterThan(0);
    for (let i = 0; i < remapped[0].points.length; i++) {
      expect(remapped[0].points[i]).toBeGreaterThanOrEqual(-1e-5);
      expect(remapped[0].points[i]).toBeLessThanOrEqual(1 + 1e-5);
    }
  });
});
