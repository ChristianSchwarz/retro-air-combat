import { RegionBounds, normalizeBounds } from '@retro/shared';
import { OsmData, OsmNode, OsmWay } from '../osm/osm-parser.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const OVERPASS_QUERY = (b: RegionBounds) => {
  const n = normalizeBounds(b);
  return `
[out:json][timeout:120];
(
  way["highway"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
  way["natural"="water"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
  way["natural"="coastline"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
  way["waterway"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
);
out body;
>;
out skel qt;
`;
};

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  nodes?: number[];
}

interface OverpassResponse {
  elements: OverpassElement[];
}

export async function fetchRegionOsm(bounds: RegionBounds): Promise<OsmData> {
  const query = OVERPASS_QUERY(bounds);
  console.log('  Querying Overpass API...');

  let lastError: Error | null = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          // Overpass prefers the raw QL body; form encoding often gets 406 from some mirrors.
          'Content-Type': 'text/plain;charset=UTF-8',
          'User-Agent': 'retro-air-combat/0.1 (regional terrain import)',
        },
        body: query,
      });

      if (!res.ok) {
        lastError = new Error(
          `Overpass API error: HTTP ${res.status} (${endpoint}). Try a smaller region or provide --osm override.`,
        );
        console.warn(`  ${lastError.message}`);
        continue;
      }

      const data = (await res.json()) as OverpassResponse;
      return parseOverpassResponse(data);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      console.warn(`  Overpass request failed (${endpoint}):`, lastError.message);
    }
  }

  throw lastError ?? new Error('Overpass API request failed');
}

export function parseOverpassResponse(data: OverpassResponse): OsmData {
  const nodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];

  for (const el of data.elements) {
    if (el.type === 'node' && el.lat != null && el.lon != null) {
      nodes.set(el.id, { id: el.id, lat: el.lat, lon: el.lon });
    } else if (el.type === 'way' && el.nodes && el.tags) {
      ways.push({ id: el.id, tags: el.tags, refs: el.nodes });
    }
  }

  const roads: OsmWay[] = [];
  const waterWays: OsmWay[] = [];
  const waterPolygons: OsmWay[] = [];
  const coastlines: OsmWay[] = [];

  for (const way of ways) {
    if (way.tags.highway) roads.push(way);
    else if (way.tags.natural === 'coastline') coastlines.push(way);
    else if (way.tags.waterway) waterWays.push(way);
    else if (way.tags.natural === 'water' || way.tags.landuse === 'reservoir') waterPolygons.push(way);
  }

  return { nodes, roads, waterWays, waterPolygons, coastlines };
}
