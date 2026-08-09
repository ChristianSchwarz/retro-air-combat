import { RegionBounds } from '@retro/shared';
import { OsmData } from '../osm/osm-parser.js';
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
export declare function fetchRegionOsm(bounds: RegionBounds): Promise<OsmData>;
export declare function parseOverpassResponse(data: OverpassResponse): OsmData;
export {};
//# sourceMappingURL=overpass-fetch.d.ts.map