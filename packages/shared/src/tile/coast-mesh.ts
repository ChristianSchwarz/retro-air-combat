import type { CoastKind, CoastPolyline } from './chunk-format.js';
import type { TileKey } from '../constants.js';
import { tileBounds } from '../constants.js';

export interface MeshUvPoint {
  u: number;
  v: number;
}

export interface MeshTri {
  a: MeshUvPoint;
  b: MeshUvPoint;
  c: MeshUvPoint;
  isWater: boolean;
}

const EPS = 1e-7;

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

/**
 * Build flat-shaded triangles for an adaptive grid, cutting cells that coastlines cross.
 * Tile-border coast hits snap to the nearest grid border vertex so LOD edge stitch stays valid.
 */
export function triangulateGridWithCoasts(
  gridSize: number,
  coasts: CoastPolyline[],
): MeshTri[] {
  const cells = Math.max(1, gridSize - 1);
  const tris: MeshTri[] = [];
  const rings = coasts.filter((c) => c.kind === 'waterRing');
  const openCoasts = coasts.filter((c) => c.kind === 'coastline');

  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const u0 = cx / cells;
      const v0 = cy / cells;
      const u1 = (cx + 1) / cells;
      const v1 = (cy + 1) / cells;
      const onTileBorder =
        cx === 0 || cy === 0 || cx === cells - 1 || cy === cells - 1;

      const fragments = gatherCellFragments(u0, v0, u1, v1, openCoasts, rings, onTileBorder, cells);
      if (fragments.length === 0) {
        const isWater = classifyPoint((u0 + u1) * 0.5, (v0 + v1) * 0.5, rings, openCoasts);
        emitDefaultCell(tris, u0, v0, u1, v1, isWater);
        continue;
      }

      // Prefer a single clean cut; fall back to default if too complex.
      const cut = fragments[0];
      const split = splitCellByCut(u0, v0, u1, v1, cut.points, cut.kind, rings, openCoasts);
      if (!split) {
        const isWater = classifyPoint((u0 + u1) * 0.5, (v0 + v1) * 0.5, rings, openCoasts);
        emitDefaultCell(tris, u0, v0, u1, v1, isWater);
        continue;
      }
      for (const poly of split) {
        earClipPolygon(poly.points, poly.isWater, tris);
      }
    }
  }
  return tris;
}

function emitDefaultCell(
  tris: MeshTri[],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  isWater: boolean,
): void {
  const bl = { u: u0, v: v0 };
  const br = { u: u1, v: v0 };
  const tl = { u: u0, v: v1 };
  const tr = { u: u1, v: v1 };
  tris.push({ a: bl, b: br, c: tl, isWater });
  tris.push({ a: br, b: tr, c: tl, isWater });
}

interface CutFragment {
  kind: CoastKind;
  points: MeshUvPoint[];
}

function gatherCellFragments(
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  openCoasts: CoastPolyline[],
  rings: CoastPolyline[],
  onTileBorder: boolean,
  cells: number,
): CutFragment[] {
  const out: CutFragment[] = [];
  for (const coast of openCoasts) {
    const pts = polylinePoints(coast);
    const clipped = clipPolylineToRect(pts, u0, v0, u1, v1, false);
    for (const chain of clipped) {
      if (chain.length < 2) continue;
      out.push({
        kind: 'coastline',
        points: onTileBorder ? snapChainToGridBorder(chain, u0, v0, u1, v1, cells) : chain,
      });
    }
  }
  for (const ring of rings) {
    const pts = polylinePoints(ring);
    const clipped = clipPolylineToRect(pts, u0, v0, u1, v1, true);
    for (const chain of clipped) {
      if (chain.length < 2) continue;
      // Closed rings that only graze need an open cut through the cell.
      if (chain.length >= 2) {
        out.push({
          kind: 'waterRing',
          points: onTileBorder ? snapChainToGridBorder(chain, u0, v0, u1, v1, cells) : chain,
        });
      }
    }
  }
  return out;
}

function polylinePoints(coast: CoastPolyline): MeshUvPoint[] {
  const n = Math.floor(coast.points.length / 2);
  const pts: MeshUvPoint[] = [];
  for (let i = 0; i < n; i++) {
    pts.push({ u: coast.points[i * 2], v: coast.points[i * 2 + 1] });
  }
  return pts;
}

