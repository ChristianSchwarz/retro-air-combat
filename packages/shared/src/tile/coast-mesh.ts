import type { CoastPolyline } from './chunk-format.js';
import type { TileKey } from '../constants.js';
import { tileBounds } from '../constants.js';

export interface MeshUvPoint {
  u: number;
  v: number;
}

export interface CoastSnapResult {
  /** Interleaved u,v — length `gridSize * gridSize * 2`. */
  uvs: Float32Array;
  /** 1 when the lattice vert was pulled onto a coastline. */
  snapped: Uint8Array;
}

const EPS = 1e-7;
/** Soft cap so remapped/coarse tiles cannot explode CPU during mesh rebuild. */
const MAX_COAST_SEGMENTS = 2048;
const SEG_BINS = 32;

/**
 * Remap coast polylines stored in source-tile UV into display-tile UV, clipping
 * to the display unit square. Returns empty when nothing overlaps.
 */
export function remapCoastPolylines(
  coasts: CoastPolyline[],
  sourceKey: TileKey,
  displayKey: TileKey,
): CoastPolyline[] {
  if (sourceKey.face !== displayKey.face) return [];
  if (
    sourceKey.lod === displayKey.lod &&
    sourceKey.x === displayKey.x &&
    sourceKey.y === displayKey.y
  ) {
    return coasts;
  }

  const src = tileBounds(sourceKey);
  const dst = tileBounds(displayKey);
  const srcDu = src.uMax - src.uMin;
  const srcDv = src.vMax - src.vMin;
  const dstDu = dst.uMax - dst.uMin;
  const dstDv = dst.vMax - dst.vMin;
  if (srcDu <= 0 || srcDv <= 0 || dstDu <= 0 || dstDv <= 0) return [];

  const out: CoastPolyline[] = [];
  for (const coast of coasts) {
    const n = Math.floor(coast.points.length / 2);
    if (n < 2) continue;
    const remapped: MeshUvPoint[] = [];
    for (let i = 0; i < n; i++) {
      const su = coast.points[i * 2];
      const sv = coast.points[i * 2 + 1];
      const faceU = src.uMin + su * srcDu;
      const faceV = src.vMin + sv * srcDv;
      remapped.push({
        u: (faceU - dst.uMin) / dstDu,
        v: (faceV - dst.vMin) / dstDv,
      });
    }
    const chains = clipPolylineToUnitSquare(remapped, coast.kind === 'waterRing');
    for (const chain of chains) {
      if (chain.length < 2) continue;
      const points = new Float32Array(chain.length * 2);
      for (let i = 0; i < chain.length; i++) {
        points[i * 2] = chain[i].u;
        points[i * 2 + 1] = chain[i].v;
      }
      out.push({ kind: coast.kind, points });
    }
  }
  return out;
}

/** Keep only open coastlines and decimate if a tile still has too many segments. */
export function prepareCoastlinesForMesh(coasts: CoastPolyline[]): CoastPolyline[] {
  const open = coasts.filter((c) => c.kind === 'coastline' && c.points.length >= 4);
  if (open.length === 0) return [];
  let segs = 0;
  for (const c of open) segs += Math.max(0, Math.floor(c.points.length / 2) - 1);
  if (segs <= MAX_COAST_SEGMENTS) return open;

  const stride = Math.max(1, Math.ceil(segs / MAX_COAST_SEGMENTS));
  const out: CoastPolyline[] = [];
  for (const coast of open) {
    const n = Math.floor(coast.points.length / 2);
    if (n < 2) continue;
    const pts: number[] = [];
    for (let i = 0; i < n; i += stride) {
      pts.push(coast.points[i * 2], coast.points[i * 2 + 1]);
    }
    const last = n - 1;
    if ((n - 1) % stride !== 0) {
      pts.push(coast.points[last * 2], coast.points[last * 2 + 1]);
    }
    if (pts.length >= 4) out.push({ kind: 'coastline', points: new Float32Array(pts) });
  }
  return out;
}

/**
 * Snap adaptive-grid UV verts onto nearby coastline segments so the terrain
 * lattice meets the vectors. Border verts may slide along the tile edge
 * (U or V stays locked) so LOD stitch remains valid.
 */
