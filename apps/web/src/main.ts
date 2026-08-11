import GUI from 'lil-gui';
import { PlanetViewer } from '@retro/engine';
import { RegionBounds } from '@retro/shared';
import {
  MAX_IMPORT_LOD,
  MIN_IMPORT_LOD,
  REGION_PRESETS,
  RegionSummary,
  estimateImport,
  formatRegionHint,
  listRegions,
  startImport,
  uploadFile,
  waitForImport,
} from './import.js';
import { openMapPicker, estimateSizeKmFromBounds } from './map-picker.js';
import { openImportFeedback } from './import-feedback.js';

const DEFAULT_PRESET = 'grand-canyon';
const defaultPreset = REGION_PRESETS[DEFAULT_PRESET]!;
const defaultEstimate = estimateImport(defaultPreset.bounds);

const viewport = document.getElementById('viewport')!;
const sidebar = document.getElementById('sidebar')!;
const statusMessage = document.getElementById('status-message')!;
const statusStats = document.getElementById('status-stats')!;
const regionHint = document.getElementById('region-hint')!;
const loadBtn = document.getElementById('load-cache') as HTMLButtonElement;
const pickMapBtn = document.getElementById('pick-map-region') as HTMLButtonElement;

const viewer = new PlanetViewer({ container: viewport });

const regionState = {
  selectedRegion: '',
  preset: DEFAULT_PRESET,
  name: defaultPreset.name,
  minLat: defaultPreset.bounds.minLat,
  maxLat: defaultPreset.bounds.maxLat,
  minLon: defaultPreset.bounds.minLon,
  maxLon: defaultPreset.bounds.maxLon,
  maxLod: defaultEstimate.recommendedLod,
  demPath: '',
  osmPath: '',
};

let savedRegions: RegionSummary[] = [];
let bboxPickCorner: { lat: number; lon: number } | null = null;
let isImporting = false;

function formatTriangles(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}K`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(2)}K`;
  return String(count);
}

function setStatus(message: string): void {
  statusMessage.textContent = message;
}

viewer.onStatusUpdate = (lat, lon, alt, lod, render) => {
  if (!isImporting) {
    const lodText =
      lod && lod.count > 0
        ? `  LOD ${lod.minLod === lod.maxLod ? lod.minLod : `${lod.minLod}–${lod.maxLod}`} (${lod.count} tiles${lod.flatMerged ? `, ${lod.flatMerged} flat` : ''})`
        : '';
    setStatus(`Lat ${lat.toFixed(4)}°  Lon ${lon.toFixed(4)}°  Alt ${(alt / 1000).toFixed(1)} km${lodText}  (Shift+click bbox)`);
  }
  if (render) {
    statusStats.textContent = `${Math.round(render.fps)} FPS  ·  ${formatTriangles(render.renderedTriangles)} rendered tris`;
  }
};

const gui = new GUI({ container: sidebar, title: 'Editor' });
const regionFolder = gui.addFolder('Region');
regionFolder.open();

let regionListCtrl = regionFolder.add(regionState, 'selectedRegion', { '(none)': '' }).name('Saved');
regionListCtrl.onChange(() => void onSavedRegionChanged());

regionFolder
  .add(regionState, 'preset', Object.keys(REGION_PRESETS))
  .name('Preset')
  .onChange((key: string) => {
    const saved = savedRegions.find((r) => r.id === key);
    applyPreset(key, { loadSaved: !!saved });
  });

regionFolder.add(regionState, 'name').name('Name');
regionFolder.add(regionState, 'minLat', -90, 90, 0.01).name('Min Lat').onChange(onBoundsChanged);
regionFolder.add(regionState, 'maxLat', -90, 90, 0.01).name('Max Lat').onChange(onBoundsChanged);
regionFolder.add(regionState, 'minLon', -180, 180, 0.01).name('Min Lon').onChange(onBoundsChanged);
regionFolder.add(regionState, 'maxLon', -180, 180, 0.01).name('Max Lon').onChange(onBoundsChanged);
regionFolder
  .add(regionState, 'maxLod', MIN_IMPORT_LOD, MAX_IMPORT_LOD, 1)
  .name('Max LOD')
  .onChange(() => updatePreview());

const regionActions = {
  load: () => void loadSelectedRegion(),
  import: () => void runImport(),
  pickOnMap: () => void openRegionMapPicker(),
  flyTo: () => viewer.flyToPreview(currentBounds()),
};
regionFolder.add(regionActions, 'load').name('Load');
regionFolder.add(regionActions, 'import').name('Import');
regionFolder.add(regionActions, 'pickOnMap').name('Pick on Map');
regionFolder.add(regionActions, 'flyTo').name('Fly to');

