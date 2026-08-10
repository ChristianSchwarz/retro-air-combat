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
    coastlines: OsmWay[];
}
export declare function parseOsmPbf(path: string, bounds?: {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
}): Promise<OsmData>;
export declare function wayToLatLonPoints(way: OsmWay, nodes: Map<number, OsmNode>): Array<{
    lat: number;
    lon: number;
}>;
export declare function pointInTileBounds(lat: number, lon: number, face: number, uMin: number, uMax: number, vMin: number, vMax: number): boolean;
//# sourceMappingURL=osm-parser.d.ts.map