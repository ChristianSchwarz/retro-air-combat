import { describe, expect, it } from 'vitest';
import { CubeFace, tileKeyString } from '../constants.js';
import {
  edgesNeedingSnap,
  edgePolylineRange,
  hasCoarserNeighborAlongEdge,
  snapHeightMapEdges,
  snapMeshEdgesToNeighbors,
  snapMeshEdgesToWorldLine,
  stitchSameLodEdges,
} from './edge-stitch.js';

describe('edge stitch', () => {
  // From restricted-quadtree tests: coarse east edge meets finer neighbor.
  const coarse = { face: CubeFace.PosZ, lod: 5, x: 4, y: 3 };
  const fine = { face: CubeFace.PosZ, lod: 7, x: 20, y: 12 };
  const leaves = new Set([tileKeyString(coarse), tileKeyString(fine)]);

  it('detects coarser LOD neighbor along shared edge', () => {
    expect(hasCoarserNeighborAlongEdge(fine, 'west', leaves, new Map(), 33)).toBe(true);
    expect(hasCoarserNeighborAlongEdge(coarse, 'east', leaves, new Map(), 2)).toBe(false);
  });

  it('detects sparser mesh at same LOD', () => {
    const dense = { face: CubeFace.PosZ, lod: 4, x: 5, y: 2 };
    const sparse = { face: CubeFace.PosZ, lod: 4, x: 4, y: 2 };
    const ids = new Set([tileKeyString(dense), tileKeyString(sparse)]);
    const grids = new Map([
      [tileKeyString(dense), 33],
      [tileKeyString(sparse), 2],
    ]);
    expect(hasCoarserNeighborAlongEdge(dense, 'west', ids, grids, 33)).toBe(true);
  });

  it('linearizes height map border without changing corners', () => {
    const size = 5;
    const heights = new Float32Array(size * size);
    for (let iy = 0; iy < size; iy++) {
      for (let ix = 0; ix < size; ix++) {
        heights[iy * size + ix] = Math.sin(ix * 1.7) * 50 + Math.cos(iy * 2.1) * 40;
      }
    }
    const hSouth = heights[0];
    const hNorth = heights[(size - 1) * size];
    snapHeightMapEdges(heights, size, new Set(['west']));
    expect(heights[0]).toBe(hSouth);
    expect(heights[(size - 1) * size]).toBe(hNorth);
    for (let iy = 1; iy < size - 1; iy++) {
      const t = iy / (size - 1);
      const expected = hSouth * (1 - t) + hNorth * t;
      expect(heights[iy * size]).toBeCloseTo(expected, 5);
    }
  });

  it('collects edges needing snap for a fine tile', () => {
    const grids = new Map([[tileKeyString(coarse), 2]]);
    const snap = edgesNeedingSnap(fine, 33, leaves, grids);
    expect(snap.has('west')).toBe(true);
  });

  it('averages shared heights for same-LOD neighbors', () => {
    const a = { face: CubeFace.PosZ, lod: 4, x: 5, y: 2 };
    const b = { face: CubeFace.PosZ, lod: 4, x: 4, y: 2 };
    const ids = new Set([tileKeyString(a), tileKeyString(b)]);
    const grids = new Map([
      [tileKeyString(a), 33],
      [tileKeyString(b), 33],
    ]);
    const size = 5;
    const ha = new Float32Array(size * size);
    const hb = new Float32Array(size * size);
    ha.fill(100);
    hb.fill(200);
    const byId = new Map([
      [tileKeyString(a), ha],
      [tileKeyString(b), hb],
    ]);
    stitchSameLodEdges(ids, grids, byId, size);
    expect(ha[0]).toBe(150);
    expect(hb[size - 1]).toBe(150);
  });

  it('snaps mesh edge heights onto a 3D line between corners', () => {
    const size = 3;
    const gridSize = 3;
    const heights = new Float32Array(size * size);
    heights.fill(0);
    heights[(size - 1) * size] = 1000;
    const baseDir = new Float32Array(gridSize * gridSize * 3);
    const key = { face: CubeFace.PosY, lod: 2, x: 0, y: 0 };
    const before = heights[1 * size];
    snapMeshEdgesToWorldLine(
      heights,
      size,
      baseDir,
      gridSize,
      new Set(['west']),
      key,
      6371,
      1,
    );
    expect(heights[1 * size]).not.toBe(before);
  });

  it('maps fine edge to neighbor polyline sub-range at 2:1 LOD', () => {
    const coarse = { face: CubeFace.PosZ, lod: 5, x: 0, y: 3 };
    const fineWest = { face: CubeFace.PosZ, lod: 6, x: 0, y: 2 };
    const fineEast = { face: CubeFace.PosZ, lod: 6, x: 1, y: 2 };
    const west = edgePolylineRange(fineWest, 'north', coarse);
    expect(west.t0).toBeCloseTo(0, 5);
    expect(west.t1).toBeCloseTo(0.5, 5);
    const east = edgePolylineRange(fineEast, 'north', coarse);
    expect(east.t0).toBeCloseTo(0.5, 5);
    expect(east.t1).toBeCloseTo(1, 5);
  });

  it('snaps fine edge heights to coarser neighbor east edge', () => {
    const heightSize = 5;
    const fineGrid = 3;
    const coarseGrid = 2;
    const fineKey = { face: CubeFace.PosZ, lod: 7, x: 20, y: 12 };
    const coarseKey = { face: CubeFace.PosZ, lod: 5, x: 4, y: 3 };

    const fineHeights = new Float32Array(heightSize * heightSize);
    fineHeights.fill(50);
    const fineBaseDir = new Float32Array(fineGrid * fineGrid * 3);

    const coarseHeights = new Float32Array(heightSize * heightSize);
    coarseHeights.fill(50);
    for (let iy = 0; iy < heightSize; iy++) {
      coarseHeights[iy * heightSize + (heightSize - 1)] = 50 + iy * 200;
    }

    snapMeshEdgesToNeighbors(
      fineHeights,
      heightSize,
      fineBaseDir,
      fineGrid,
      fineKey,
      new Set(['west']),
      new Map([['west', { key: coarseKey, heights: coarseHeights, gridSize: coarseGrid }]]),
      6371,
      1,
    );

    const westBefore = 50;
    const westMid = fineHeights[2 * heightSize];
    expect(westMid).not.toBe(westBefore);
  });
});