const fileState = { demFile: '', osmFile: '' };
const fileActions = {
  async pickDem() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.tif,.tiff,.hgt,.bil';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      fileState.demFile = f.name;
      regionState.demPath = await uploadFile(f);
      demCtrl.updateDisplay();
    };
    input.click();
  },
  async pickOsm() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pbf,.osm';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      fileState.osmFile = f.name;
      regionState.osmPath = await uploadFile(f);
      osmCtrl.updateDisplay();
    };
    input.click();
  },
};
const demCtrl = regionFolder.add(fileActions, 'pickDem').name('Override DEM');
const osmCtrl = regionFolder.add(fileActions, 'pickOsm').name('Override OSM');

const layers = gui.addFolder('Layers');
layers.add(viewer.editorState, 'showDem').name('DEM').onChange(() => viewer.applyEditorState());
layers.add(viewer.editorState, 'showRoads').name('Roads').onChange(() => viewer.applyEditorState());
layers.add(viewer.editorState, 'showWater').name('Water').onChange(() => viewer.applyEditorState());

const lod = gui.addFolder('LOD Debug');
lod
  .add(viewer.editorState, 'sseThreshold', 0.5, 16, 0.5)
  .name('LOD Detail')
  .onChange(() => viewer.applyEditorState());
lod.add(viewer.editorState, 'flatCompression').name('Merge Flat Areas').onChange(() => viewer.applyEditorState());
lod
  .add(viewer.editorState, 'flatThresholdM', 0, 5000, 25)
  .name('Planar Error (m)')
  .onChange(() => viewer.applyEditorState());
lod.add(viewer.editorState, 'restrictedQuadtree').name('Restricted Quadtree').onChange(() => viewer.applyEditorState());
lod.add(viewer.editorState, 'skirtDepth', 0, 2000, 50).name('Skirt Depth').onChange(() => viewer.applyEditorState());
lod.add(viewer.editorState, 'showWireframe').name('Wireframe (LOD colors)').onChange(() => viewer.applyEditorState());
lod.add(viewer.editorState, 'showQuadtree').name('Show LOD (color = detail)');

const shading = gui.addFolder('Shading');
shading.add(viewer.editorState, 'heightScale', 0.1, 8, 0.1).name('Height Scale').onChange(() => viewer.applyEditorState());

function currentBounds(): RegionBounds {
  return {
    minLat: regionState.minLat,
    maxLat: regionState.maxLat,
    minLon: regionState.minLon,
    maxLon: regionState.maxLon,
  };
}

function currentPresetMeta(): { name: string; place?: string } {
  const preset = REGION_PRESETS[regionState.preset];
  return { name: regionState.name, place: preset?.place };
}

function currentEstimate() {
  return estimateImport(currentBounds(), regionState.maxLod);
}

function syncRecommendedLod(): void {
  regionState.maxLod = estimateImport(currentBounds()).recommendedLod;
}

function onBoundsChanged(): void {
  syncRecommendedLod();
  regionFolder.controllers.forEach((c) => c.updateDisplay());
  updatePreview();
}

function updateRegionHint(loaded = false): void {
  const bounds = currentBounds();
  const { name, place } = currentPresetMeta();
  const est = currentEstimate();
  const location = formatRegionHint(name, bounds, place);
  regionHint.hidden = false;
  regionHint.innerHTML = loaded
    ? `<strong>${name}</strong><span class="region-hint-sub">${location}<br/>Terrain loaded — orbit to explore canyon relief.</span>`
    : `<strong>${name}</strong><span class="region-hint-sub">${location}<br/>Click <em>Load</em> (cached) or <em>Import</em> (LOD ${est.maxLod}, ~${est.tileCount} tiles).</span>`;
}

function applyPreset(key: string, options?: { loadSaved?: boolean }): void {
  const p = REGION_PRESETS[key];
  if (!p) return;
  regionState.preset = key;
  regionState.name = p.name;
  regionState.minLat = p.bounds.minLat;
  regionState.maxLat = p.bounds.maxLat;
  regionState.minLon = p.bounds.minLon;
  regionState.maxLon = p.bounds.maxLon;
  syncRecommendedLod();
  const saved = savedRegions.find((r) => r.id === key);
  if (options?.loadSaved && saved) {
    regionState.selectedRegion = saved.id;
    regionListCtrl.updateDisplay();
    void loadSelectedRegion();
  } else {
    updatePreview();
  }
  regionFolder.controllers.forEach((c) => c.updateDisplay());
}

function syncFormFromRegion(region: RegionSummary): void {
  if (region.name) regionState.name = region.name;
  if (region.bounds) {
    regionState.minLat = region.bounds.minLat;
    regionState.maxLat = region.bounds.maxLat;
    regionState.minLon = region.bounds.minLon;
    regionState.maxLon = region.bounds.maxLon;
    syncRecommendedLod();
  }
  regionFolder.controllers.forEach((c) => c.updateDisplay());
}

