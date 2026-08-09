import { DEFAULT_PLANET_RADIUS, PATCH_SIZE, createManifest, decodeChunk, encodeChunk, estimateMaxLodForRegion, MANIFEST_FILENAME, normalizeBounds, regionSpanDegrees, tilePath, validateRegionSize, } from '@retro/shared';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tryOpenDem } from '../ingest/gdal-ingest.js';
import { buildPyramid } from '../ingest/tile-pyramid.js';
import { fetchRegionDem } from './srtm-fetch.js';
import { fetchRegionOsm } from './overpass-fetch.js';
import { parseOsmPbf } from '../osm/osm-parser.js';
import { rasterizeRoadMask, rasterizeWaterMask } from '../osm/osm-rasterizer.js';
function report(onProgress, p) {
    onProgress?.(p);
}
export async function importRegion(options) {
    const bounds = normalizeBounds(options.bounds);
    validateRegionSize(bounds, 2);
    const regionId = options.regionId ?? randomUUID().slice(0, 8);
    const outDir = resolve(options.outDir ?? join('data', 'regions', regionId));
    const tmpDir = join(resolve('data', 'tmp'), regionId);
    const span = regionSpanDegrees(bounds);
    const maxLod = options.maxLod ?? estimateMaxLodForRegion(span);
    await mkdir(outDir, { recursive: true });
    await mkdir(tmpDir, { recursive: true });
    try {
        report(options.onProgress, { stage: 'fetching_dem', progress: 0.1, regionId });
        let demPath = options.demPath;
        if (!demPath) {
            demPath = await fetchRegionDem(bounds, tmpDir);
        }
        const dem = await tryOpenDem(demPath);
        report(options.onProgress, { stage: 'fetching_dem', progress: 0.3, regionId });
        let osm = null;
        if (options.osmPath) {
            report(options.onProgress, { stage: 'fetching_osm', progress: 0.35, regionId });
            osm = await parseOsmPbf(options.osmPath, bounds);
        }
        else {
            report(options.onProgress, { stage: 'fetching_osm', progress: 0.35, regionId });
            try {
                osm = await fetchRegionOsm(bounds);
            }
            catch (err) {
                console.warn('OSM fetch failed, continuing without vector layers:', err);
            }
        }
        report(options.onProgress, { stage: 'building_tiles', progress: 0.5, regionId });
        const result = await buildPyramid({
            outDir,
            maxLod,
            planetRadius: DEFAULT_PLANET_RADIUS,
            dem,
            workers: options.workers,
            regionBounds: bounds,
        });
        if (osm) {
            report(options.onProgress, { stage: 'rasterizing_osm', progress: 0.75, regionId });
            let updated = 0;
            const total = result.tileCount;
            for (const face of result.faces) {
                for (let lod = 0; lod <= maxLod; lod++) {
                    const count = 1 << lod;
                    for (let x = 0; x < count; x++) {
                        for (let y = 0; y < count; y++) {
                            const key = { face, lod, x, y };
                            const path = tilePath(outDir, key);
                            try {
                                const buf = await readFile(path);
                                const chunk = decodeChunk(buf);
                                const roadMask = rasterizeRoadMask(key, osm);
                                const waterMask = rasterizeWaterMask(key, osm);
                                await writeFile(path, encodeChunk({
                                    key,
                                    heights: chunk.heights,
                                    normals: chunk.normals,
                                    roughness: chunk.roughness,
                                    osmRoadMask: roadMask,
                                    osmWaterMask: waterMask,
                                }));
                                updated++;
                                if (updated % 20 === 0) {
                                    report(options.onProgress, {
                                        stage: 'rasterizing_osm',
                                        progress: 0.75 + (updated / total) * 0.2,
                                        regionId,
                                    });
                                }
                            }
                            catch {
                                // tile not written (outside region)
                            }
                        }
                    }
                }
            }
        }
        const manifest = createManifest({
            planetRadius: DEFAULT_PLANET_RADIUS,
            maxLod,
            patchSize: PATCH_SIZE,
            coverage: 'regional',
            regionId,
            regionName: options.regionName,
            sourceDem: demPath,
            sourceOsm: options.osmPath,
            sourceCrs: dem.srs,
            bounds,
            faces: result.faces,
            tileCount: result.tileCount,
        });
        await writeFile(join(outDir, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2));
        report(options.onProgress, { stage: 'done', progress: 1, regionId });
        return { regionId, outDir, manifest };
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        report(options.onProgress, { stage: 'error', progress: 0, error: message, regionId });
        throw err;
    }
    finally {
        await rm(tmpDir, { recursive: true, force: true });
    }
}
//# sourceMappingURL=region-import.js.map