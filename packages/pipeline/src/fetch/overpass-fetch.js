import { normalizeBounds } from '@retro/shared';
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const OVERPASS_QUERY = (b) => {
    const n = normalizeBounds(b);
    return `
[out:json][timeout:120];
(
  way["highway"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
  way["natural"="water"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
  way["waterway"](${n.minLat},${n.minLon},${n.maxLat},${n.maxLon});
);
out body;
>;
out skel qt;
`;
};
export async function fetchRegionOsm(bounds) {
    const query = OVERPASS_QUERY(bounds);
    console.log('  Querying Overpass API...');
    const res = await fetch(OVERPASS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
    });
    if (!res.ok) {
        throw new Error(`Overpass API error: HTTP ${res.status}. Try a smaller region or provide --osm override.`);
    }
    const data = (await res.json());
    return parseOverpassResponse(data);
}
export function parseOverpassResponse(data) {
    const nodes = new Map();
    const ways = [];
    for (const el of data.elements) {
        if (el.type === 'node' && el.lat != null && el.lon != null) {
            nodes.set(el.id, { id: el.id, lat: el.lat, lon: el.lon });
        }
        else if (el.type === 'way' && el.nodes && el.tags) {
            ways.push({ id: el.id, tags: el.tags, refs: el.nodes });
        }
    }
    const roads = [];
    const waterWays = [];
    const waterPolygons = [];
    for (const way of ways) {
        if (way.tags.highway)
            roads.push(way);
        else if (way.tags.waterway)
            waterWays.push(way);
        else if (way.tags.natural === 'water' || way.tags.landuse === 'reservoir')
            waterPolygons.push(way);
    }
    return { nodes, roads, waterWays, waterPolygons };
}
//# sourceMappingURL=overpass-fetch.js.map