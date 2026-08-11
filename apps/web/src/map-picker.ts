import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { RegionBounds, regionCenter } from '@retro/shared';
import {
  MAX_IMPORT_LOD,
  MIN_IMPORT_LOD,
  clampImportLod,
  estimateImport,
  formatRegionLocation,
} from './import.js';

const DEFAULT_REGION_SIZE_KM = 50;
const MIN_REGION_SIZE_KM = 10;
const MAX_REGION_SIZE_KM = 200;
const METERS_PER_DEG_LAT = 111_320;

export { DEFAULT_REGION_SIZE_KM, MIN_REGION_SIZE_KM, MAX_REGION_SIZE_KM };

export function clampRegionSizeKm(sizeKm: number): number {
  return Math.max(MIN_REGION_SIZE_KM, Math.min(MAX_REGION_SIZE_KM, Math.round(sizeKm)));
}

/** Approximate square side length (km) from an existing bbox. */
export function estimateSizeKmFromBounds(bounds: RegionBounds): number {
  const center = regionCenter(bounds);
  const latKm = ((bounds.maxLat - bounds.minLat) * METERS_PER_DEG_LAT) / 1000;
  const cosLat = Math.cos((center.lat * Math.PI) / 180);
  const lonKm = ((bounds.maxLon - bounds.minLon) * METERS_PER_DEG_LAT * Math.max(0.01, Math.abs(cosLat))) / 1000;
  return clampRegionSizeKm((latKm + lonKm) / 2);
}

export function boundsFromCenterKm(
  lat: number,
  lon: number,
  sizeKm = DEFAULT_REGION_SIZE_KM,
): RegionBounds {
  const halfLat = (sizeKm * 500) / METERS_PER_DEG_LAT;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const metersPerDegLon = METERS_PER_DEG_LAT * Math.max(0.01, Math.abs(cosLat));
  const halfLon = (sizeKm * 500) / metersPerDegLon;
  return {
    minLat: Math.max(-90, lat - halfLat),
    maxLat: Math.min(90, lat + halfLat),
    minLon: Math.max(-180, lon - halfLon),
    maxLon: Math.min(180, lon + halfLon),
  };
}

export interface MapPickerResult {
  bounds: RegionBounds;
  name: string;
  maxLod: number;
  importNow: boolean;
}

export interface MapPickerOptions {
  initialBounds?: RegionBounds;
  initialName?: string;
  initialMaxLod?: number;
  initialSizeKm?: number;
}

/**
 * Modal OSM map picker for a square import region.
 * Pan/zoom to place the yellow selection square; confirm to apply.
 */
