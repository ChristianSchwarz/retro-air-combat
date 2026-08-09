import { createReadStream } from 'node:fs';
// @ts-expect-error no types for osm-pbf-parser
import osmPbfParser from 'osm-pbf-parser';
import { latLonToFaceUv } from '@retro/shared';
export async function parseOsmPbf(path, bounds) {
    const nodes = new Map();
    const ways = [];
    await new Promise((resolve, reject) => {
        const parser = osmPbfParser();
        createReadStream(path)
            .pipe(parser)
            .on('data', (items) => {
            for (const item of items) {
                if (item.type === 'node' && item.lat != null && item.lon != null) {
                    if (bounds) {
                        if (item.lat < bounds.minLat ||
                            item.lat > bounds.maxLat ||
                            item.lon < bounds.minLon ||
                            item.lon > bounds.maxLon) {
                            continue;
                        }
                    }
                    nodes.set(item.id, { id: item.id, lat: item.lat, lon: item.lon });
                }
                else if (item.type === 'way' && item.refs && item.tags) {
                    ways.push({ id: item.id, tags: item.tags, refs: item.refs });
                }
            }
        })
            .on('end', resolve)
            .on('error', reject);
    });
    const roads = [];
    const waterWays = [];
    const waterPolygons = [];
    for (const way of ways) {
        if (way.tags.highway) {
            roads.push(way);
        }
        else if (way.tags.waterway) {
            waterWays.push(way);
        }
        else if (way.tags.natural === 'water' || way.tags.landuse === 'reservoir') {
            waterPolygons.push(way);
        }
    }
    return { nodes, roads, waterWays, waterPolygons };
}
export function wayToLatLonPoints(way, nodes) {
    const points = [];
    for (const ref of way.refs) {
        const node = nodes.get(ref);
        if (node)
            points.push({ lat: node.lat, lon: node.lon });
    }
    return points;
}
export function pointInTileBounds(lat, lon, face, uMin, uMax, vMin, vMax) {
    const { face: pFace, u, v } = latLonToFaceUv(lat, lon);
    if (pFace !== face)
        return false;
    return u >= uMin && u <= uMax && v >= vMin && v <= vMax;
}
//# sourceMappingURL=osm-parser.js.map