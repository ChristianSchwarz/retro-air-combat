export interface DemDataset {
    width: number;
    height: number;
    geoTransform: number[];
    srs: string;
    noDataValue: number | null;
    readPixel: (x: number, y: number) => number;
    bounds: {
        minLon: number;
        maxLon: number;
        minLat: number;
        maxLat: number;
    };
}
/** Generate procedural heights when GDAL is unavailable (dev fallback). */
export declare function createProceduralDem(): DemDataset;
export declare function sampleDemBilinear(dem: DemDataset, lon: number, lat: number): number;
export declare function openDem(path: string): Promise<DemDataset>;
export declare function tryOpenDem(path: string): Promise<DemDataset>;
//# sourceMappingURL=gdal-ingest.d.ts.map