export function openMapPicker(options: MapPickerOptions = {}): Promise<MapPickerResult | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'map-picker-overlay';
    overlay.innerHTML = `
      <div class="map-picker-dialog" role="dialog" aria-modal="true" aria-labelledby="map-picker-title">
        <header class="map-picker-header">
          <div>
            <h2 id="map-picker-title">Choose import area</h2>
            <p class="map-picker-subtitle map-picker-subtitle-size">Pan the map to place the import region</p>
          </div>
          <button type="button" class="map-picker-close" aria-label="Close">&times;</button>
        </header>
        <div class="map-picker-toolbar">
          <label class="map-picker-field">
            <span>Name</span>
            <input type="text" class="map-picker-name" maxlength="80" />
          </label>
          <label class="map-picker-field">
            <span>Size (km)</span>
            <input type="number" class="map-picker-size" min="${MIN_REGION_SIZE_KM}" max="${MAX_REGION_SIZE_KM}" step="5" list="map-picker-size-presets" />
            <datalist id="map-picker-size-presets">
              <option value="25"></option>
              <option value="50"></option>
              <option value="75"></option>
              <option value="100"></option>
              <option value="150"></option>
            </datalist>
          </label>
          <label class="map-picker-field">
            <span>Max LOD</span>
            <input type="number" class="map-picker-lod" min="${MIN_IMPORT_LOD}" max="${MAX_IMPORT_LOD}" step="1" />
          </label>
          <label class="map-picker-field map-picker-search-field">
            <span>Go to</span>
            <input type="text" class="map-picker-search" placeholder="lat, lon or place search…" />
          </label>
          <button type="button" class="map-picker-search-btn">Go</button>
        </div>
        <div class="map-picker-map"></div>
        <div class="map-picker-meta">
          <span class="map-picker-info"></span>
          <span class="map-picker-hint map-picker-hint-size">Yellow box = import area</span>
        </div>
        <footer class="map-picker-footer">
          <button type="button" class="map-picker-cancel">Cancel</button>
          <button type="button" class="map-picker-apply">Use area</button>
          <button type="button" class="map-picker-import">Import area</button>
        </footer>
      </div>
    `;

    document.body.appendChild(overlay);

    const mapEl = overlay.querySelector('.map-picker-map') as HTMLElement;
    const nameInput = overlay.querySelector('.map-picker-name') as HTMLInputElement;
    const sizeInput = overlay.querySelector('.map-picker-size') as HTMLInputElement;
    const lodInput = overlay.querySelector('.map-picker-lod') as HTMLInputElement;
    const searchInput = overlay.querySelector('.map-picker-search') as HTMLInputElement;
    const infoEl = overlay.querySelector('.map-picker-info') as HTMLElement;
    const subtitleEl = overlay.querySelector('.map-picker-subtitle-size') as HTMLElement;
    const hintEl = overlay.querySelector('.map-picker-hint-size') as HTMLElement;
    const closeBtn = overlay.querySelector('.map-picker-close') as HTMLButtonElement;
    const cancelBtn = overlay.querySelector('.map-picker-cancel') as HTMLButtonElement;
    const applyBtn = overlay.querySelector('.map-picker-apply') as HTMLButtonElement;
    const importBtn = overlay.querySelector('.map-picker-import') as HTMLButtonElement;
    const searchBtn = overlay.querySelector('.map-picker-search-btn') as HTMLButtonElement;

    const seed = options.initialBounds ?? boundsFromCenterKm(36.3, -112.0);
    const center = regionCenter(seed);
    nameInput.value = options.initialName?.trim() || 'Custom Region';
    sizeInput.value = String(
      options.initialSizeKm ?? (options.initialBounds ? estimateSizeKmFromBounds(seed) : DEFAULT_REGION_SIZE_KM),
    );
    const seedEst = estimateImport(seed, options.initialMaxLod);
    lodInput.value = String(options.initialMaxLod ?? seedEst.recommendedLod);

    function selectedMaxLod(): number {
      return clampImportLod(Number(lodInput.value) || seedEst.recommendedLod);
    }

    function selectedSizeKm(): number {
      return clampRegionSizeKm(Number(sizeInput.value) || DEFAULT_REGION_SIZE_KM);
    }

    function updateSizeLabels(sizeKm: number): void {
      subtitleEl.textContent = `Pan the map to place a ${sizeKm}×${sizeKm} km region (max ${MAX_REGION_SIZE_KM} km)`;
      hintEl.textContent = `Yellow box = ${sizeKm}×${sizeKm} km import area`;
    }

    const map = L.map(mapEl, {
      zoomControl: true,
      attributionControl: true,
    }).setView([center.lat, center.lon], 9);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);

    const rect = L.rectangle(boundsToLatLngs(seed), {
      color: '#ffcc22',
      weight: 2,
      fillColor: '#ffcc22',
      fillOpacity: 0.15,
      interactive: false,
    }).addTo(map);

    let currentBounds = seed;

    function syncFromMapCenter(): void {
      const c = map.getCenter();
      const sizeKm = selectedSizeKm();
      sizeInput.value = String(sizeKm);
      currentBounds = boundsFromCenterKm(c.lat, c.lng, sizeKm);
      rect.setBounds(boundsToLatLngs(currentBounds));
      updateSizeLabels(sizeKm);
      const est = estimateImport(currentBounds, selectedMaxLod());
      const rec =
        est.maxLod === est.recommendedLod ? '' : ` · recommended ${est.recommendedLod}`;
      const spanWarn = est.span > 2 ? ' · region > 2° — shrink size' : '';
      infoEl.textContent = `${formatRegionLocation(currentBounds)} · ${sizeKm}×${sizeKm} km · ~${est.tileCount} tiles (LOD ${est.maxLod}${rec})${spanWarn}`;
    }

    map.on('move', syncFromMapCenter);
    lodInput.addEventListener('input', syncFromMapCenter);
    sizeInput.addEventListener('input', syncFromMapCenter);
    sizeInput.addEventListener('change', syncFromMapCenter);
    // Leaflet needs a layout pass after the dialog is in the DOM.
    requestAnimationFrame(() => {
      map.invalidateSize();
      syncFromMapCenter();
    });

    function finish(result: MapPickerResult | null): void {
      map.remove();
      overlay.remove();
      window.removeEventListener('keydown', onKeyDown);
      resolve(result);
    }

    function confirm(importNow: boolean): void {
      const name = nameInput.value.trim() || 'Custom Region';
      finish({ bounds: currentBounds, name, maxLod: selectedMaxLod(), importNow });
    }

    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape') finish(null);
    }

    async function goToSearch(): Promise<void> {
      const q = searchInput.value.trim();
      if (!q) return;

      const coords = parseLatLon(q);
      if (coords) {
        map.setView([coords.lat, coords.lon], Math.max(map.getZoom(), 9));
        return;
      }

      searchBtn.disabled = true;
      searchBtn.textContent = '…';
      try {
        const url = new URL('https://nominatim.openstreetmap.org/search');
        url.searchParams.set('q', q);
        url.searchParams.set('format', 'json');
        url.searchParams.set('limit', '1');
        const res = await fetch(url.toString(), {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`Search failed (${res.status})`);
        const results = (await res.json()) as Array<{ lat: string; lon: string; display_name?: string }>;
        const hit = results[0];
        if (!hit) {
          infoEl.textContent = `No results for “${q}”`;
          return;
        }
        map.setView([Number(hit.lat), Number(hit.lon)], 10);
        if (!nameInput.value.trim() || nameInput.value === 'Custom Region') {
          const short = hit.display_name?.split(',')[0]?.trim();
          if (short) nameInput.value = short;
        }
      } catch (err) {
        infoEl.textContent = `Search error: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        searchBtn.disabled = false;
        searchBtn.textContent = 'Go';
      }
    }

    closeBtn.addEventListener('click', () => finish(null));
    cancelBtn.addEventListener('click', () => finish(null));
    applyBtn.addEventListener('click', () => confirm(false));
    importBtn.addEventListener('click', () => confirm(true));
    searchBtn.addEventListener('click', () => void goToSearch());
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void goToSearch();
      }
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(null);
    });
    window.addEventListener('keydown', onKeyDown);
  });
}

function boundsToLatLngs(bounds: RegionBounds): L.LatLngBoundsExpression {
  return [
    [bounds.minLat, bounds.minLon],
    [bounds.maxLat, bounds.maxLon],
  ];
}

function parseLatLon(text: string): { lat: number; lon: number } | null {
  const m = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}
