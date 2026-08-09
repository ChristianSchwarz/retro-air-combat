import {
  MESH_GRID_SIZE,
  TileKey,
  tileBounds,
  tileKeyString,
} from '../constants.js';
import { faceUvToDirection, sampleGridUv } from '../projection/cube-sphere.js';
import { tilesShareEdge, type TileEdge } from './lod-compression.js';

export type { TileEdge };

function parseTileKeyFromString(id: string): TileKey {
  const [face, lod, x, y] = id.split('/').map(Number);
  return { face: face as TileKey['face'], lod, x, y };
}

/** Find the adjacent visible leaf sharing `edge`, if any. */
export function findAdjacentLeafAlongEdge(
  key: TileKey,
  edge: TileEdge,
  leaves: ReadonlySet<string>,
): string | null {
  const selfId = tileKeyString(key);
  for (const id of leaves) {
    if (id === selfId) continue;
    if (tilesShareEdge(key, parseTileKeyFromString(id), edge)) return id;
  }
  return null;
}

/** True when a visible neighbor along `edge` is coarser (lower LOD or sparser mesh). */
export function hasCoarserNeighborAlongEdge(
  key: TileKey,
  edge: TileEdge,
  leaves: ReadonlySet<string>,
  meshGridSizeById: ReadonlyMap<string, number>,
  selfMeshGridSize: number,
): boolean {
  const selfId = tileKeyString(key);
  for (const id of leaves) {
    if (id === selfId) continue;
    const other = parseTileKeyFromString(id);
    if (!tilesShareEdge(key, other, edge)) continue;
    if (other.lod < key.lod) return true;
    if (other.lod === key.lod) {
      const otherGrid = meshGridSizeById.get(id) ?? MESH_GRID_SIZE;
      if (otherGrid < selfMeshGridSize) return true;
    }
  }
  return false;
}

/** Edges of a fine tile that must snap to a coarser neighbor's straight border. */
export function edgesNeedingSnap(
  key: TileKey,
  meshGridSize: number,
  leaves: ReadonlySet<string>,
  meshGridSizeById: ReadonlyMap<string, number>,
): Set<TileEdge> {
  const edges: TileEdge[] = ['west', 'east', 'north', 'south'];
  const snap = new Set<TileEdge>();
  for (const edge of edges) {
    if (hasCoarserNeighborAlongEdge(key, edge, leaves, meshGridSizeById, meshGridSize)) {
      snap.add(edge);
    }
  }
  return snap;
}

/** Average heights on shared borders between same-LOD, same-mesh-resolution neighbors. */
export function stitchSameLodEdges(
  leaves: ReadonlySet<string>,
  meshGridSizeById: ReadonlyMap<string, number>,
  heightsById: Map<string, Float32Array>,
  heightSize: number,
): void {
  const last = heightSize - 1;
  for (const id of leaves) {
    const key = parseTileKeyFromString(id);
    const grid = meshGridSizeById.get(id) ?? MESH_GRID_SIZE;
    const heights = heightsById.get(id);
    if (!heights) continue;

    for (const edge of ['west', 'east', 'north', 'south'] as TileEdge[]) {
      const neighborId = findAdjacentLeafAlongEdge(key, edge, leaves);
      if (!neighborId || id >= neighborId) continue;
      const neighborKey = parseTileKeyFromString(neighborId);
      if (neighborKey.lod !== key.lod) continue;
      if ((meshGridSizeById.get(neighborId) ?? MESH_GRID_SIZE) !== grid) continue;
      const neighborHeights = heightsById.get(neighborId);
      if (!neighborHeights) continue;
      averageSharedEdge(heights, neighborHeights, last, edge);
    }
  }
}

function averageSharedEdge(
  a: Float32Array,
  b: Float32Array,
  last: number,
  edgeA: TileEdge,
): void {
  const stride = last + 1;
  switch (edgeA) {
    case 'west':
      for (let iy = 0; iy <= last; iy++) {
        const avg = (a[iy * stride] + b[iy * stride + last]) * 0.5;
        a[iy * stride] = avg;
        b[iy * stride + last] = avg;
      }
      break;
    case 'east':
      for (let iy = 0; iy <= last; iy++) {
        const avg = (a[iy * stride + last] + b[iy * stride]) * 0.5;
        a[iy * stride + last] = avg;
        b[iy * stride] = avg;
      }
      break;
    case 'south':
      for (let ix = 0; ix <= last; ix++) {
        const avg = (a[ix] + b[last * stride + ix]) * 0.5;
        a[ix] = avg;
        b[last * stride + ix] = avg;
      }
      break;
    case 'north':
      for (let ix = 0; ix <= last; ix++) {
        const avg = (a[last * stride + ix] + b[ix]) * 0.5;
        a[last * stride + ix] = avg;
        b[ix] = avg;
      }
      break;
  }
}

