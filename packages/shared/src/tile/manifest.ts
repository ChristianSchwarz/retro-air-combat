import { CubeFace } from '../constants.js';
import { RegionBounds } from '../region/bounds.js';

export type CoverageType = 'global' | 'regional';

export interface CacheManifest {
  version: number;
  planetRadius: number;
  maxLod: number;
  patchSize: number;
  coverage?: CoverageType;
  regionId?: string;
  regionName?: string;
  sourceDem?: string;
  sourceOsm?: string;
  sourceCrs?: string;
  bounds?: RegionBounds;
  faces: CubeFace[];
  generatedAt: string;
  tileCount: number;
}

export const MANIFEST_FILENAME = 'manifest.json';

export function createManifest(partial: Omit<CacheManifest, 'version' | 'generatedAt'>): CacheManifest {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    coverage: partial.coverage ?? (partial.bounds ? 'regional' : 'global'),
    ...partial,
  };
}
