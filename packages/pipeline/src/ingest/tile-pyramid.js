import { CubeFace, PATCH_SIZE, computeNormals, computeRoughness, encodeChunk, faceUvToLatLon, facesIntersectingRegion, sampleGridUv, tileBounds, tileIntersectsRegion, tilePath, } from '@retro/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { sampleDemBilinear } from './gdal-ingest.js';
function enumerateTiles(face, maxLod, region) {
    const tiles = [];
    for (let lod = 0; lod <= maxLod; lod++) {
        const count = 1 << lod;
        for (let x = 0; x < count; x++) {
            for (let y = 0; y < count; y++) {
                const key = { face, lod, x, y };
                if (region && !tileIntersectsRegion(key, region))
                    continue;
                tiles.push(key);
            }
        }
    }
    return tiles;
}
export function sampleTileHeights(key, dem) {
    const bounds = tileBounds(key);
    const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);
    for (let iy = 0; iy < PATCH_SIZE; iy++) {
        for (let ix = 0; ix < PATCH_SIZE; ix++) {
            const { u, v } = sampleGridUv(bounds, ix, iy, PATCH_SIZE);
            const { lat, lon } = faceUvToLatLon(key.face, u, v);
            heights[iy * PATCH_SIZE + ix] = sampleDemBilinear(dem, lon, lat);
        }
    }
    return heights;
}
export async function buildTile(key, dem, outDir) {
    const heights = sampleTileHeights(key, dem);
    const normals = computeNormals(heights, PATCH_SIZE);
    const roughness = computeRoughness(heights, PATCH_SIZE);
    const buffer = encodeChunk({ key, heights, normals, roughness });
    const path = tilePath(outDir, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, buffer);
}
export async function buildPyramid(options) {
    const faces = options.faces ??
        (options.regionBounds
            ? facesIntersectingRegion(options.regionBounds)
            : [
                CubeFace.PosX,
                CubeFace.NegX,
                CubeFace.PosY,
                CubeFace.NegY,
                CubeFace.PosZ,
                CubeFace.NegZ,
            ]);
    const allTiles = [];
    for (const face of faces) {
        allTiles.push(...enumerateTiles(face, options.maxLod, options.regionBounds));
    }
    const concurrency = options.workers ?? Math.max(1, (await import('node:os')).cpus().length - 1);
    let nextIndex = 0;
    let done = 0;
    const runNext = async () => {
        while (nextIndex < allTiles.length) {
            const key = allTiles[nextIndex++];
            await buildTile(key, options.dem, options.outDir);
            done++;
            if (done % 50 === 0 || done === allTiles.length) {
                console.log(`  tiles: ${done}/${allTiles.length}`);
            }
        }
    };
    await Promise.all(Array.from({ length: concurrency }, () => runNext()));
    return { tileCount: allTiles.length, faces };
}
/** Build flat sea-level LOD-0 baseline for all 6 faces. */
export async function buildBaselineEarth(outDir, planetRadius) {
    const dem = {
        width: 2,
        height: 2,
        geoTransform: [-180, 360, 0, 90, 0, -180],
        srs: 'WGS84',
        noDataValue: null,
        bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
        readPixel: () => 0,
    };
    return buildPyramid({
        outDir,
        maxLod: 0,
        planetRadius,
        dem,
        workers: 1,
    });
}
//# sourceMappingURL=tile-pyramid.js.map