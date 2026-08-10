import { CubeFace, TileKey, tileBounds } from '../constants.js';
import { latLonToFaceUv, faceUvToLatLon } from '../projection/cube-sphere.js';

export interface RegionBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export function normalizeBounds(bbox: RegionBounds): RegionBounds {
  let { minLat, maxLat, minLon, maxLon } = bbox;
  if (minLat > maxLat) [minLat, maxLat] = [maxLat, minLat];
  if (minLon > maxLon) [minLon, maxLon] = [maxLon, minLon];
  return {
    minLat: Math.max(-90, minLat),
    maxLat: Math.min(90, maxLat),
    minLon: Math.max(-180, minLon),
    maxLon: Math.min(180, maxLon),
  };
}

export function regionSpanDegrees(bounds: RegionBounds): number {
  const b = normalizeBounds(bounds);
  return Math.max(b.maxLat - b.minLat, b.maxLon - b.minLon);
}

export function latLonInRegion(lat: number, lon: number, region: RegionBounds): boolean {
  const b = normalizeBounds(region);
  return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
}

export function regionIntersectsLatLonBox(
  a: RegionBounds,
  b: RegionBounds,
): boolean {
  const na = normalizeBounds(a);
  const nb = normalizeBounds(b);
  return !(
    na.maxLat < nb.minLat ||
    na.minLat > nb.maxLat ||
    na.maxLon < nb.minLon ||
    na.minLon > nb.maxLon
  );
}

/** Test overlap bidirectionally: region samples inside tile UV, and tile UV samples inside region. */
export function tileIntersectsRegion(key: TileKey, region: RegionBounds): boolean {
  const b = normalizeBounds(region);
  const tb = tileBounds(key);
  const latSteps = 4;
  const lonSteps = 4;
  for (let latI = 0; latI <= latSteps; latI++) {
    for (let lonI = 0; lonI <= lonSteps; lonI++) {
      const lat = b.minLat + (latI / latSteps) * (b.maxLat - b.minLat);
      const lon = b.minLon + (lonI / lonSteps) * (b.maxLon - b.minLon);
      const { face, u, v } = latLonToFaceUv(lat, lon);
      if (face !== key.face) continue;
      if (u >= tb.uMin && u <= tb.uMax && v >= tb.vMin && v <= tb.vMax) return true;
    }
  }

  const uSamples = [tb.uMin, tb.uMax, (tb.uMin + tb.uMax) * 0.5];
  const vSamples = [tb.vMin, tb.vMax, (tb.vMin + tb.vMax) * 0.5];
  for (const u of uSamples) {
    for (const v of vSamples) {
      const { lat, lon } = faceUvToLatLon(key.face, u, v);
      if (latLonInRegion(lat, lon, b)) return true;
    }
  }
  return false;
}

/** UV AABB of a lat/lon region on one cube face, or null if the region misses the face. */
export function regionUvBoundsOnFace(
  face: CubeFace,
  region: RegionBounds,
): { uMin: number; uMax: number; vMin: number; vMax: number } | null {
  const b = normalizeBounds(region);
  let uMin = 1;
  let uMax = 0;
  let vMin = 1;
  let vMax = 0;
  let any = false;
  const steps = 48;
  for (let latI = 0; latI <= steps; latI++) {
    for (let lonI = 0; lonI <= steps; lonI++) {
      const lat = b.minLat + (latI / steps) * (b.maxLat - b.minLat);
      const lon = b.minLon + (lonI / steps) * (b.maxLon - b.minLon);
      const hit = latLonToFaceUv(lat, lon);
      if (hit.face !== face) continue;
      any = true;
      uMin = Math.min(uMin, hit.u);
      uMax = Math.max(uMax, hit.u);
      vMin = Math.min(vMin, hit.v);
      vMax = Math.max(vMax, hit.v);
    }
  }
  if (!any) return null;
  const pad = 1 / 512;
  return {
    uMin: Math.max(0, uMin - pad),
    uMax: Math.min(1, uMax + pad),
    vMin: Math.max(0, vMin - pad),
    vMax: Math.min(1, vMax + pad),
  };
}

/**
 * Tiles on `face` at `lod` that intersect `region`.
 * Uses a UV AABB so high LODs stay O(region coverage) instead of O(4^lod).
 */
export function tilesIntersectingRegionAtLod(
  face: CubeFace,
  lod: number,
  region: RegionBounds,
): TileKey[] {
  const uv = regionUvBoundsOnFace(face, region);
  if (!uv) return [];
  const n = 1 << lod;
  const x0 = Math.max(0, Math.floor(uv.uMin * n) - 1);
  const x1 = Math.min(n - 1, Math.floor(uv.uMax * n) + 1);
  const y0 = Math.max(0, Math.floor(uv.vMin * n) - 1);
  const y1 = Math.min(n - 1, Math.floor(uv.vMax * n) + 1);
  const keys: TileKey[] = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const key = { face, lod, x, y };
      if (tileIntersectsRegion(key, region)) keys.push(key);
    }
  }
  return keys;
}

export function facesIntersectingRegion(region: RegionBounds): CubeFace[] {
  const b = normalizeBounds(region);
  const faces = new Set<CubeFace>();
  const samples = [
    { lat: b.minLat, lon: b.minLon },
    { lat: b.minLat, lon: b.maxLon },
    { lat: b.maxLat, lon: b.minLon },
    { lat: b.maxLat, lon: b.maxLon },
    { lat: (b.minLat + b.maxLat) / 2, lon: (b.minLon + b.maxLon) / 2 },
  ];
  for (const s of samples) {
    const { face } = latLonToFaceUv(s.lat, s.lon);
    faces.add(face);
  }
  return [...faces];
}

export function estimateMaxLodForRegion(spanDeg: number): number {
  if (spanDeg <= 0.25) return 12;
  if (spanDeg <= 0.5) return 11;
  if (spanDeg <= 1) return 10;
  if (spanDeg <= 2) return 9;
  if (spanDeg <= 4) return 8;
  if (spanDeg <= 8) return 7;
  return 6;
}

export function regionCenter(bounds: RegionBounds): { lat: number; lon: number } {
  const b = normalizeBounds(bounds);
  return {
    lat: (b.minLat + b.maxLat) * 0.5,
    lon: (b.minLon + b.maxLon) * 0.5,
  };
}

export function validateRegionSize(bounds: RegionBounds, maxSpanDeg = 2): void {
  const span = regionSpanDegrees(bounds);
  if (span > maxSpanDeg + 1e-6) {
    throw new Error(
      `Region span ${span.toFixed(2)}° exceeds maximum ${maxSpanDeg}°. Choose a smaller area.`,
    );
  }
}

export function countTilesForRegion(region: RegionBounds, maxLod: number): number {
  const faces = facesIntersectingRegion(region);
  let count = 0;
  for (const face of faces) {
    for (let lod = 0; lod <= maxLod; lod++) {
      count += tilesIntersectingRegionAtLod(face, lod, region).length;
    }
  }
  return count;
}
