import {
  CubeFace,
  DEFAULT_FLAT_THRESHOLD_M,
  PATCH_SIZE,
  RegionBounds,
  TileKey,
  computeNormals,
  computeRoughness,
  encodeChunk,
  faceUvToLatLon,
  facesIntersectingRegion,
  isFlatHeights,
  isUnderFlatAncestor,
  regionSpanDegrees,
  sampleGridUv,
  tileBounds,
  tileIntersectsRegion,
  tileKeyString,
  tilePath,
} from '@retro/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DemDataset, sampleDemBilinear } from './gdal-ingest.js';

/**
 * Coarse cube-face tiles mostly sample outside a small regional DEM (ocean fill → 0).
 * Treating those as flat parents skips all island/mountain detail under them.
 * Only allow compression skipping once the tile footprint is comparable to the region.
 */
function allowFlatParentSkip(key: TileKey, region?: RegionBounds): boolean {
  if (!region) return true;
  const regionSpan = regionSpanDegrees(region);
  const tileSpanApproxDeg = 90 / (1 << key.lod);
  return tileSpanApproxDeg <= Math.max(regionSpan * 2, 0.5);
}

export interface PyramidOptions {
  outDir: string;
  maxLod: number;
  faces?: CubeFace[];
  planetRadius: number;
  dem: DemDataset;
  workers?: number;
  regionBounds?: RegionBounds;
  /** Skip finer tiles under flat subtrees (quad-tree compression). */
  flatCompression?: boolean;
  /** Max planar deviation (m) to treat a tile as flat. */
  flatThresholdM?: number;
}

export interface PyramidResult {
  tileCount: number;
  faces: CubeFace[];
  flatTileCount: number;
  skippedTileCount: number;
}

function enumerateTiles(face: CubeFace, maxLod: number, region?: RegionBounds): TileKey[] {
  const tiles: TileKey[] = [];
  for (let lod = 0; lod <= maxLod; lod++) {
    const count = 1 << lod;
    for (let x = 0; x < count; x++) {
      for (let y = 0; y < count; y++) {
        const key = { face, lod, x, y };
        if (region && !tileIntersectsRegion(key, region)) continue;
        tiles.push(key);
      }
    }
  }
  return tiles;
}

export function sampleTileHeights(key: TileKey, dem: DemDataset): Float32Array {
  const bounds = tileBounds(key);
  const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);

  for (let iy = 0; iy < PATCH_SIZE; iy++) {
    for (let ix = 0; ix < PATCH_SIZE; ix++) {
      const { u, v } = sampleGridUv(bounds, ix, iy, PATCH_SIZE);
      const { lat, lon } = faceUvToLatLon(key.face, u, v);
      const h = sampleDemBilinear(dem, lon, lat);
      heights[iy * PATCH_SIZE + ix] = Number.isFinite(h) && h > -500 && h < 9000 ? h : 0;
    }
  }
  return heights;
}

export async function buildTile(
  key: TileKey,
  dem: DemDataset,
  outDir: string,
  flatThresholdM = DEFAULT_FLAT_THRESHOLD_M,
): Promise<boolean> {
  const heights = sampleTileHeights(key, dem);
  const isFlat = isFlatHeights(heights, flatThresholdM);
  const normals = computeNormals(heights, PATCH_SIZE);
  const roughness = computeRoughness(heights, PATCH_SIZE);
  const buffer = encodeChunk({ key, heights, normals, roughness, isFlat });
  const path = tilePath(outDir, key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
  return isFlat;
}

async function buildTilesParallel(
  tiles: TileKey[],
  dem: DemDataset,
  outDir: string,
  workers: number,
  flatThresholdM: number,
  onProgress: (done: number, total: number) => void,
): Promise<{ flatTiles: string[] }> {
  let nextIndex = 0;
  let done = 0;
  const flatTiles: string[] = [];

  const runNext = async (): Promise<void> => {
    while (nextIndex < tiles.length) {
      const key = tiles[nextIndex++];
      const flat = await buildTile(key, dem, outDir, flatThresholdM);
      if (flat) flatTiles.push(tileKeyString(key));
      done++;
      onProgress(done, tiles.length);
    }
  };

  await Promise.all(Array.from({ length: workers }, () => runNext()));
  return { flatTiles };
}

export async function buildPyramid(options: PyramidOptions): Promise<PyramidResult> {
  const faces =
    options.faces ??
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

  const flatCompression = options.flatCompression ?? true;
  const flatThresholdM = options.flatThresholdM ?? DEFAULT_FLAT_THRESHOLD_M;
  const concurrency = options.workers ?? Math.max(1, (await import('node:os')).cpus().length - 1);

  if (!flatCompression) {
    const allTiles: TileKey[] = [];
    for (const face of faces) {
      allTiles.push(...enumerateTiles(face, options.maxLod, options.regionBounds));
    }

    await buildTilesParallel(
      allTiles,
      options.dem,
      options.outDir,
      concurrency,
      flatThresholdM,
      (done, total) => {
        if (done % 50 === 0 || done === total) console.log(`  tiles: ${done}/${total}`);
      },
    );

    return { tileCount: allTiles.length, faces, flatTileCount: 0, skippedTileCount: 0 };
  }

  const flatParents = new Set<string>();
  let tileCount = 0;
  let flatTileCount = 0;
  let skippedTileCount = 0;

  for (let lod = 0; lod <= options.maxLod; lod++) {
    const tilesAtLod: TileKey[] = [];
    for (const face of faces) {
      const count = 1 << lod;
      for (let x = 0; x < count; x++) {
        for (let y = 0; y < count; y++) {
          const key = { face, lod, x, y };
          if (options.regionBounds && !tileIntersectsRegion(key, options.regionBounds)) continue;
          if (isUnderFlatAncestor(key, flatParents)) {
            skippedTileCount++;
            continue;
          }
          tilesAtLod.push(key);
        }
      }
    }

    if (tilesAtLod.length === 0) continue;

    const { flatTiles } = await buildTilesParallel(
      tilesAtLod,
      options.dem,
      options.outDir,
      concurrency,
      flatThresholdM,
      (done, total) => {
        if (done % 50 === 0 || done === total) {
          console.log(`  LOD ${lod}: ${done}/${total}`);
        }
      },
    );

    for (const id of flatTiles) {
      const [face, lod, x, y] = id.split('/').map(Number);
      const key = { face: face as CubeFace, lod, x, y };
      if (allowFlatParentSkip(key, options.regionBounds)) {
        flatParents.add(id);
      }
    }
    tileCount += tilesAtLod.length;
    flatTileCount += flatTiles.length;
  }

  console.log(
    `  compression: ${flatTileCount} flat tiles, ${skippedTileCount} finer tiles skipped`,
  );

  return { tileCount, faces, flatTileCount, skippedTileCount };
}

/** Build flat sea-level LOD-0 baseline for all 6 faces. */
export async function buildBaselineEarth(outDir: string, planetRadius: number): Promise<PyramidResult> {
  const dem: DemDataset = {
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
    flatCompression: false,
  });
}
