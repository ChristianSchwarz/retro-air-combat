export interface DemDataset {
  width: number;
  height: number;
  geoTransform: number[];
  srs: string;
  noDataValue: number | null;
  readPixel: (x: number, y: number) => number;
  bounds: { minLon: number; maxLon: number; minLat: number; maxLat: number };
}

/** Generate procedural heights when GDAL is unavailable (dev fallback). */
export function createProceduralDem(): DemDataset {
  return {
    width: 3600,
    height: 1800,
    geoTransform: [-180, 0.1, 0, 90, 0, -0.1],
    srs: 'WGS84',
    noDataValue: null,
    bounds: { minLon: -180, maxLon: 180, minLat: -90, maxLat: 90 },
    readPixel: (x, y) => {
      const lon = -180 + (x / 3600) * 360;
      const lat = 90 - (y / 1800) * 180;
      return (
        Math.sin(lon * 0.05) * Math.cos(lat * 0.05) * 2000 +
        Math.sin(lat * 0.02) * 500
      );
    },
  };
}

export function sampleDemBilinear(
  dem: DemDataset,
  lon: number,
  lat: number,
): number {
  const [x, y] = geoToPixel(dem.geoTransform, lon, lat);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;

  const h00 = dem.readPixel(x0, y0);
  const h10 = dem.readPixel(x0 + 1, y0);
  const h01 = dem.readPixel(x0, y0 + 1);
  const h11 = dem.readPixel(x0 + 1, y0 + 1);

  const h0 = h00 * (1 - fx) + h10 * fx;
  const h1 = h01 * (1 - fx) + h11 * fx;
  return h0 * (1 - fy) + h1 * fy;
}

function geoToPixel(gt: number[], x: number, y: number): [number, number] {
  const det = gt[1] * gt[5] - gt[2] * gt[4];
  const px = (gt[5] * (x - gt[0]) - gt[2] * (y - gt[3])) / det;
  const py = (-gt[4] * (x - gt[0]) + gt[1] * (y - gt[3])) / det;
  return [px, py];
}

export async function openDem(path: string): Promise<DemDataset> {
  const gdal = await import('gdal-async');
  const proj4 = (await import('proj4')).default;
  proj4.defs('WGS84', '+proj=longlat +datum=WGS84 +no_defs');

  const ds = await gdal.default.openAsync(path);
  const band = ds.bands.get(1);
  const width = ds.rasterSize.x;
  const height = ds.rasterSize.y;
  const geoTransform = ds.geoTransform ?? [-180, 0.1, 0, 90, 0, -0.1];
  const srs = ds.srs?.toWKT() ?? 'WGS84';
  const noDataValue = band.noDataValue ?? null;

  const data = await band.pixels.readAsync(0, 0, width, height);

  const toWgs84 = createTransform(proj4, srs);

  const corners = [
    pixelToGeo(geoTransform, 0, 0),
    pixelToGeo(geoTransform, width, 0),
    pixelToGeo(geoTransform, 0, height),
    pixelToGeo(geoTransform, width, height),
  ].map(([x, y]) => toWgs84(x, y));

  const lons = corners.map((c) => c[0]);
  const lats = corners.map((c) => c[1]);

  return {
    width,
    height,
    geoTransform,
    srs,
    noDataValue,
    bounds: {
      minLon: Math.min(...lons),
      maxLon: Math.max(...lons),
      minLat: Math.min(...lats),
      maxLat: Math.max(...lats),
    },
    readPixel: (px: number, py: number) => {
      const x = Math.max(0, Math.min(width - 1, Math.round(px)));
      const y = Math.max(0, Math.min(height - 1, Math.round(py)));
      const val = data[y * width + x];
      if (noDataValue != null && val === noDataValue) return 0;
      return val;
    },
  };
}

export async function tryOpenDem(path: string): Promise<DemDataset> {
  if (path === 'procedural') return createProceduralDem();
  if (path.toLowerCase().endsWith('.hgt')) {
    try {
      return await openHgt(path);
    } catch (err) {
      console.warn(`HGT reader failed for ${path}: ${err}`);
    }
  }
  try {
    return await openDem(path);
  } catch (err) {
    console.warn(`GDAL failed to open ${path}: ${err}. Using procedural fallback.`);
    return createProceduralDem();
  }
}