export function snapGridUvsToCoasts(gridSize: number, coasts: CoastPolyline[]): CoastSnapResult {
  const gLast = Math.max(1, gridSize - 1);
  const cell = 1 / gLast;
  const snapRadius = cell * 1.35;
  const snapR2 = snapRadius * snapRadius;
  const uvs = new Float32Array(gridSize * gridSize * 2);
  const snapped = new Uint8Array(gridSize * gridSize);
  const index = buildSegmentIndex(coasts, snapRadius);

  for (let iy = 0; iy < gridSize; iy++) {
    for (let ix = 0; ix < gridSize; ix++) {
      let u = ix / gLast;
      let v = iy / gLast;
      const onUBorder = ix === 0 || ix === gLast;
      const onVBorder = iy === 0 || iy === gLast;
      const idx = iy * gridSize + ix;
      if (index.count > 0) {
        const hit = nearestOnIndex(u, v, index);
        if (hit && hit.dist2 <= snapR2) {
          u = hit.u;
          v = hit.v;
          // Keep border verts on the shared tile edge; allow sliding along it.
          if (onUBorder) u = ix === 0 ? 0 : 1;
          if (onVBorder) v = iy === 0 ? 0 : 1;
          snapped[idx] = 1;
        }
      }
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  return { uvs, snapped };
}

/**
 * Water on the right of the nearest coastline (OSM convention), accelerated
 * with a segment grid. Optional raster mask catches inland water.
 */
export function isWaterAtUv(
  u: number,
  v: number,
  coasts: CoastPolyline[],
  waterMask?: Uint8Array | null,
  maskSize = 256,
): boolean {
  if (waterMask && sampleMask(waterMask, maskSize, u, v)) return true;
  const index = buildSegmentIndex(coasts, 0);
  if (index.count === 0) return false;
  const hit = nearestOnIndex(u, v, index);
  return hit?.waterRight ?? false;
}

/** Build a reusable segment index once per mesh rebuild. */
export function buildCoastQuery(coasts: CoastPolyline[]): CoastSegmentIndex {
  return buildSegmentIndex(coasts, 0);
}

export function isWaterAtUvIndexed(
  u: number,
  v: number,
  index: CoastSegmentIndex,
  waterMask?: Uint8Array | null,
  maskSize = 256,
): boolean {
  if (waterMask && sampleMask(waterMask, maskSize, u, v)) return true;
  if (index.count === 0) return false;
  return nearestOnIndex(u, v, index)?.waterRight ?? false;
}

/**
 * Force ocean (coastline water-side) + a thin shoreline band to 0 m.
 * Inland water from the OSM mask keeps its DEM height.
 */
export function flattenSeaAndCoastHeights(
  heights: Float32Array,
  heightSize: number,
  coasts: CoastPolyline[],
): Float32Array {
  const index = buildCoastQuery(coasts);
  if (index.count === 0) return heights;
  const out = heights.slice();
  const last = Math.max(1, heightSize - 1);
  // Thin band on the coast line itself (not inland) so shore verts sit at 0 m.
  const shoreR2 = (0.6 / last) * (0.6 / last);
  for (let iy = 0; iy < heightSize; iy++) {
    for (let ix = 0; ix < heightSize; ix++) {
      const u = ix / last;
      const v = iy / last;
      const hit = nearestOnIndex(u, v, index);
      if (!hit) continue;
      // Ocean side of OSM coastline + the coastline strip → sea level.
      if (hit.waterRight || hit.dist2 <= shoreR2) {
        out[iy * heightSize + ix] = 0;
      }
    }
  }
  return out;
}

/** True when UV is on the ocean side of a coastline (ignores inland water masks). */
export function isOceanAtUvIndexed(u: number, v: number, index: CoastSegmentIndex): boolean {
  if (index.count === 0) return false;
  return nearestOnIndex(u, v, index)?.waterRight ?? false;
}

export function classifyPoint(
  u: number,
  v: number,
  rings: CoastPolyline[],
  openCoasts: CoastPolyline[],
): boolean {
  for (const ring of rings) {
    if (pointInRing(u, v, ring.points)) return true;
  }
  return isWaterAtUv(u, v, openCoasts);
}

export function pointInRing(u: number, v: number, points: Float32Array): boolean {
  const n = Math.floor(points.length / 2);
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = points[i * 2];
    const yi = points[i * 2 + 1];
    const xj = points[j * 2];
    const yj = points[j * 2 + 1];
    const intersect =
      yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi + EPS) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function clipPolylineToUnitSquare(pts: MeshUvPoint[], closed: boolean): MeshUvPoint[][] {
  return clipPolylineToRect(pts, 0, 0, 1, 1, closed);
}

/** Clip a polyline to an axis-aligned rect; returns open chains. */
export function clipPolylineToRect(
  pts: MeshUvPoint[],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  closed: boolean,
): MeshUvPoint[][] {
  if (pts.length < 2) return [];
  const seq = closed && pts.length >= 3 ? [...pts, pts[0]] : pts;
  const chains: MeshUvPoint[][] = [];
  let current: MeshUvPoint[] = [];

  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1];
    const b = seq[i];
    const clipped = clipSegmentToRect(a.u, a.v, b.u, b.v, u0, v0, u1, v1);
    if (!clipped) {
      if (current.length >= 2) chains.push(current);
      current = [];
      continue;
    }
    const [c0, c1] = clipped;
    if (current.length === 0) {
      current.push(c0, c1);
    } else if (nearlySame(current[current.length - 1], c0)) {
      current.push(c1);
    } else {
      chains.push(current);
      current = [c0, c1];
    }
  }
  if (current.length >= 2) chains.push(current);
  return chains;
}

