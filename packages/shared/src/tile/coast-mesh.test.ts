import { describe, expect, it } from 'vitest';
import { CubeFace } from '../constants.js';
import {
  classifyPoint,
  clipSegmentToRect,
  flattenSeaAndCoastHeights,
  pointInRing,
  prepareCoastlinesForMesh,
  remapCoastPolylines,
  snapGridUvsToCoasts,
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

  it('snaps interior grid verts onto a nearby coastline', () => {
    const coasts = [
      {
        kind: 'coastline' as const,
        points: new Float32Array([0, 0.5, 1, 0.5]),
      },
    ];
    const { uvs, snapped } = snapGridUvsToCoasts(5, coasts);
    // Center vert (2,2) starts at (0.5,0.5) — already on line.
    const c = (2 * 5 + 2) * 2;
    expect(uvs[c + 1]).toBeCloseTo(0.5, 5);

    // Vert (2,1) at (0.5, 0.25) is within one cell of v=0.5 on a 5-grid (cell=0.25).
    const nearIdx = 1 * 5 + 2;
    const near = nearIdx * 2;
    expect(uvs[near]).toBeCloseTo(0.5, 5);
    expect(uvs[near + 1]).toBeCloseTo(0.5, 5);
    expect(snapped[nearIdx]).toBe(1);

    // Border vert on the coastline may slide along the tile edge onto it.
    const westOnCoast = 2 * 5 + 0;
    expect(uvs[westOnCoast * 2]).toBeCloseTo(0, 5);
    expect(uvs[westOnCoast * 2 + 1]).toBeCloseTo(0.5, 5);
    expect(snapped[westOnCoast]).toBe(1);

    // Far border vert (bottom) stays off the coast.
    const bottom = 0 * 5 + 2;
    expect(uvs[bottom * 2 + 1]).toBeCloseTo(0, 5);
    expect(snapped[bottom]).toBe(0);
  });

  it('flattens water-side DEM samples to sea level', () => {
    const coasts = [
      {
        kind: 'coastline' as const,
        points: new Float32Array([0, 0.5, 1, 0.5]),
      },
    ];
    const size = 5;
    const heights = new Float32Array(size * size).fill(120);
    const flat = flattenSeaAndCoastHeights(heights, size, coasts);
    // Below coastline (v=0.25) is ocean → 0; above (v=0.75) stays land DEM.
    expect(flat[1 * size + 2]).toBe(0);
    expect(flat[3 * size + 2]).toBe(120);
    // On the shoreline band → 0.
    expect(flat[2 * size + 2]).toBe(0);
  });

  it('drops water rings and caps coastline segment count for mesh use', () => {
    const coasts = [
      { kind: 'waterRing' as const, points: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]) },
      { kind: 'coastline' as const, points: new Float32Array([0, 0.5, 1, 0.5]) },
    ];
    const prepared = prepareCoastlinesForMesh(coasts);
    expect(prepared).toHaveLength(1);
    expect(prepared[0].kind).toBe('coastline');
  });

  it('remaps coast UV from parent tile into a child', () => {
    const parent = { face: CubeFace.PosZ, lod: 1, x: 0, y: 0 };
    const child = { face: CubeFace.PosZ, lod: 2, x: 0, y: 0 };
    const coasts = [
      {
        kind: 'coastline' as const,
        points: new Float32Array([0.1, 0.1, 0.4, 0.1, 0.4, 0.4]),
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