async function onSavedRegionChanged(): Promise<void> {
  if (!regionState.selectedRegion) {
    viewer.setRegionBounds(currentBounds());
    return;
  }
  const region = savedRegions.find((r) => r.id === regionState.selectedRegion);
  if (region) syncFormFromRegion(region);
  await loadSelectedRegion();
}

function updatePreview(): void {
  const bounds = currentBounds();
  viewer.setRegionBounds(bounds);
  viewer.flyToPreview(bounds);
  const est = currentEstimate();
  const { name, place } = currentPresetMeta();
  updateRegionHint(false);
  const rec =
    est.maxLod === est.recommendedLod ? '' : ` · recommended ${est.recommendedLod}`;
  setStatus(
    `${formatRegionHint(name, bounds, place)} — Import LOD ${est.maxLod}${rec} (~${est.tileCount} tiles)`,
  );
}

async function refreshRegionList(): Promise<void> {
  savedRegions = await listRegions();
  regionListCtrl.destroy();
  const options: Record<string, string> = { '(none)': '' };
  for (const r of savedRegions) {
    const label = r.name ? `${r.name} (${r.id})` : r.id;
    options[label] = r.id;
  }
  regionListCtrl = regionFolder.add(regionState, 'selectedRegion', options).name('Saved');
  regionListCtrl.onChange(() => void onSavedRegionChanged());
  if (regionState.selectedRegion && !savedRegions.some((r) => r.id === regionState.selectedRegion)) {
    regionState.selectedRegion = '';
  }
  regionListCtrl.updateDisplay();
}

async function tryLoadRegionalCache(regionId: string): Promise<boolean> {
  try {
    const res = await fetch(`/cache/regions/${regionId}/manifest.json`);
    if (!res.ok) return false;
    regionState.selectedRegion = regionId;
    regionListCtrl.updateDisplay();
    await loadSelectedRegion();
    return loadBtn.textContent !== 'Load Failed';
  } catch {
    return false;
  }
}

async function loadSelectedRegion(): Promise<void> {
  if (!regionState.selectedRegion) return;
  loadBtn.textContent = 'Loading...';
  try {
    await viewer.loadCache(`/cache/regions/${regionState.selectedRegion}`, {
      fallbackUrl: '/cache/earth',
    });
    if (viewer.manifest?.bounds) {
      viewer.setRegionBounds(viewer.manifest.bounds);
      viewer.flyToPreview(viewer.manifest.bounds);
      syncFormFromRegion({
        id: regionState.selectedRegion,
        name: viewer.manifest.regionName,
        bounds: viewer.manifest.bounds,
      });
    }
    loadBtn.textContent = 'Loaded';
    updateRegionHint(true);
    setStatus(`Loaded ${regionState.name} (${viewer.activeSlots.size} terrain tiles) — ${formatRegionHint(regionState.name, viewer.manifest?.bounds ?? currentBounds(), currentPresetMeta().place)}`);
  } catch (err) {
    loadBtn.textContent = 'Load Failed';
    updateRegionHint(false);
    setStatus(`Error: ${err}. Run pnpm demo-grand-canyon or use Import to fetch terrain.`);
  }
}

async function openRegionMapPicker(): Promise<void> {
  const result = await openMapPicker({
    initialBounds: currentBounds(),
    initialName: regionState.name,
    initialMaxLod: regionState.maxLod,
  });
  if (!result) return;

  regionState.minLat = result.bounds.minLat;
  regionState.maxLat = result.bounds.maxLat;
  regionState.minLon = result.bounds.minLon;
  regionState.maxLon = result.bounds.maxLon;
  regionState.name = result.name;
  regionState.maxLod = result.maxLod;
  regionState.selectedRegion = '';
  regionListCtrl.updateDisplay();
  regionFolder.controllers.forEach((c) => c.updateDisplay());
  updatePreview();
  const sizeKm = estimateSizeKmFromBounds(result.bounds);
  setStatus(
    `Map area set: ${formatRegionHint(result.name, result.bounds)} (${sizeKm}×${sizeKm} km, LOD ${result.maxLod})`,
  );

  if (result.importNow) {
    await runImport();
  }
}