/** Parse SRTM HGT filename like N48E011.hgt for geo bounds. */
function parseHgtBounds(filename: string): {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
} {
  const base = filename.replace(/\.hgt$/i, '').slice(-7);
  const ns = base[0] === 'N' ? 1 : -1;
  const ew = base[3] === 'E' ? 1 : -1;
  const lat = parseInt(base.slice(1, 3), 10) * ns;
  const lon = parseInt(base.slice(4, 7), 10) * ew;
  return { minLat: lat, maxLat: lat + 1, minLon: lon, maxLon: lon + 1 };
}

export async function openMergedHgt(paths: string[]): Promise<DemDataset> {
  const tiles = await Promise.all(paths.map((p) => openHgt(p)));
  const b = {
    minLat: Math.min(...tiles.map((t) => t.bounds.minLat)),
    maxLat: Math.max(...tiles.map((t) => t.bounds.maxLat)),
    minLon: Math.min(...tiles.map((t) => t.bounds.minLon)),
    maxLon: Math.max(...tiles.map((t) => t.bounds.maxLon)),
  };
  const width = Math.max(2, Math.ceil((b.maxLon - b.minLon) * 3600));
  const height = Math.max(2, Math.ceil((b.maxLat - b.minLat) * 3600));
  const geoTransform = [
    b.minLon,
    (b.maxLon - b.minLon) / width,
    0,
    b.maxLat,
    0,
    -(b.maxLat - b.minLat) / height,
  ];

  return {
    width,
    height,
    geoTransform,
    srs: 'WGS84',
    noDataValue: -32768,
    bounds: b,
    readPixel: (px: number, py: number) => {
      const lon = geoTransform[0] + px * geoTransform[1];
      const lat = geoTransform[3] + py * geoTransform[5];
      for (const tile of tiles) {
        if (
          lat >= tile.bounds.minLat &&
          lat <= tile.bounds.maxLat &&
          lon >= tile.bounds.minLon &&
          lon <= tile.bounds.maxLon
        ) {
          const [tx, ty] = geoToPixel(tile.geoTransform, lon, lat);
          return tile.readPixel(tx, ty);
        }
      }
      return 0;
    },
  };
}

async function openHgt(path: string): Promise<DemDataset> {
  const { readFile } = await import('node:fs/promises');
  const { basename } = await import('node:path');
  const buf = await readFile(path);
  const side = Math.round(Math.sqrt(buf.length / 2));
  const width = side;
  const height = side;
  const data = readHgtBigEndian(buf);
  const bounds = parseHgtBounds(basename(path));
  const geoTransform = [
    bounds.minLon,
    (bounds.maxLon - bounds.minLon) / width,
    0,
    bounds.maxLat,
    0,
    -(bounds.maxLat - bounds.minLat) / height,
  ];

  return {
    width,
    height,
    geoTransform,
    srs: 'WGS84',
    noDataValue: -32768,
    bounds,
    readPixel: (px: number, py: number) => {
      const x = Math.max(0, Math.min(width - 1, Math.round(px)));
      const y = Math.max(0, Math.min(height - 1, Math.round(py)));
      const val = data[y * width + x];
      return val === -32768 ? 0 : val;
    },
  };
}

/** SRTM `.hgt` stores signed 16-bit big-endian elevations. */
export function readHgtBigEndian(buf: Buffer): Int16Array {
  const count = Math.floor(buf.length / 2);
  const data = new Int16Array(count);
  const view = new DataView(buf.buffer, buf.byteOffset, count * 2);
  for (let i = 0; i < count; i++) {
    data[i] = view.getInt16(i * 2, false);
  }
  return data;
}

function pixelToGeo(gt: number[], px: number, py: number): [number, number] {
  const x = gt[0] + px * gt[1] + py * gt[2];
  const y = gt[3] + px * gt[4] + py * gt[5];
  return [x, y];
}

function createTransform(
  proj4lib: (from: string, to: string) => import('proj4').Converter,
  srs: string,
): (x: number, y: number) => [number, number] {
  try {
    const transform = proj4lib(srs, 'WGS84');
    return (x, y) => transform.forward([x, y]) as [number, number];
  } catch {
    return (x, y) => [x, y];
  }
}