function snapChainToGridBorder(
  chain: MeshUvPoint[],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  cells: number,
): MeshUvPoint[] {
  return chain.map((p) => snapPointToGridBorder(p, u0, v0, u1, v1, cells));
}

/** Snap points that lie on the tile border to the nearest mesh grid vertex. */
export function snapPointToGridBorder(
  p: MeshUvPoint,
  _u0: number,
  _v0: number,
  _u1: number,
  _v1: number,
  cells: number,
): MeshUvPoint {
  const onUBorder = p.u <= EPS || p.u >= 1 - EPS;
  const onVBorder = p.v <= EPS || p.v >= 1 - EPS;
  if (!onUBorder && !onVBorder) return p;
  let u = p.u;
  let v = p.v;
  if (onUBorder) {
    u = p.u <= EPS ? 0 : 1;
    v = Math.round(p.v * cells) / cells;
  }
  if (onVBorder) {
    v = p.v <= EPS ? 0 : 1;
    u = Math.round(p.u * cells) / cells;
  }
  return { u, v };
}

function splitCellByCut(
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  cut: MeshUvPoint[],
  kind: CoastKind,
  rings: CoastPolyline[],
  openCoasts: CoastPolyline[],
): Array<{ points: MeshUvPoint[]; isWater: boolean }> | null {
  if (cut.length < 2) return null;
  const start = cut[0];
  const end = cut[cut.length - 1];
  if (!pointOnRectBoundary(start, u0, v0, u1, v1) || !pointOnRectBoundary(end, u0, v0, u1, v1)) {
    return null;
  }

  const boundary = rectBoundary(u0, v0, u1, v1);
  insertBoundaryPoint(boundary, start);
  insertBoundaryPoint(boundary, end);
  const iStart = boundary.findIndex((p) => nearlySame(p, start));
  const iEnd = boundary.findIndex((p) => nearlySame(p, end));
  if (iStart < 0 || iEnd < 0 || iStart === iEnd) return null;

  const pathA = boundaryPath(boundary, iStart, iEnd);
  const pathB = boundaryPath(boundary, iEnd, iStart);
  const cutFwd = dedupePoints(cut);
  const cutRev = [...cutFwd].reverse();

  const poly1 = dedupePoints([...cutFwd, ...pathA.slice(1)]);
  const poly2 = dedupePoints([...cutRev, ...pathB.slice(1)]);
  if (poly1.length < 3 || poly2.length < 3) return null;

  const c1 = polygonCentroid(poly1);
  const c2 = polygonCentroid(poly2);
  let w1: boolean;
  let w2: boolean;
  if (kind === 'waterRing') {
    w1 = classifyPoint(c1.u, c1.v, rings, openCoasts);
    w2 = classifyPoint(c2.u, c2.v, rings, openCoasts);
  } else {
    // OSM coastline: water on the right of the directed cut.
    w1 = pointRightOfPolyline(c1, cutFwd);
    w2 = pointRightOfPolyline(c2, cutFwd);
    // If both sides agree (degenerate), fall back to rings/height-agnostic rings only.
    if (w1 === w2) {
      w1 = classifyPoint(c1.u, c1.v, rings, openCoasts);
      w2 = classifyPoint(c2.u, c2.v, rings, openCoasts);
    }
  }

  return [
    { points: ensureCcw(poly1), isWater: w1 },
    { points: ensureCcw(poly2), isWater: w2 },
  ];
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
  // Open coastline: water on the right of the nearest segment.
  let bestDist = Infinity;
  let water = false;
  for (const coast of openCoasts) {
    const n = Math.floor(coast.points.length / 2);
    for (let i = 1; i < n; i++) {
      const ax = coast.points[(i - 1) * 2];
      const ay = coast.points[(i - 1) * 2 + 1];
      const bx = coast.points[i * 2];
      const by = coast.points[i * 2 + 1];
      const d = distToSegment2(u, v, ax, ay, bx, by);
      if (d < bestDist) {
        bestDist = d;
        // Cross product (B-A) x (P-A); positive => left, negative => right.
        const cross = (bx - ax) * (v - ay) - (by - ay) * (u - ax);
        water = cross < 0;
      }
    }
  }
  return water;
}

function pointRightOfPolyline(p: MeshUvPoint, line: MeshUvPoint[]): boolean {
  let best = Infinity;
  let right = false;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const d = distToSegment2(p.u, p.v, a.u, a.v, b.u, b.v);
    if (d < best) {
      best = d;
      const cross = (b.u - a.u) * (p.v - a.v) - (b.v - a.v) * (p.u - a.u);
      right = cross < 0;
    }
  }
  return right;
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

