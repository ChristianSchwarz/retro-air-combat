import { RegionBounds, normalizeBounds } from '@retro/shared';
import { OsmData, OsmNode, OsmWay } from '../osm/osm-parser.js';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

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

  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(query)}`,
  });

  if (!res.ok) {
    throw new Error(
      `Overpass API error: HTTP ${res.status}. Try a smaller region or provide --osm override.`,
    );
  }

  const data = (await res.json()) as OverpassResponse;
  return parseOverpassResponse(data);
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
