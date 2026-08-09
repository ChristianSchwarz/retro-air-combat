import { CubeFace, RegionBounds, TileKey } from '@retro/shared';
import { DemDataset } from './gdal-ingest.js';
export interface PyramidOptions {
    outDir: string;
    maxLod: number;
    faces?: CubeFace[];
    planetRadius: number;
    dem: DemDataset;
    workers?: number;
    regionBounds?: RegionBounds;
}
export interface PyramidResult {
    tileCount: number;
    faces: CubeFace[];
}
export declare function sampleTileHeights(key: TileKey, dem: DemDataset): Float32Array;
export declare function buildTile(key: TileKey, dem: DemDataset, outDir: string): Promise<void>;
export declare function buildPyramid(options: PyramidOptions): Promise<PyramidResult>;
/** Build flat sea-level LOD-0 baseline for all 6 faces. */
export declare function buildBaselineEarth(outDir: string, planetRadius: number): Promise<PyramidResult>;
//# sourceMappingURL=tile-pyramid.d.ts.map