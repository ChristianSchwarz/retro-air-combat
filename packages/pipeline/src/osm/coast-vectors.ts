import {
  TileKey,
  latLonToFaceUv,
  tileBounds,
  type CoastPolyline,
} from '@retro/shared';
import { OsmData, wayToLatLonPoints } from './osm-parser.js';

export type { CoastPolyline };

/**
 * Project OSM coastlines into tile-local UV polylines for mesh snap/paint.
 * Water polygons stay on the raster mask — including them as rings tanks mesh CPU.
 */
export function extractCoastPolylines(key: TileKey, osm: OsmData): CoastPolyline[] {
  const out: CoastPolyline[] = [];

  for (const way of osm.coastlines) {
    const geo = wayToLatLonPoints(way, osm.nodes);
    const clipped = projectAndClip(key, geo);
    for (const poly of clipped) {
      if (poly.length >= 4) out.push({ kind: 'coastline', points: poly });
    }
  }

  return out;
}

function projectAndClip(
  key: TileKey,
  geo: Array<{ lat: number; lon: number }>,
): Float32Array[] {
  if (geo.length < 2) return [];
  const bounds = tileBounds(key);
  const du = bounds.uMax - bounds.uMin;
  const dv = bounds.vMax - bounds.vMin;
  if (du <= 0 || dv <= 0) return [];

  const facePts: Array<{ u: number; v: number } | null> = [];
  for (const p of geo) {
    const { face, u, v } = latLonToFaceUv(p.lat, p.lon);
    if (face !== key.face) {
      facePts.push(null);
      continue;
    }
    facePts.push({
      u: (u - bounds.uMin) / du,
      v: (v - bounds.vMin) / dv,
    });
  }

  const chains: Array<Array<{ u: number; v: number }>> = [];
  let current: Array<{ u: number; v: number }> = [];

  for (let i = 1; i < facePts.length; i++) {
    const a = facePts[i - 1];
    const b = facePts[i];
    if (!a || !b) {
      if (current.length >= 2) chains.push(current);
      current = [];
      continue;
    }
    const clipped = clipSegmentToUnitSquare(a.u, a.v, b.u, b.v);
    if (!clipped) {
      if (current.length >= 2) chains.push(current);
      current = [];
      continue;
    }
    const [c0, c1] = clipped;
    if (current.length === 0) {
      current.push(c0, c1);
    } else {
      const last = current[current.length - 1];
      if (Math.hypot(last.u - c0.u, last.v - c0.v) > 1e-5) {
        chains.push(current);
        current = [c0, c1];
      } else {
        // Drop micro-segments; keep original OSM density (no densify).
        if (Math.hypot(last.u - c1.u, last.v - c1.v) > 1e-5) current.push(c1);
      }
    }
  }
  if (current.length >= 2) chains.push(current);

  return chains.map((chain) => {
    const out = new Float32Array(chain.length * 2);
    for (let i = 0; i < chain.length; i++) {
      out[i * 2] = chain[i].u;
      out[i * 2 + 1] = chain[i].v;
    }
    return out;
  });
}

/** Liang-Barsky clip of segment to [0,1]². */
export function clipSegmentToUnitSquare(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): [{ u: number; v: number }, { u: number; v: number }] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0, 1 - x0, y0, 1 - y0];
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
