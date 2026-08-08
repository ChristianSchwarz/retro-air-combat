import {
  OSM_MASK_SIZE,
  TileKey,
  latLonToFaceUv,
  tileBounds,
} from '@retro/shared';
import { OsmData, pointInTileBounds, wayToLatLonPoints } from './osm-parser.js';

function latLonToTileUvLocal(
  lat: number,
  lon: number,
  key: TileKey,
): { u: number; v: number } | null {
  const bounds = tileBounds(key);
  const { face, u, v } = latLonToFaceUv(lat, lon);
  if (face !== key.face) return null;
  if (u < bounds.uMin || u > bounds.uMax || v < bounds.vMin || v > bounds.vMax) return null;
  return {
    u: (u - bounds.uMin) / (bounds.uMax - bounds.uMin),
    v: (v - bounds.vMin) / (bounds.vMax - bounds.vMin),
  };
}

function createMask(): Uint8Array {
  return new Uint8Array(OSM_MASK_SIZE * OSM_MASK_SIZE);
}

function setPixel(mask: Uint8Array, x: number, y: number, value: number): void {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || px >= OSM_MASK_SIZE || py < 0 || py >= OSM_MASK_SIZE) return;
  const idx = py * OSM_MASK_SIZE + px;
  mask[idx] = Math.max(mask[idx], value);
}

function drawLine(mask: Uint8Array, x0: number, y0: number, x1: number, y1: number, width: number): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    for (let dx = -width; dx <= width; dx++) {
      for (let dy = -width; dy <= width; dy++) {
        if (dx * dx + dy * dy <= width * width) {
          setPixel(mask, x + dx, y + dy, 255);
        }
      }
    }
  }
}

function drawPolyline(
  mask: Uint8Array,
  points: Array<{ px: number; py: number }>,
  width: number,
  fill: boolean,
): void {
  if (points.length < 2) return;
  for (let i = 1; i < points.length; i++) {
    drawLine(mask, points[i - 1].px, points[i - 1].py, points[i].px, points[i].py, width);
  }
  if (fill && points.length >= 3) {
    const minY = Math.max(0, Math.floor(Math.min(...points.map((p) => p.py))));
    const maxY = Math.min(OSM_MASK_SIZE - 1, Math.ceil(Math.max(...points.map((p) => p.py))));
    for (let y = minY; y <= maxY; y++) {
      const intersections: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        if ((a.py <= y && b.py > y) || (b.py <= y && a.py > y)) {
          const t = (y - a.py) / (b.py - a.py);
          intersections.push(a.px + t * (b.px - a.px));
        }
      }
      intersections.sort((a, b) => a - b);
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        const x0 = Math.max(0, Math.floor(intersections[i]));
        const x1 = Math.min(OSM_MASK_SIZE - 1, Math.ceil(intersections[i + 1]));
        for (let x = x0; x <= x1; x++) {
          setPixel(mask, x, y, 255);
        }
      }
    }
  }
}

function projectWayPoints(
  key: TileKey,
  osm: OsmData,
  way: { refs: number[] },
): Array<{ px: number; py: number }> {
  const bounds = tileBounds(key);
  const geoPoints = wayToLatLonPoints(way as import('./osm-parser.js').OsmWay, osm.nodes);
  const projected: Array<{ px: number; py: number }> = [];

  for (const p of geoPoints) {
    if (
      !pointInTileBounds(p.lat, p.lon, key.face, bounds.uMin, bounds.uMax, bounds.vMin, bounds.vMax)
    ) {
      continue;
    }
    const tu = latLonToTileUvLocal(p.lat, p.lon, key);
    if (!tu) continue;
    projected.push({
      px: tu.u * OSM_MASK_SIZE,
      py: (1 - tu.v) * OSM_MASK_SIZE,
    });
  }
  return projected;
}

export function rasterizeRoadMask(key: TileKey, osm: OsmData): Uint8Array {
  const mask = createMask();
  for (const way of osm.roads) {
    const points = projectWayPoints(key, osm, way);
    drawPolyline(mask, points, 2, false);
  }
  return mask;
}

export function rasterizeWaterMask(key: TileKey, osm: OsmData): Uint8Array {
  const mask = createMask();
  for (const way of osm.waterWays) {
    const points = projectWayPoints(key, osm, way);
    drawPolyline(mask, points, 3, false);
  }
  for (const way of osm.waterPolygons) {
    const points = projectWayPoints(key, osm, way);
    drawPolyline(mask, points, 1, true);
  }
  return mask;
}
