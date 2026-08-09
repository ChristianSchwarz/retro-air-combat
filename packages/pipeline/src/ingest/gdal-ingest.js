/** Generate procedural heights when GDAL is unavailable (dev fallback). */
export function createProceduralDem() {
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
            return (Math.sin(lon * 0.05) * Math.cos(lat * 0.05) * 2000 +
                Math.sin(lat * 0.02) * 500);
        },
    };
}
export function sampleDemBilinear(dem, lon, lat) {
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
function geoToPixel(gt, x, y) {
    const det = gt[1] * gt[5] - gt[2] * gt[4];
    const px = (gt[5] * (x - gt[0]) - gt[2] * (y - gt[3])) / det;
    const py = (-gt[4] * (x - gt[0]) + gt[1] * (y - gt[3])) / det;
    return [px, py];
}
export async function openDem(path) {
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
        readPixel: (px, py) => {
            const x = Math.max(0, Math.min(width - 1, Math.round(px)));
            const y = Math.max(0, Math.min(height - 1, Math.round(py)));
            const val = data[y * width + x];
            if (noDataValue != null && val === noDataValue)
                return 0;
            return val;
        },
    };
}
export async function tryOpenDem(path) {
    if (path === 'procedural')
        return createProceduralDem();
    if (path.toLowerCase().endsWith('.hgt')) {
        try {
            return await openHgt(path);
        }
        catch (err) {
            console.warn(`HGT reader failed for ${path}: ${err}`);
        }
    }
    try {
        return await openDem(path);
    }
    catch (err) {
        console.warn(`GDAL failed to open ${path}: ${err}. Using procedural fallback.`);
        return createProceduralDem();
    }
}
/** Parse SRTM HGT filename like N48E011.hgt for geo bounds. */
function parseHgtBounds(filename) {
    const base = filename.replace(/\.hgt$/i, '').slice(-7);
    const ns = base[0] === 'N' ? 1 : -1;
    const ew = base[3] === 'E' ? 1 : -1;
    const lat = parseInt(base.slice(1, 3), 10) * ns;
    const lon = parseInt(base.slice(4, 7), 10) * ew;
    return { minLat: lat, maxLat: lat + 1, minLon: lon, maxLon: lon + 1 };
}
async function openHgt(path) {
    const { readFile } = await import('node:fs/promises');
    const { basename } = await import('node:path');
    const buf = await readFile(path);
    const side = Math.round(Math.sqrt(buf.length / 2));
    const width = side;
    const height = side;
    const data = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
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
        readPixel: (px, py) => {
            const x = Math.max(0, Math.min(width - 1, Math.round(px)));
            const y = Math.max(0, Math.min(height - 1, Math.round(py)));
            const val = data[y * width + x];
            return val === -32768 ? 0 : val;
        },
    };
}
function pixelToGeo(gt, px, py) {
    const x = gt[0] + px * gt[1] + py * gt[2];
    const y = gt[3] + px * gt[4] + py * gt[5];
    return [x, y];
}
function createTransform(proj4lib, srs) {
    try {
        const transform = proj4lib(srs, 'WGS84');
        return (x, y) => transform.forward([x, y]);
    }
    catch {
        return (x, y) => [x, y];
    }
}
//# sourceMappingURL=gdal-ingest.js.map