export function clipSegmentToRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [MeshUvPoint, MeshUvPoint] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - minX, maxX - x0, y0 - minY, maxY - y0];
  for (let i = 0; i < 4; i++) {
    const pi = p[i];
    const qi = q[i];
    if (Math.abs(pi) < 1e-12) {
      if (qi < 0) return null;
      continue;
    }
    const r = qi / pi;
    if (pi < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  if (t0 > t1) return null;
  return [
    { u: x0 + t0 * dx, v: y0 + t0 * dy },
    { u: x0 + t1 * dx, v: y0 + t1 * dy },
  ];
}

export interface CoastSegmentIndex {
  /** Packed ax,ay,bx,by per segment. */
  segs: Float32Array;
  count: number;
  bins: number[][];
  binCount: number;
}

function buildSegmentIndex(coasts: CoastPolyline[], pad: number): CoastSegmentIndex {
  const tmp: number[] = [];
  for (const coast of coasts) {
    if (coast.kind !== 'coastline') continue;
    const n = Math.floor(coast.points.length / 2);
    for (let i = 1; i < n; i++) {
      tmp.push(
        coast.points[(i - 1) * 2],
        coast.points[(i - 1) * 2 + 1],
        coast.points[i * 2],
        coast.points[i * 2 + 1],
      );
      if (tmp.length / 4 >= MAX_COAST_SEGMENTS) break;
    }
    if (tmp.length / 4 >= MAX_COAST_SEGMENTS) break;
  }
  const count = tmp.length / 4;
  const segs = new Float32Array(tmp);
  const binCount = SEG_BINS;
  const bins: number[][] = Array.from({ length: binCount * binCount }, () => []);
  for (let i = 0; i < count; i++) {
    const ax = segs[i * 4];
    const ay = segs[i * 4 + 1];
    const bx = segs[i * 4 + 2];
    const by = segs[i * 4 + 3];
    const minU = Math.min(ax, bx) - pad;
    const maxU = Math.max(ax, bx) + pad;
    const minV = Math.min(ay, by) - pad;
    const maxV = Math.max(ay, by) + pad;
    const u0 = clampBin(minU, binCount);
    const u1 = clampBin(maxU, binCount);
    const v0 = clampBin(minV, binCount);
    const v1 = clampBin(maxV, binCount);
    for (let bv = v0; bv <= v1; bv++) {
      for (let bu = u0; bu <= u1; bu++) {
        bins[bv * binCount + bu].push(i);
      }
    }
  }
  return { segs, count, bins, binCount };
}

function clampBin(t: number, binCount: number): number {
  return Math.max(0, Math.min(binCount - 1, Math.floor(t * binCount)));
}

function nearestOnIndex(
  u: number,
  v: number,
  index: CoastSegmentIndex,
): { u: number; v: number; dist2: number; waterRight: boolean } | null {
  if (index.count === 0) return null;
  const bu = clampBin(u, index.binCount);
  const bv = clampBin(v, index.binCount);
  let bestDist = Infinity;
  let bestU = u;
  let bestV = v;
  let waterRight = false;
  let found = false;

  const consider = (i: number): void => {
    const ax = index.segs[i * 4];
    const ay = index.segs[i * 4 + 1];
    const bx = index.segs[i * 4 + 2];
    const by = index.segs[i * 4 + 3];
    const abx = bx - ax;
    const aby = by - ay;
    const len2 = abx * abx + aby * aby;
    let t = 0;
    if (len2 > EPS) {
      t = ((u - ax) * abx + (v - ay) * aby) / len2;
      t = Math.max(0, Math.min(1, t));
    }
    const pu = ax + t * abx;
    const pv = ay + t * aby;
    const dist2 = (u - pu) * (u - pu) + (v - pv) * (v - pv);
    if (dist2 < bestDist) {
      bestDist = dist2;
      bestU = pu;
      bestV = pv;
      // Water on the right of directed coastline A→B.
      waterRight = abx * (v - ay) - aby * (u - ax) < 0;
      found = true;
    }
  };

  // Prefer local bins; fall back to full scan if empty (rare).
  let local = 0;
  for (let dv = -1; dv <= 1; dv++) {
    for (let du = -1; du <= 1; du++) {
      const x = bu + du;
      const y = bv + dv;
      if (x < 0 || y < 0 || x >= index.binCount || y >= index.binCount) continue;
      const bin = index.bins[y * index.binCount + x];
      for (const i of bin) {
        consider(i);
        local++;
      }
    }
  }
  if (!found || local === 0) {
    for (let i = 0; i < index.count; i++) consider(i);
  }
  return found ? { u: bestU, v: bestV, dist2: bestDist, waterRight } : null;
}

function sampleMask(mask: Uint8Array, size: number, u: number, v: number): boolean {
  const x = Math.max(0, Math.min(size - 1, (u * size) | 0));
  const y = Math.max(0, Math.min(size - 1, (v * size) | 0));
  return mask[y * size + x] > 127;
}

function nearlySame(a: MeshUvPoint, b: MeshUvPoint): boolean {
  return Math.hypot(a.u - b.u, a.v - b.v) < 1e-6;
}
