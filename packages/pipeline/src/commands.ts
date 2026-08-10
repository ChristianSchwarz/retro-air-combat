import {
  DEFAULT_PLANET_RADIUS,
  PATCH_SIZE,
  createManifest,
  decodeChunk,
  encodeChunk,
  MANIFEST_FILENAME,
  tileKeyString,
  tilePath,
} from '@retro/shared';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tryOpenDem, createProceduralDem } from './ingest/gdal-ingest.js';
import { buildPyramid, buildBaselineEarth } from './ingest/tile-pyramid.js';
import { parseOsmPbf } from './osm/osm-parser.js';
import { extractCoastPolylines } from './osm/coast-vectors.js';
import { rasterizeRoadMask, rasterizeWaterMask } from './osm/osm-rasterizer.js';
import { importRegion, RegionImportOptions } from './fetch/region-import.js';

export interface IngestOptions {
  demPath: string;
  osmPath?: string;
  outDir: string;
  maxLod: number;
  planetRadius?: number;
  workers?: number;
}

export async function runDemOnly(options: IngestOptions): Promise<void> {
  const outDir = resolve(options.outDir);
  console.log('Opening DEM:', options.demPath);
  const dem = await tryOpenDem(options.demPath);
  console.log('Building tile pyramid...');
  const result = await buildPyramid({
    outDir,
    maxLod: options.maxLod,
    planetRadius: options.planetRadius ?? DEFAULT_PLANET_RADIUS,
    dem,
    workers: options.workers,
  });

  const manifest = createManifest({
    planetRadius: options.planetRadius ?? DEFAULT_PLANET_RADIUS,
    maxLod: options.maxLod,
    patchSize: PATCH_SIZE,
    sourceDem: options.demPath,
    sourceCrs: dem.srs,
    bounds: dem.bounds,
    faces: result.faces,
    tileCount: result.tileCount,
  });

  await writeFile(join(outDir, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2));
  console.log(`Done. ${result.tileCount} tiles written to ${outDir}`);
}

export async function runIngest(options: IngestOptions): Promise<void> {
  const outDir = resolve(options.outDir);
  await runDemOnly(options);

  if (!options.osmPath) {
    console.log('No OSM file provided, skipping vector layers.');
    return;
  }

  console.log('Parsing OSM:', options.osmPath);
  const dem = await tryOpenDem(options.demPath);
  const osm = await parseOsmPbf(options.osmPath, dem.bounds);
  console.log(
    `OSM: ${osm.roads.length} roads, ${osm.waterWays.length} waterways, ${osm.waterPolygons.length} water polygons, ${osm.coastlines.length} coastlines`,
  );

  const manifestPath = join(outDir, MANIFEST_FILENAME);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'));
  manifest.sourceOsm = options.osmPath;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  let updated = 0;
  for (const face of manifest.faces) {
    for (let lod = 0; lod <= options.maxLod; lod++) {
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
            const coastPolylines = extractCoastPolylines(key, osm);
            const encoded = encodeChunk({
              key,
              heights: chunk.heights,
              normals: chunk.normals,
              roughness: chunk.roughness,
              osmRoadMask: roadMask,
              osmWaterMask: waterMask,
              coastPolylines,
            });
            await writeFile(path, encoded);
            updated++;
          } catch {
            // tile may not exist
          }
        }
      }
    }
  }
  console.log(`Updated ${updated} tiles with OSM masks.`);
}

export async function runValidate(cacheDir: string): Promise<void> {
  const resolved = resolve(cacheDir);
  const manifestPath = join(resolved, MANIFEST_FILENAME);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'));
  let valid = 0;
  let invalid = 0;

  for (const face of manifest.faces) {
    for (let lod = 0; lod <= manifest.maxLod; lod++) {
      const count = 1 << lod;
      for (let x = 0; x < count; x++) {
        for (let y = 0; y < count; y++) {
          const path = tilePath(resolved, { face, lod, x, y });
          try {
            const buf = await readFile(path);
            decodeChunk(buf);
            valid++;
          } catch {
            console.error('Invalid:', tileKeyString({ face, lod, x, y }));
            invalid++;
          }
        }
      }
    }
  }

  console.log(`Validation: ${valid} valid, ${invalid} invalid`);
  if (invalid > 0) process.exitCode = 1;
}

export async function generateDemoCache(outDir: string, maxLod = 4): Promise<void> {
  const resolved = resolve(outDir);
  const dem = createProceduralDem();
  const result = await buildPyramid({
    outDir: resolved,
    maxLod,
    planetRadius: DEFAULT_PLANET_RADIUS,
    dem,
    workers: 1,
  });
  const manifest = createManifest({
    planetRadius: DEFAULT_PLANET_RADIUS,
    maxLod,
    patchSize: PATCH_SIZE,
    sourceDem: 'procedural',
    bounds: dem.bounds,
    faces: result.faces,
    tileCount: result.tileCount,
  });
  await writeFile(join(resolved, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2));
  console.log(`Demo cache: ${result.tileCount} tiles at ${resolved}`);
}

export async function runImportRegion(options: RegionImportOptions): Promise<void> {
  const result = await importRegion({
    ...options,
    onProgress: (p) => {
      console.log(`  [${p.stage}] ${Math.round(p.progress * 100)}%`);
      options.onProgress?.(p);
    },
  });
  console.log(`Region imported: ${result.regionId} → ${result.outDir} (${result.manifest.tileCount} tiles)`);
}

export async function runBaselineEarth(outDir: string): Promise<void> {
  const resolved = resolve(outDir);
  const result = await buildBaselineEarth(resolved, DEFAULT_PLANET_RADIUS);
  const manifest = createManifest({
    planetRadius: DEFAULT_PLANET_RADIUS,
    maxLod: 0,
    patchSize: PATCH_SIZE,
    coverage: 'global',
    sourceDem: 'baseline-sea-level',
    bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
    faces: result.faces,
    tileCount: result.tileCount,
  });
  await writeFile(join(resolved, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2));
  console.log(`Earth baseline: ${result.tileCount} tiles at ${resolved}`);
}

export { importRegion };
export type { RegionImportOptions, ImportProgress } from './fetch/region-import.js';