/**
 * @deprecated Height-only ramps do not align edges on a sphere; use snapMeshEdgesToWorldLine.
 */
export function snapHeightMapEdges(
  heights: Float32Array,
  size: number,
  edges: ReadonlySet<TileEdge>,
): void {
  if (edges.size === 0) return;
  const last = size - 1;
  if (edges.has('west')) {
    const hSouth = heights[0];
    const hNorth = heights[last * size];
    for (let iy = 1; iy < last; iy++) {
      const t = iy / last;
      heights[iy * size] = hSouth * (1 - t) + hNorth * t;
    }
  }
  if (edges.has('east')) {
    const hSouth = heights[last];
    const hNorth = heights[last * size + last];
    for (let iy = 1; iy < last; iy++) {
      const t = iy / last;
      heights[iy * size + last] = hSouth * (1 - t) + hNorth * t;
    }
  }
  if (edges.has('south')) {
    const hWest = heights[0];
    const hEast = heights[last];
    for (let ix = 1; ix < last; ix++) {
      const t = ix / last;
      heights[ix] = hWest * (1 - t) + hEast * t;
    }
  }
  if (edges.has('north')) {
    const hWest = heights[last * size];
    const hEast = heights[last * size + last];
    for (let ix = 1; ix < last; ix++) {
      const t = ix / last;
      heights[last * size + ix] = hWest * (1 - t) + hEast * t;
    }
  }
}

const OPPOSITE_EDGE: Record<TileEdge, TileEdge> = {
  west: 'east',
  east: 'west',
  north: 'south',
  south: 'north',
};

type Vec3 = { x: number; y: number; z: number };

function meshWorldAt(
  key: TileKey,
  ix: number,
  iy: number,
  gridSize: number,
  heights: Float32Array,
  heightSize: number,
  planetRadiusKm: number,
  heightScale: number,
): Vec3 {
  const bounds = tileBounds(key);
  const gLast = gridSize - 1;
  const hLast = heightSize - 1;
  const { u, v } = sampleGridUv(bounds, ix, iy, gridSize);
  const dir = faceUvToDirection(key.face, u, v);
  const tx = Math.round((ix / gLast) * hLast);
  const ty = Math.round((iy / gLast) * hLast);
  const hM = heights[ty * heightSize + tx];
  const r = planetRadiusKm + (hM * heightScale) / 1000;
  return { x: dir.x * r, y: dir.y * r, z: dir.z * r };
}

function edgePolyline(
  key: TileKey,
  edge: TileEdge,
  gridSize: number,
  heights: Float32Array,
  heightSize: number,
  planetRadiusKm: number,
  heightScale: number,
): Vec3[] {
  const gLast = gridSize - 1;
  const pts: Vec3[] = [];
  switch (edge) {
    case 'west':
      for (let iy = 0; iy <= gLast; iy++) {
        pts.push(meshWorldAt(key, 0, iy, gridSize, heights, heightSize, planetRadiusKm, heightScale));
      }
      break;
    case 'east':
      for (let iy = 0; iy <= gLast; iy++) {
        pts.push(meshWorldAt(key, gLast, iy, gridSize, heights, heightSize, planetRadiusKm, heightScale));
      }
      break;
    case 'south':
      for (let ix = 0; ix <= gLast; ix++) {
        pts.push(meshWorldAt(key, ix, 0, gridSize, heights, heightSize, planetRadiusKm, heightScale));
      }
      break;
    case 'north':
      for (let ix = 0; ix <= gLast; ix++) {
        pts.push(meshWorldAt(key, ix, gLast, gridSize, heights, heightSize, planetRadiusKm, heightScale));
      }
      break;
  }
  return pts;
}

