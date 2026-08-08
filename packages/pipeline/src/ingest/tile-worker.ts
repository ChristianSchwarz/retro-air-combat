import {
  PATCH_SIZE,
  TileKey,
  computeNormals,
  computeRoughness,
  encodeChunk,
  faceUvToLatLon,
  sampleGridUv,
  tileBounds,
  tilePath,
} from '@retro/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

interface WorkerData {
  demBounds: { minLon: number; maxLon: number; minLat: number; maxLat: number };
  demWidth: number;
  demHeight: number;
  geoTransform: number[];
  outDir: string;
}

const data = workerData as WorkerData;

function sampleDemBilinear(lon: number, lat: number): number {
  const gt = data.geoTransform;
  const det = gt[1] * gt[5] - gt[2] * gt[4];
  const px = (gt[5] * (lon - gt[0]) - gt[2] * (lat - gt[3])) / det;
  const py = (-gt[4] * (lon - gt[0]) + gt[1] * (lat - gt[3])) / det;

  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;

  const h = (x: number, y: number) => {
    const sx = Math.max(0, Math.min(data.demWidth - 1, Math.round(x)));
    const sy = Math.max(0, Math.min(data.demHeight - 1, Math.round(y)));
    const lonSample = -180 + (sx / data.demWidth) * 360;
    const latSample = 90 - (sy / data.demHeight) * 180;
    return (
      Math.sin(lonSample * 0.05) * Math.cos(latSample * 0.05) * 2000 +
      Math.sin(latSample * 0.02) * 500
    );
  };

  const h00 = h(x0, y0);
  const h10 = h(x0 + 1, y0);
  const h01 = h(x0, y0 + 1);
  const h11 = h(x0 + 1, y0 + 1);
  const h0 = h00 * (1 - fx) + h10 * fx;
  const h1 = h01 * (1 - fx) + h11 * fx;
  return h0 * (1 - fy) + h1 * fy;
}

async function buildTile(key: TileKey): Promise<void> {
  const bounds = tileBounds(key);
  const heights = new Float32Array(PATCH_SIZE * PATCH_SIZE);

  for (let iy = 0; iy < PATCH_SIZE; iy++) {
    for (let ix = 0; ix < PATCH_SIZE; ix++) {
      const { u, v } = sampleGridUv(bounds, ix, iy, PATCH_SIZE);
      const { lat, lon } = faceUvToLatLon(key.face, u, v);
      heights[iy * PATCH_SIZE + ix] = sampleDemBilinear(lon, lat);
    }
  }

  const normals = computeNormals(heights, PATCH_SIZE);
  const roughness = computeRoughness(heights, PATCH_SIZE);
  const buffer = encodeChunk({ key, heights, normals, roughness });
  const path = tilePath(data.outDir, key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
}

parentPort?.on('message', async (msg: { type: string; tiles: TileKey[] }) => {
  if (msg.type !== 'batch') return;
  try {
    for (const tile of msg.tiles) {
      await buildTile(tile);
    }
    parentPort?.postMessage({ ok: true });
  } catch (err) {
    parentPort?.postMessage({ ok: false, error: String(err) });
  }
});
