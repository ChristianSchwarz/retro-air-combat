import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { RegionBounds, normalizeBounds } from '@retro/shared';

const SRTM_BASE = 'https://elevation-tiles-prod.s3.amazonaws.com/skadi';

function latLonToTileName(lat: number, lon: number): string {
  const latInt = Math.floor(lat);
  const lonInt = Math.floor(lon);
  const ns = latInt >= 0 ? 'N' : 'S';
  const ew = lonInt >= 0 ? 'E' : 'W';
  return `${ns}${String(Math.abs(latInt)).padStart(2, '0')}${ew}${String(Math.abs(lonInt)).padStart(3, '0')}`;
}

function tilesForBounds(bounds: RegionBounds): string[] {
  const b = normalizeBounds(bounds);
  const names = new Set<string>();
  for (let lat = Math.floor(b.minLat); lat <= Math.floor(b.maxLat); lat++) {
    for (let lon = Math.floor(b.minLon); lon <= Math.floor(b.maxLon); lon++) {
      names.add(latLonToTileName(lat + 0.5, lon + 0.5));
    }
  }
  return [...names];
}

async function downloadFile(url: string, dest: string): Promise<boolean> {
  const res = await fetch(url);
  if (!res.ok || !res.body) return false;
  await pipeline(Readable.fromWeb(res.body as import('stream/web').ReadableStream), createWriteStream(dest));
  return true;
}

/** Download SRTM HGT tiles for a region bbox. Returns paths to all tile files. */
export async function fetchRegionDem(bounds: RegionBounds, outDir: string): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const tileNames = tilesForBounds(bounds);
  const downloaded: string[] = [];

  for (const name of tileNames) {
    const latPrefix = name.startsWith('N') ? name.slice(1, 3) : name.slice(1, 3);
    const hem = name.startsWith('N') ? 'N' : 'S';
    const url = `${SRTM_BASE}/${hem}${latPrefix}/${name}.hgt.gz`;
    const gzPath = join(outDir, `${name}.hgt.gz`);
    const hgtPath = join(outDir, `${name}.hgt`);

    console.log(`  Downloading DEM tile: ${name}`);
    if (!(await downloadFile(url, gzPath))) {
      throw new Error(`Failed to download SRTM tile ${name}. Provide --dem override or check network.`);
    }

    const { gunzipSync } = await import('node:zlib');
    const { readFileSync } = await import('node:fs');
    const hgt = gunzipSync(readFileSync(gzPath));
    await writeFile(hgtPath, hgt);
    downloaded.push(hgtPath);
  }

  return downloaded;
}