/** Map fine-tile edge parameter [0,1] onto the neighbor polyline's [t0,t1] sub-range. */
export function edgePolylineRange(
  fineKey: TileKey,
  edge: TileEdge,
  neighborKey: TileKey,
): { t0: number; t1: number } {
  const fb = tileBounds(fineKey);
  const nb = tileBounds(neighborKey);
  switch (edge) {
    case 'south':
    case 'north': {
      const span = nb.uMax - nb.uMin;
      return {
        t0: (fb.uMin - nb.uMin) / span,
        t1: (fb.uMax - nb.uMin) / span,
      };
    }
    case 'west':
    case 'east': {
      const span = nb.vMax - nb.vMin;
      return {
        t0: (fb.vMin - nb.vMin) / span,
        t1: (fb.vMax - nb.vMin) / span,
      };
    }
  }
}

function interpolatePolyline(pts: Vec3[], t: number): Vec3 {
  if (pts.length <= 1) return pts[0] ?? { x: 0, y: 0, z: 0 };
  const f = t * (pts.length - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(i0 + 1, pts.length - 1);
  const u = f - i0;
  return {
    x: pts[i0].x * (1 - u) + pts[i1].x * u,
    y: pts[i0].y * (1 - u) + pts[i1].y * u,
    z: pts[i0].z * (1 - u) + pts[i1].z * u,
  };
}

export interface NeighborEdgeInfo {
  key: TileKey;
  heights: Float32Array;
  gridSize: number;
}

/**
 * Snap fine-tile edge vertices onto the coarser neighbor's edge polyline in world space.
 * Fixes cross-LOD gaps when both tiles share the same mesh grid (e.g. 9×9 vs 9×9).
 */
export function snapMeshEdgesToNeighbors(
  fineHeights: Float32Array,
  heightSize: number,
  fineBaseDir: Float32Array,
  fineGridSize: number,
  fineKey: TileKey,
  edges: ReadonlySet<TileEdge>,
  neighborByEdge: ReadonlyMap<TileEdge, NeighborEdgeInfo>,
  planetRadiusKm: number,
  heightScale: number,
): void {
  if (edges.size === 0) return;
  const hLast = heightSize - 1;
  const gLast = fineGridSize - 1;

  const writeVertex = (ix: number, iy: number, wx: number, wy: number, wz: number) => {
    const r = Math.hypot(wx, wy, wz);
    const dir = { x: wx / r, y: wy / r, z: wz / r };
    const hM = ((r - planetRadiusKm) * 1000) / heightScale;
    const idx = iy * fineGridSize + ix;
    fineBaseDir[idx * 3] = dir.x;
    fineBaseDir[idx * 3 + 1] = dir.y;
    fineBaseDir[idx * 3 + 2] = dir.z;
    const tx = Math.round((ix / gLast) * hLast);
    const ty = Math.round((iy / gLast) * hLast);
    fineHeights[ty * heightSize + tx] = hM;
  };

  const writeHeightStrip = (edge: TileEdge, hAtLocalT: (localT: number) => number) => {
    for (let tIdx = 0; tIdx <= hLast; tIdx++) {
      const hM = hAtLocalT(tIdx / hLast);
      switch (edge) {
        case 'west':
          fineHeights[tIdx * heightSize] = hM;
          break;
        case 'east':
          fineHeights[tIdx * heightSize + hLast] = hM;
          break;
        case 'south':
          fineHeights[tIdx] = hM;
          break;
        case 'north':
          fineHeights[hLast * heightSize + tIdx] = hM;
          break;
      }
    }
  };

  for (const edge of edges) {
    const neighbor = neighborByEdge.get(edge);
    if (!neighbor) continue;

    const poly = edgePolyline(
      neighbor.key,
      OPPOSITE_EDGE[edge],
      neighbor.gridSize,
      neighbor.heights,
      heightSize,
      planetRadiusKm,
      heightScale,
    );

    const { t0, t1 } = edgePolylineRange(fineKey, edge, neighbor.key);
    const mapT = (localT: number) => t0 + localT * (t1 - t0);

    const hAtLocalT = (localT: number) => {
      const w = interpolatePolyline(poly, mapT(localT));
      const r = Math.hypot(w.x, w.y, w.z);
      return ((r - planetRadiusKm) * 1000) / heightScale;
    };

    switch (edge) {
      case 'west':
        for (let iy = 0; iy <= gLast; iy++) {
          const w = interpolatePolyline(poly, mapT(iy / gLast));
          writeVertex(0, iy, w.x, w.y, w.z);
        }
        writeHeightStrip('west', hAtLocalT);
        break;
      case 'east':
        for (let iy = 0; iy <= gLast; iy++) {
          const w = interpolatePolyline(poly, mapT(iy / gLast));
          writeVertex(gLast, iy, w.x, w.y, w.z);
        }
        writeHeightStrip('east', hAtLocalT);
        break;
      case 'south':
        for (let ix = 0; ix <= gLast; ix++) {
          const w = interpolatePolyline(poly, mapT(ix / gLast));
          writeVertex(ix, 0, w.x, w.y, w.z);
        }
        writeHeightStrip('south', hAtLocalT);
        break;
      case 'north':
        for (let ix = 0; ix <= gLast; ix++) {
          const w = interpolatePolyline(poly, mapT(ix / gLast));
          writeVertex(ix, gLast, w.x, w.y, w.z);
        }
        writeHeightStrip('north', hAtLocalT);
        break;
    }
  }
}

/**
 * Fallback: place edge vertices on straight 3D lines between own corner positions.
 */
export function snapMeshEdgesToWorldLine(
  heights: Float32Array,
  heightSize: number,
  _baseDir: Float32Array,
  gridSize: number,
  edges: ReadonlySet<TileEdge>,
  key: TileKey,
  planetRadiusKm: number,
  heightScale: number,
): void {
  if (edges.size === 0) return;
  const bounds = tileBounds(key);
  const hLast = heightSize - 1;
  const gLast = gridSize - 1;

  const heightAtMesh = (ix: number, iy: number): number => {
    const tx = Math.round((ix / gLast) * hLast);
    const ty = Math.round((iy / gLast) * hLast);
    return heights[ty * heightSize + tx];
  };

  const worldAtMesh = (ix: number, iy: number) => {
    const { u, v } = sampleGridUv(bounds, ix, iy, gridSize);
    const dir = faceUvToDirection(key.face, u, v);
    const hM = heightAtMesh(ix, iy);
    const r = planetRadiusKm + (hM * heightScale) / 1000;
    return { x: dir.x * r, y: dir.y * r, z: dir.z * r };
  };

  const writeHeightColumn = (edge: TileEdge, hMAtT: (t: number) => number): void => {
    for (let tIdx = 0; tIdx <= hLast; tIdx++) {
      const t = tIdx / hLast;
      const hM = hMAtT(t);
      switch (edge) {
        case 'west':
          heights[tIdx * heightSize] = hM;
          break;
        case 'east':
          heights[tIdx * heightSize + hLast] = hM;
          break;
        case 'south':
          heights[tIdx] = hM;
          break;
        case 'north':
          heights[hLast * heightSize + tIdx] = hM;
          break;
      }
    }
  };

  const snapVertical = (edge: 'west' | 'east', ix: number) => {
    const p0 = worldAtMesh(ix, 0);
    const p1 = worldAtMesh(ix, gLast);
    writeHeightColumn(edge, (t) => {
      const r = Math.hypot(
        p0.x * (1 - t) + p1.x * t,
        p0.y * (1 - t) + p1.y * t,
        p0.z * (1 - t) + p1.z * t,
      );
      return ((r - planetRadiusKm) * 1000) / heightScale;
    });
  };

  const snapHorizontal = (edge: 'south' | 'north', iy: number) => {
    const p0 = worldAtMesh(0, iy);
    const p1 = worldAtMesh(gLast, iy);
    writeHeightColumn(edge, (t) => {
      const r = Math.hypot(
        p0.x * (1 - t) + p1.x * t,
        p0.y * (1 - t) + p1.y * t,
        p0.z * (1 - t) + p1.z * t,
      );
      return ((r - planetRadiusKm) * 1000) / heightScale;
    });
  };

  if (edges.has('west')) snapVertical('west', 0);
  if (edges.has('east')) snapVertical('east', gLast);
  if (edges.has('south')) snapHorizontal('south', 0);
  if (edges.has('north')) snapHorizontal('north', gLast);
}
