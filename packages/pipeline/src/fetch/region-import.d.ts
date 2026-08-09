import { RegionBounds, createManifest } from '@retro/shared';
export type ImportStage = 'queued' | 'fetching_dem' | 'fetching_osm' | 'building_tiles' | 'rasterizing_osm' | 'done' | 'error';
export interface ImportProgress {
    stage: ImportStage;
    progress: number;
    message?: string;
    error?: string;
    regionId?: string;
}
export interface RegionImportOptions {
    bounds: RegionBounds;
    outDir?: string;
    regionId?: string;
    regionName?: string;
    maxLod?: number;
    demPath?: string;
    osmPath?: string;
    workers?: number;
    onProgress?: (p: ImportProgress) => void;
}
export declare function importRegion(options: RegionImportOptions): Promise<{
    regionId: string;
    outDir: string;
    manifest: ReturnType<typeof createManifest>;
}>;
//# sourceMappingURL=region-import.d.ts.map