import GUI from 'lil-gui';
import { PlanetViewer } from '@retro/engine';
import { RegionBounds } from '@retro/shared';
import {
  REGION_PRESETS,
  RegionSummary,
  estimateImport,
  listRegions,
  startImport,
  uploadFile,
  waitForImport,
} from './import.js';

const viewport = document.getElementById('viewport')!;
const sidebar = document.getElementById('sidebar')!;
const statusBar = document.getElementById('status-bar')!;
const loadBtn = document.getElementById('load-cache') as HTMLButtonElement;

const viewer = new PlanetViewer({ container: viewport });

const regionState = {
  selectedRegion: '',
  preset: 'munich',
  name: 'Munich',
  minLat: 47.5,
  maxLat: 48.5,
  minLon: 10.5,
  maxLon: 12.0,
  demPath: '',
  osmPath: '',
};

let savedRegions: RegionSummary[] = [];
let bboxPickCorner: { lat: number; lon: number } | null = null;
let isImporting = false;

viewer.onStatusUpdate = (lat, lon, alt, lod) => {
  if (!isImporting) {
    const lodText =
      lod && lod.count > 0
        ? `  LOD ${lod.minLod === lod.maxLod ? lod.minLod : `${lod.minLod}–${lod.maxLod}`} (${lod.count} tiles${lod.flatMerged ? `, ${lod.flatMerged} flat` : ''})`
        : '';
    statusBar.textContent = `Lat ${lat.toFixed(4)}°  Lon ${lon.toFixed(4)}°  Alt ${(alt / 1000).toFixed(1)} km${lodText}  (Shift+click bbox)`;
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
    const p = REGION_PRESETS[key];
    if (!p) return;
    regionState.name = p.name;
    regionState.minLat = p.bounds.minLat;
    regionState.maxLat = p.bounds.maxLat;
    regionState.minLon = p.bounds.minLon;
    regionState.maxLon = p.bounds.maxLon;
    const saved = savedRegions.find((r) => r.id === key);
    if (saved) {
      regionState.selectedRegion = saved.id;
      regionListCtrl.updateDisplay();
      void loadSelectedRegion();
    } else {
      updatePreview();
    }
    regionFolder.controllers.forEach((c) => c.updateDisplay());
  });

regionFolder.add(regionState, 'name').name('Name');
regionFolder.add(regionState, 'minLat', -90, 90, 0.01).name('Min Lat').onChange(updatePreview);
regionFolder.add(regionState, 'maxLat', -90, 90, 0.01).name('Max Lat').onChange(updatePreview);
regionFolder.add(regionState, 'minLon', -180, 180, 0.01).name('Min Lon').onChange(updatePreview);
regionFolder.add(regionState, 'maxLon', -180, 180, 0.01).name('Max Lon').onChange(updatePreview);

const regionActions = {
  load: () => void loadSelectedRegion(),
  import: () => void runImport(),
  flyTo: () => viewer.flyToPreview(currentBounds()),
};
regionFolder.add(regionActions, 'load').name('Load');
regionFolder.add(regionActions, 'import').name('Import');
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
lod.add(viewer.editorState, 'sseThreshold', 0.5, 16, 0.5).name('LOD Detail');
lod.add(viewer.editorState, 'flatCompression').name('Merge Flat Areas');
lod.add(viewer.editorState, 'flatThresholdM', 5, 200, 5).name('Flat Threshold (m)');
lod.add(viewer.editorState, 'skirtDepth', 0, 2000, 50).name('Skirt Depth');
lod.add(viewer.editorState, 'showWireframe').name('Wireframe');
lod.add(viewer.editorState, 'showQuadtree').name('Show LOD (color = detail)');

const shading = gui.addFolder('Shading');
shading.add(viewer.editorState, 'heightScale', 0.1, 8, 0.1).name('Height Scale').onChange(() => viewer.applyEditorState());
shading
  .add(viewer.editorState, 'atmosphereStrength', 0, 1, 0.05)
  .name('Atmosphere')
  .onChange(() => viewer.applyEditorState());

function currentBounds(): RegionBounds {
  return {
    minLat: regionState.minLat,
    maxLat: regionState.maxLat,
    minLon: regionState.minLon,
    maxLon: regionState.maxLon,
  };
}