async function runImport(): Promise<void> {
  if (isImporting) return;
  isImporting = true;
  const bounds = currentBounds();
  const est = currentEstimate();
  if (est.span > 2 + 1e-6) {
    setStatus(`Region too large (${est.span.toFixed(1)}°) — max 2° per side. Shrink the bbox.`);
    isImporting = false;
    return;
  }

  const feedback = openImportFeedback(regionState.name);
  feedback.setStarting(`LOD ${est.maxLod} · ~${est.tileCount} tiles · ${est.span.toFixed(2)}° span`);
  setStatus(`Importing ${regionState.name}… (LOD ${est.maxLod}, ~${est.tileCount} tiles)`);
  pickMapBtn.disabled = true;

  try {
    const ping = await fetch('/api/regions');
    if (!ping.ok) throw new Error('Import server not reachable — run pnpm dev');
    const { regionId } = await startImport({
      bounds,
      name: regionState.name,
      maxLod: est.maxLod,
      demPath: regionState.demPath || undefined,
      osmPath: regionState.osmPath || undefined,
    });

    await waitForImport(regionId, (p) => {
      feedback.update(p);
      const pct = Math.round(p.progress * 100);
      const detail = p.message ? ` — ${p.message}` : '';
      setStatus(`Import ${regionState.name}: ${p.stage} ${pct}%${detail}`);
    });

    feedback.setLoadingViewer();
    regionState.selectedRegion = regionId;
    regionListCtrl.updateDisplay();
    await refreshRegionList();
    await viewer.loadCache(`/cache/regions/${regionId}`, { fallbackUrl: '/cache/earth' });
    viewer.setRegionBounds(bounds);
    viewer.flyToPreview(bounds);
    updateRegionHint(true);
    const summary = `${regionId} · ${viewer.activeSlots.size} tiles visible`;
    feedback.succeed(summary);
    setStatus(`Imported ${regionState.name} (${regionId}) — ${viewer.activeSlots.size} tiles visible`);
  } catch (err) {
    feedback.fail(err);
    setStatus(`Import failed: ${err}`);
  } finally {
    isImporting = false;
    pickMapBtn.disabled = false;
  }
}

pickMapBtn.addEventListener('click', () => void openRegionMapPicker());

loadBtn.addEventListener('click', async () => {
  loadBtn.textContent = 'Loading...';
  try {
    await viewer.loadCache('/cache/earth', { flyTo: false });
    regionState.selectedRegion = '';
    regionListCtrl.updateDisplay();
    loadBtn.textContent = 'Loaded';
    setStatus('Earth baseline loaded');
  } catch (err) {
    setStatus(`Load failed: ${err}. Run pnpm earth-baseline`);
    loadBtn.textContent = 'Load Failed';
  }
});

viewport.addEventListener('click', (e) => {
  if (!e.shiftKey) {
    const pick = viewer.pickLatLon(e.clientX, e.clientY);
    if (pick) {
      setStatus(`Picked: Lat ${pick.lat.toFixed(5)}° Lon ${pick.lon.toFixed(5)}° Alt ${pick.alt.toFixed(0)} m`);
    }
    return;
  }

  const pick = viewer.pickLatLon(e.clientX, e.clientY);
  if (!pick) {
    setStatus('Shift+click on globe to set bbox corner');
    return;
  }

  if (!bboxPickCorner) {
    bboxPickCorner = { lat: pick.lat, lon: pick.lon };
    setStatus(`BBox corner A: ${pick.lat.toFixed(4)}°, ${pick.lon.toFixed(4)}° — shift+click corner B`);
  } else {
    regionState.minLat = Math.min(bboxPickCorner.lat, pick.lat);
    regionState.maxLat = Math.max(bboxPickCorner.lat, pick.lat);
    regionState.minLon = Math.min(bboxPickCorner.lon, pick.lon);
    regionState.maxLon = Math.max(bboxPickCorner.lon, pick.lon);
    regionState.name = 'Custom Region';
    regionState.selectedRegion = '';
    bboxPickCorner = null;
    regionFolder.controllers.forEach((c) => c.updateDisplay());
    updatePreview();
    setStatus('BBox set from shift+click');
  }
});

void (async () => {
  await refreshRegionList();

  applyPreset(DEFAULT_PRESET);
  regionFolder.controllers.forEach((c) => c.updateDisplay());

  const loadedGc = await tryLoadRegionalCache(DEFAULT_PRESET);

  if (loadedGc) {
    updateRegionHint(true);
    setStatus(`Loaded ${regionState.name} demo terrain — yellow box marks the region`);
  } else {
    try {
      await viewer.loadCache('/cache/earth', { flyTo: false });
      loadBtn.textContent = 'Loaded';
    } catch (err) {
      loadBtn.textContent = 'Using Fallback Globe';
      setStatus(
        'Earth tiles unavailable — showing fallback globe. Run: pnpm earth-baseline && restart dev server.',
      );
      console.warn('Earth baseline load failed:', err);
    }
    updateRegionHint(false);
  }
})();
