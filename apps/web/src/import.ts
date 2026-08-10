import { RegionBounds, countTilesForRegion, estimateMaxLodForRegion, regionSpanDegrees } from '@retro/shared';
export type ImportStage =
  | 'queued'
  | 'fetching_dem'
  | 'fetching_osm'
  | 'building_tiles'
  | 'rasterizing_osm'
  | 'done'
  | 'error';

export interface ImportProgress {
  stage: ImportStage;
  progress: number;
  message?: string;
  error?: string;
  regionId?: string;
}

export interface RegionSummary {
  id: string;
  name?: string;
  bounds?: RegionBounds;
}

export const REGION_PRESETS: Record<string, { name: string; bounds: RegionBounds; place: string }> = {
  munich: {
    name: 'Munich',
    place: 'Bavaria, Germany',
    bounds: { minLat: 47.5, maxLat: 48.5, minLon: 10.5, maxLon: 12.0 },
  },
  alps: {
    name: 'Alps',
    place: 'Alps, France / Italy / Switzerland',
    bounds: { minLat: 45.8, maxLat: 47.8, minLon: 6.8, maxLon: 8.8 },
  },
  'grand-canyon': {
    name: 'Grand Canyon',
    place: 'Northern Arizona, USA',
    bounds: { minLat: 35.8, maxLat: 36.8, minLon: -112.5, maxLon: -111.5 },
  },
};

export function formatRegionLocation(bounds: RegionBounds): string {
  const lat = (bounds.minLat + bounds.maxLat) * 0.5;
  const lon = (bounds.minLon + bounds.maxLon) * 0.5;
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latHem}, ${Math.abs(lon).toFixed(2)}°${lonHem}`;
}

export function formatRegionHint(name: string, bounds: RegionBounds, place?: string): string {
  const where = place ? `${place} · ` : '';
  return `${name} — ${where}${formatRegionLocation(bounds)} (yellow box on globe)`;
}

export async function listRegions(): Promise<RegionSummary[]> {
  const regions: RegionSummary[] = [];
  const seen = new Set<string>();

  try {
    const res = await fetch('/api/regions');
    if (res.ok) {
      for (const r of (await res.json()) as RegionSummary[]) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          regions.push(r);
        }
      }
    }
  } catch {
    // import server optional
  }

  // Bundled public caches (e.g. demo alps) may exist without the import server.
  for (const id of ['alps', 'grand-canyon']) {
    if (seen.has(id)) continue;
    try {
      const res = await fetch(`/cache/regions/${id}/manifest.json`);
      if (!res.ok) continue;
      const manifest = (await res.json()) as { regionName?: string; bounds?: RegionBounds };
      seen.add(id);
      regions.push({ id, name: manifest.regionName, bounds: manifest.bounds });
    } catch {
      // skip
    }
  }

  return regions;
}

export async function startImport(body: {
  bounds: RegionBounds;
  maxLod?: number;
  name?: string;
  demPath?: string;
  osmPath?: string;
}): Promise<{ regionId: string }> {
  const res = await fetch('/api/regions/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Import failed: HTTP ${res.status}`);
  return res.json() as Promise<{ regionId: string }>;
}

export async function pollImportStatus(regionId: string): Promise<ImportProgress> {
  const res = await fetch(`/api/regions/${regionId}/status`);
  return res.json() as Promise<ImportProgress>;
}

export async function waitForImport(
  regionId: string,
  onProgress?: (p: ImportProgress) => void,
): Promise<void> {
  while (true) {
    const status = await pollImportStatus(regionId);
    onProgress?.(status);
    if (status.stage === 'error') throw new Error(status.error ?? 'Import failed');
    if (status.stage === 'done') {
      // Status can flip to done slightly before the published cache is readable.
      const manifest = await fetch(`/cache/regions/${regionId}/manifest.json`);
      if (manifest.ok) return;
      onProgress?.({
        stage: 'building_tiles',
        progress: 0.99,
        message: 'Waiting for region cache…',
        regionId,
      });
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export async function uploadFile(file: File): Promise<string> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/regions/upload', { method: 'POST', body: form });
  if (!res.ok) throw new Error('Upload failed');
  const data = (await res.json()) as { path: string };
  return data.path;
}

const MIN_IMPORT_LOD = 6;
const MAX_IMPORT_LOD = 14;

export function clampImportLod(maxLod: number): number {
  return Math.max(MIN_IMPORT_LOD, Math.min(MAX_IMPORT_LOD, Math.round(maxLod)));
}

export function estimateImport(
  bounds: RegionBounds,
  maxLodOverride?: number,
): { maxLod: number; recommendedLod: number; tileCount: number; span: number } {
  const span = regionSpanDegrees(bounds);
  const recommendedLod = estimateMaxLodForRegion(span);
  const maxLod = clampImportLod(maxLodOverride ?? recommendedLod);
  const tileCount = countTilesForRegion(bounds, maxLod);
  return { maxLod, recommendedLod, tileCount, span };
}

export { MIN_IMPORT_LOD, MAX_IMPORT_LOD };