function earClipPolygon(points: MeshUvPoint[], isWater: boolean, out: MeshTri[]): void {
  const poly = dedupePoints(points);
  if (poly.length < 3) return;
  if (poly.length === 3) {
    out.push({ a: poly[0], b: poly[1], c: poly[2], isWater });
    return;
  }
  // Fan from first vertex — cell pieces are nearly convex.
  for (let i = 1; i + 1 < poly.length; i++) {
    out.push({ a: poly[0], b: poly[i], c: poly[i + 1], isWater });
  }
}

function rectBoundary(u0: number, v0: number, u1: number, v1: number): MeshUvPoint[] {
  return [
    { u: u0, v: v0 },
    { u: u1, v: v0 },
    { u: u1, v: v1 },
    { u: u0, v: v1 },
  ];
}

function pointOnRectBoundary(
  p: MeshUvPoint,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): boolean {
  const onU = Math.abs(p.u - u0) < 1e-5 || Math.abs(p.u - u1) < 1e-5;
  const onV = Math.abs(p.v - v0) < 1e-5 || Math.abs(p.v - v1) < 1e-5;
  const inU = p.u >= u0 - 1e-5 && p.u <= u1 + 1e-5;
  const inV = p.v >= v0 - 1e-5 && p.v <= v1 + 1e-5;
  return (onU && inV) || (onV && inU);
}

function insertBoundaryPoint(boundary: MeshUvPoint[], p: MeshUvPoint): number {
  // Expand boundary with p on the correct edge; return index of p.
  const n = boundary.length;
  for (let i = 0; i < n; i++) {
    const a = boundary[i];
    const b = boundary[(i + 1) % n];
    if (pointOnSegment(p, a, b)) {
      if (nearlySame(p, a)) return i;
      if (nearlySame(p, b)) return (i + 1) % boundary.length;
      boundary.splice(i + 1, 0, p);
      return i + 1;
    }
  }
  // Snap to nearest boundary vertex as fallback.
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < boundary.length; i++) {
    const d = Math.hypot(boundary[i].u - p.u, boundary[i].v - p.v);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function boundaryPath(boundary: MeshUvPoint[], from: number, to: number): MeshUvPoint[] {
  const out: MeshUvPoint[] = [boundary[from]];
  let i = from;
  const guard = boundary.length + 2;
  let steps = 0;
  while (i !== to && steps < guard) {
    i = (i + 1) % boundary.length;
    out.push(boundary[i]);
    steps++;
  }
  return out;
}

function pointOnSegment(p: MeshUvPoint, a: MeshUvPoint, b: MeshUvPoint): boolean {
  const abx = b.u - a.u;
  const aby = b.v - a.v;
  const apx = p.u - a.u;
  const apy = p.v - a.v;
  const cross = abx * apy - aby * apx;
  if (Math.abs(cross) > 1e-5) return false;
  const dot = apx * abx + apy * aby;
  if (dot < -1e-5) return false;
  const len2 = abx * abx + aby * aby;
  return dot <= len2 + 1e-5;
}

function nearlySame(a: MeshUvPoint, b: MeshUvPoint): boolean {
  return Math.hypot(a.u - b.u, a.v - b.v) < 1e-6;
}

function dedupePoints(pts: MeshUvPoint[]): MeshUvPoint[] {
  if (pts.length === 0) return [];
  const out: MeshUvPoint[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (!nearlySame(pts[i], out[out.length - 1])) out.push(pts[i]);
  }
  if (out.length > 2 && nearlySame(out[0], out[out.length - 1])) out.pop();
  return out;
}

function polygonCentroid(pts: MeshUvPoint[]): MeshUvPoint {
  let u = 0;
  let v = 0;
  for (const p of pts) {
    u += p.u;
    v += p.v;
  }
  return { u: u / pts.length, v: v / pts.length };
}

function ensureCcw(pts: MeshUvPoint[]): MeshUvPoint[] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.u * b.v - b.u * a.v;
  }
  return area < 0 ? [...pts].reverse() : pts;
}

function distToSegment2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  if (len2 < EPS) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  let t = ((px - ax) * abx + (py - ay) * aby) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * abx;
  const y = ay + t * aby;
  return (px - x) * (px - x) + (py - y) * (py - y);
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
