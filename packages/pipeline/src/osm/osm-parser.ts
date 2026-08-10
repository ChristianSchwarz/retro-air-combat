import { createReadStream } from 'node:fs';
// @ts-expect-error no types for osm-pbf-parser
import osmPbfParser from 'osm-pbf-parser';
import { latLonToFaceUv } from '@retro/shared';

export interface OsmNode {
  id: number;
  lat: number;
  lon: number;
}

export interface OsmWay {
  id: number;
  tags: Record<string, string>;
  refs: number[];
}

export interface OsmData {
  nodes: Map<number, OsmNode>;
  roads: OsmWay[];
  waterWays: OsmWay[];
  waterPolygons: OsmWay[];
  /** Open ways tagged natural=coastline (water on the right). */
  coastlines: OsmWay[];
}

export async function parseOsmPbf(path: string, bounds?: {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}): Promise<OsmData> {
  const nodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];

  await new Promise<void>((resolve, reject) => {
    const parser = osmPbfParser();
    createReadStream(path)
      .pipe(parser)
      .on('data', (items: Array<{ type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string>; refs?: number[] }>) => {
        for (const item of items) {
          if (item.type === 'node' && item.lat != null && item.lon != null) {
            if (bounds) {
              if (
                item.lat < bounds.minLat ||
                item.lat > bounds.maxLat ||
                item.lon < bounds.minLon ||
                item.lon > bounds.maxLon
              ) {
                continue;
              }
            }
            nodes.set(item.id, { id: item.id, lat: item.lat, lon: item.lon });
          } else if (item.type === 'way' && item.refs && item.tags) {
            ways.push({ id: item.id, tags: item.tags, refs: item.refs });
          }
        }
      })
      .on('end', resolve)
      .on('error', reject);
  });

  const roads: OsmWay[] = [];
  const waterWays: OsmWay[] = [];
  const waterPolygons: OsmWay[] = [];
  const coastlines: OsmWay[] = [];

  for (const way of ways) {
    if (way.tags.highway) {
      roads.push(way);
    } else if (way.tags.natural === 'coastline') {
      coastlines.push(way);
    } else if (way.tags.waterway) {
      waterWays.push(way);
    } else if (way.tags.natural === 'water' || way.tags.landuse === 'reservoir') {
      waterPolygons.push(way);
    }
  }

  return { nodes, roads, waterWays, waterPolygons, coastlines };
}

export function wayToLatLonPoints(way: OsmWay, nodes: Map<number, OsmNode>): Array<{ lat: number; lon: number }> {
  const points: Array<{ lat: number; lon: number }> = [];
  for (const ref of way.refs) {
    const node = nodes.get(ref);
    if (node) points.push({ lat: node.lat, lon: node.lon });
  }
  return points;
}

export function pointInTileBounds(
  lat: number,
  lon: number,
  face: number,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
): boolean {
  const { face: pFace, u, v } = latLonToFaceUv(lat, lon);
  if (pFace !== face) return false;
  return u >= uMin && u <= uMax && v >= vMin && v <= vMax;
}