function syncFormFromRegion(region: RegionSummary): void {
  if (region.name) regionState.name = region.name;
  if (region.bounds) {
    regionState.minLat = region.bounds.minLat;
    regionState.maxLat = region.bounds.maxLat;
    regionState.minLon = region.bounds.minLon;
    regionState.maxLon = region.bounds.maxLon;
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
  const est = estimateImport(bounds);
  statusBar.textContent =
    `${regionState.name}: yellow box shows area — Import to fetch elevation (~${est.tileCount} tiles, LOD ${est.maxLod})`;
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
    statusBar.textContent = `Loaded ${regionState.name} (${viewer.activeSlots.size} terrain tiles)`;
  } catch (err) {
    loadBtn.textContent = 'Load Failed';
    statusBar.textContent = `Error: ${err}. Run pnpm demo-alps or use Import to fetch terrain.`;
  }
}

async function runImport(): Promise<void> {
  if (isImporting) return;
  isImporting = true;
  const bounds = currentBounds();
  const est = estimateImport(bounds);
  if (est.span > 2 + 1e-6) {
    statusBar.textContent = `Region too large (${est.span.toFixed(1)}°) — max 2° per side. Shrink the bbox.`;
    isImporting = false;
    return;
  }
  statusBar.textContent = `Importing ${regionState.name}… (LOD ${est.maxLod}, ~${est.tileCount} tiles)`;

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
      statusBar.textContent = `Import ${regionState.name}: ${p.stage} ${Math.round(p.progress * 100)}%`;
    });

    regionState.selectedRegion = regionId;
    await refreshRegionList();
    await viewer.loadCache(`/cache/regions/${regionId}`, { fallbackUrl: '/cache/earth' });
    viewer.setRegionBounds(bounds);
    viewer.flyToPreview(bounds);
    statusBar.textContent = `Imported ${regionState.name} (${regionId}) — ${viewer.activeSlots.size} tiles visible`;
  } catch (err) {
    statusBar.textContent = `Import failed: ${err}`;
  } finally {
    isImporting = false;
  }
}

loadBtn.addEventListener('click', async () => {
  loadBtn.textContent = 'Loading...';
  try {
    await viewer.loadCache('/cache/earth', { flyTo: false });
    regionState.selectedRegion = '';
    regionListCtrl.updateDisplay();
    loadBtn.textContent = 'Loaded';
    statusBar.textContent = 'Earth baseline loaded';
  } catch (err) {
    statusBar.textContent = `Load failed: ${err}. Run pnpm earth-baseline`;
    loadBtn.textContent = 'Load Failed';
  }
});

viewport.addEventListener('click', (e) => {
  if (!e.shiftKey) {
    const pick = viewer.pickLatLon(e.clientX, e.clientY);
    if (pick) {
      statusBar.textContent = `Picked: Lat ${pick.lat.toFixed(5)}° Lon ${pick.lon.toFixed(5)}° Alt ${pick.alt.toFixed(0)} m`;
    }
    return;
  }

  const pick = viewer.pickLatLon(e.clientX, e.clientY);
  if (!pick) {
    statusBar.textContent = 'Shift+click on globe to set bbox corner';
    return;
  }

  if (!bboxPickCorner) {
    bboxPickCorner = { lat: pick.lat, lon: pick.lon };
    statusBar.textContent = `BBox corner A: ${pick.lat.toFixed(4)}°, ${pick.lon.toFixed(4)}° — shift+click corner B`;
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
    statusBar.textContent = 'BBox set from shift+click';
  }
});

void (async () => {
  await refreshRegionList();

  const publicAlps = '/cache/regions/alps/manifest.json';
  try {
    const alpsRes = await fetch(publicAlps);
    if (alpsRes.ok) {
      regionState.selectedRegion = 'alps';
      regionState.preset = 'alps';
      const alps = savedRegions.find((r) => r.id === 'alps');
      if (alps) syncFormFromRegion(alps);
      regionFolder.controllers.forEach((c) => c.updateDisplay());
      await loadSelectedRegion();
      if (loadBtn.textContent !== 'Load Failed') {
        statusBar.textContent = 'Loaded Alps demo terrain — adjust Height Scale for relief';
      }
      return;
    }
  } catch {
    // no bundled alps
  }

  updatePreview();

  try {
    await viewer.loadCache('/cache/earth', { flyTo: false });
    loadBtn.textContent = 'Loaded';
  } catch (err) {
    loadBtn.textContent = 'Using Fallback Globe';
    statusBar.textContent =
      'Earth tiles unavailable — showing fallback globe. Run: pnpm earth-baseline && restart dev server.';
    console.warn('Earth baseline load failed:', err);
  }
})();
