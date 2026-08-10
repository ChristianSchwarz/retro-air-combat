import { describe, expect, it } from 'vitest';
import {
  countTilesForRegion,
  estimateMaxLodForRegion,
  facesIntersectingRegion,
  normalizeBounds,
  tileIntersectsRegion,
  tilesIntersectingRegionAtLod,
  latLonToFaceUv,
} from '../index.js';

describe('region bounds', () => {
  it('normalizes inverted bounds', () => {
    const b = normalizeBounds({ minLat: 48, maxLat: 47, minLon: 12, maxLon: 10 });
    expect(b.minLat).toBe(47);
    expect(b.maxLat).toBe(48);
    expect(b.minLon).toBe(10);
    expect(b.maxLon).toBe(12);
  });

  it('finds faces for Munich region', () => {
    const faces = facesIntersectingRegion({
      minLat: 47.5,
      maxLat: 48.5,
      minLon: 10.5,
      maxLon: 12.0,
    });
    expect(faces.length).toBeGreaterThan(0);
  });

  it('counts tiles for small region', () => {
    const bounds = { minLat: 47.5, maxLat: 48.0, minLon: 11.0, maxLon: 11.5 };
    const lod = estimateMaxLodForRegion(0.5);
    const count = countTilesForRegion(bounds, lod);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(500);
  });

  it('detects tile intersection', () => {
    const region = { minLat: 47, maxLat: 49, minLon: 10, maxLon: 12 };
    const { face } = latLonToFaceUv(48, 11);
    const key = { face, lod: 0, x: 0, y: 0 };
    expect(tileIntersectsRegion(key, region)).toBe(true);
  });

  it('counts more Alps LOD-8 tiles with bidirectional intersection', () => {
    const alps = { minLat: 45.8, maxLat: 47.8, minLon: 6.8, maxLon: 8.8 };
    const { face } = latLonToFaceUv(46.8, 7.8);
    let lod8 = 0;
    for (let x = 0; x < 256; x++) {
      for (let y = 0; y < 256; y++) {
        if (tileIntersectsRegion({ face, lod: 8, x, y }, alps)) lod8++;
      }
    }
    expect(lod8).toBeGreaterThan(40);
  });

  it('enumerates high-LOD regional tiles without scanning the full face', () => {
    const canarias = {
      minLat: 27.73,
      maxLat: 28.18,
      minLon: -15.85,
      maxLon: -15.34,
    };
    const { face } = latLonToFaceUv(27.95, -15.6);
    const started = performance.now();
    const tiles = tilesIntersectingRegionAtLod(face, 12, canarias);
    expect(performance.now() - started).toBeLessThan(500);
    expect(tiles.length).toBeGreaterThan(10);
    expect(tiles.length).toBeLessThan(500);
  });
});
