import {
  CacheManifest,
  CubeFace,
  DecodedChunk,
  MANIFEST_FILENAME,
  RegionBounds,
  TileKey,
  latLonToDirection,
  regionCenter,
  tileKeyString,
  worldToLatLonAlt,
} from '@retro/shared';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GeometryPool, createMaskTexture, type PatchMesh } from '../mesh/GeometryPool.js';
import { QuadtreeManager } from '../lod/QuadtreeManager.js';
import { createTerrainMaterial, updateTerrainMaterial } from '../shaders/TerrainMaterial.js';

/** Render planets in kilometers so GPU float32 vertex precision stays stable. */
const SCENE_SCALE = 1000;

function toScene(meters: number): number {
  return meters / SCENE_SCALE;
}

export interface PlanetViewerOptions {
  container: HTMLElement;
  cacheBaseUrl?: string;
  sseThreshold?: number;
}

export interface EditorState {
  showDem: boolean;
  showRoads: boolean;
  showWater: boolean;
  showWireframe: boolean;
  showQuadtree: boolean;
  sseThreshold: number;
  skirtDepth: number;
  flatCompression: boolean;
  flatThresholdM: number;
  atmosphereStrength: number;
  heightScale: number;
}

export class PlanetViewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly geometryPool: GeometryPool;
  readonly terrainMaterial: THREE.MeshBasicMaterial;
  readonly debugGroup: THREE.Group;
  readonly regionOutlineGroup: THREE.Group;
  private readonly worldGroup: THREE.Group;
  private readonly fallbackGlobe: THREE.Mesh;
  private scenePlanetRadius = toScene(6_371_000);

  manifest: CacheManifest | null = null;
  quadtree: QuadtreeManager | null = null;
  activeSlots = new Map<string, number>();
  previewBounds: RegionBounds | null = null;

  editorState: EditorState = {
    showDem: true,
    showRoads: true,
    showWater: true,
    showWireframe: false,
    showQuadtree: false,
    sseThreshold: 4.0,
    skirtDepth: 500,
    flatCompression: true,
    flatThresholdM: 35,
    atmosphereStrength: 0.3,
    heightScale: 1.5,
  };

  onStatusUpdate?: (lat: number, lon: number, alt: number, lod?: { count: number; minLod: number; maxLod: number; flatMerged?: number }) => void;
  private animationId = 0;
  private readonly keyToMaterial = new Map<string, THREE.MeshBasicMaterial>();
  private readonly cacheBaseUrl: string;

  constructor(options: PlanetViewerOptions) {
    this.cacheBaseUrl = options.cacheBaseUrl ?? '/cache';

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(options.container.clientWidth, options.container.clientHeight);
    options.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x020210);

    this.camera = new THREE.PerspectiveCamera(
      60,
      options.container.clientWidth / options.container.clientHeight,
      0.01,
      100_000,
    );
    this.camera.position.set(0, 0, toScene(9_556_500));

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.minDistance = toScene(2_000);
    this.controls.maxDistance = toScene(50_000_000);

    this.terrainMaterial = createTerrainMaterial({ planetRadius: this.scenePlanetRadius });
    this.geometryPool = new GeometryPool(512, this.scenePlanetRadius, toScene(500));
    this.worldGroup = new THREE.Group();
    this.debugGroup = new THREE.Group();
    this.regionOutlineGroup = new THREE.Group();
    this.scene.add(this.worldGroup);
    this.worldGroup.add(this.debugGroup);
    this.worldGroup.add(this.regionOutlineGroup);

    for (const patch of this.geometryPool.pool) {
      this.worldGroup.add(patch.mesh);
    }

    const ambient = new THREE.AmbientLight(0x6688bb, 0.55);
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.4);
    sun.position.set(1, 0.4, 0.5);
    this.scene.add(ambient, sun);

    const globeGeo = new THREE.SphereGeometry(this.scenePlanetRadius, 128, 64);
    this.fallbackGlobe = new THREE.Mesh(
      globeGeo,
      createTerrainMaterial({ planetRadius: this.scenePlanetRadius }),
    );
    this.worldGroup.add(this.fallbackGlobe);

    window.addEventListener('resize', () => this.onResize(options.container));
    this.animate();
  }

  async loadCache(baseUrl?: string, options?: { fallbackUrl?: string; flyTo?: boolean }): Promise<void> {
    this.resetTerrainState();

    const url = baseUrl ?? this.cacheBaseUrl;
    const response = await fetch(`${url}/${MANIFEST_FILENAME}`);
    if (!response.ok) throw new Error(`Failed to load manifest from ${url}`);
    this.manifest = (await response.json()) as CacheManifest;

    this.scenePlanetRadius = toScene(this.manifest.planetRadius);
    this.geometryPool.planetRadius = this.scenePlanetRadius;
    this.quadtree = new QuadtreeManager(this.manifest, {
      cacheBaseUrl: url,
      fallbackCacheBaseUrl: options?.fallbackUrl,
      sseThreshold: this.editorState.sseThreshold,
      planetRadius: this.scenePlanetRadius,
      skirtDepth: toScene(this.editorState.skirtDepth),
      regionBounds: this.manifest.bounds,
      flatCompression: this.editorState.flatCompression,
      flatThresholdM: this.editorState.flatThresholdM,
    });

    this.quadtree.onTileLoaded = (displayKey, chunk, sourceKey) => {
      this.onTileLoaded(displayKey, chunk, sourceKey);
    };
    this.quadtree.onTileEvicted = (key) => this.onTileEvicted(key);

    this.controls.minDistance = toScene(2_000);
    if (options?.flyTo !== false && this.manifest.bounds && this.manifest.coverage === 'regional') {
      this.flyToRegion(this.manifest.bounds);
    } else if (!this.manifest.bounds) {
      this.camera.position.set(0, 0, this.scenePlanetRadius * 1.5);
    }
    this.controls.update();
    this.updateRegionOutline(this.manifest.bounds ?? null);
  }

  setRegionBounds(bounds: RegionBounds | null): void {
    this.previewBounds = bounds;
    this.updateRegionOutline(bounds);
  }

  flyToRegion(bounds: RegionBounds): void {
    const center = regionCenter(bounds);
    const dir = latLonToDirection(center.lat, center.lon);
    const span = Math.max(bounds.maxLat - bounds.minLat, bounds.maxLon - bounds.minLon);
    const altitude = Math.max(span * 111_000 * 0.35, 25_000);
    const surfaceR = toScene(this.manifest?.planetRadius ?? 6_371_000);
    const camR = toScene((this.manifest?.planetRadius ?? 6_371_000) + altitude);
    const target = new THREE.Vector3(dir.x * surfaceR, dir.y * surfaceR, dir.z * surfaceR);
    this.controls.target.copy(target);
    this.camera.position.set(dir.x * camR, dir.y * camR, dir.z * camR);
    this.controls.update();
  }

  /** Fly to preview bounds without requiring a regional manifest. */
  flyToPreview(bounds: RegionBounds): void {
    this.flyToRegion(bounds);
  }

  private updateRegionOutline(bounds: RegionBounds | null): void {
    while (this.regionOutlineGroup.children.length) {
      const child = this.regionOutlineGroup.children[0];
      this.regionOutlineGroup.remove(child);
      if (child instanceof THREE.Line || child instanceof THREE.LineLoop) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
    if (!bounds) return;

    const r = (this.manifest ? toScene(this.manifest.planetRadius) : this.scenePlanetRadius) * 1.003;
    const points: THREE.Vector3[] = [];
    const steps = 24;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const lon = bounds.minLon + (bounds.maxLon - bounds.minLon) * t;
      const d = latLonToDirection(bounds.minLat, lon);
      points.push(new THREE.Vector3(d.x * r, d.y * r, d.z * r));
    }
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const lat = bounds.minLat + (bounds.maxLat - bounds.minLat) * t;
      const d = latLonToDirection(lat, bounds.maxLon);
      points.push(new THREE.Vector3(d.x * r, d.y * r, d.z * r));
    }
    for (let i = steps; i >= 0; i--) {
      const t = i / steps;
      const lon = bounds.minLon + (bounds.maxLon - bounds.minLon) * t;
      const d = latLonToDirection(bounds.maxLat, lon);
      points.push(new THREE.Vector3(d.x * r, d.y * r, d.z * r));
    }
    for (let i = steps; i >= 0; i--) {
      const t = i / steps;
      const lat = bounds.minLat + (bounds.maxLat - bounds.minLat) * t;
      const d = latLonToDirection(lat, bounds.minLon);
      points.push(new THREE.Vector3(d.x * r, d.y * r, d.z * r));
    }

    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const line = new THREE.LineLoop(
      geo,
      new THREE.LineBasicMaterial({ color: 0xffcc22, transparent: true, opacity: 1.0 }),
    );
    this.regionOutlineGroup.add(line);
  }

  pickLatLon(clientX: number, clientY: number): { lat: number; lon: number; alt: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);

    const meshes = this.geometryPool.pool.filter((p) => p.mesh.visible).map((p) => p.mesh);
    const targets = meshes.length > 0 ? meshes : [this.fallbackGlobe];
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const p = hits[0].point;
    const radius = this.manifest?.planetRadius ?? 6_371_000;
    return worldToLatLonAlt(
      { x: p.x * SCENE_SCALE, y: p.y * SCENE_SCALE, z: p.z * SCENE_SCALE },
      radius,
    );
  }

  applyEditorState(): void {
    const opts = {
      showRoads: this.editorState.showRoads,
      showWater: this.editorState.showWater,
      heightScale: this.editorState.heightScale,
      atmosphereStrength: this.editorState.atmosphereStrength,
      planetRadius: this.scenePlanetRadius,
      cameraPosition: this.camera.position,
    };
    for (const mat of this.keyToMaterial.values()) {
      updateTerrainMaterial(mat, opts);
    }
    updateTerrainMaterial(this.terrainMaterial, opts);
    if (this.fallbackGlobe.material instanceof THREE.MeshBasicMaterial) {
      updateTerrainMaterial(this.fallbackGlobe.material, opts);
    }
    this.refreshActivePatchGeometry();
  }

  private refreshActivePatchGeometry(): void {
    if (!this.quadtree) return;
    for (const [id, slot] of this.activeSlots) {
      const patch = this.geometryPool.pool[slot];
      if (!patch?.key) continue;
      const chunk = this.quadtree.getChunk(patch.key);
      const material = this.keyToMaterial.get(id);
      if (!chunk || !material) continue;
      this.geometryPool.updatePatch(patch, chunk, material, this.editorState.heightScale);
    }
  }

  private resetTerrainState(): void {
    if (this.quadtree) {
      for (const id of [...this.activeSlots.keys()]) {
        this.onTileEvicted(parseTileKeyFromString(id));
      }
    }
    this.quadtree = null;
    this.manifest = null;
    this.fallbackGlobe.visible = true;
  }

  private onTileLoaded(displayKey: TileKey, chunk: DecodedChunk, sourceKey: TileKey): void {
    const id = tileKeyString(displayKey);
    if (!this.quadtree?.desiredLeaves.has(id)) return;
    if (this.activeSlots.has(id)) return;

    const patch = this.geometryPool.acquire(displayKey);
    if (!patch) return;

    let material = this.keyToMaterial.get(id);
    if (!material) {
      material = createTerrainMaterial({
        showRoads: this.editorState.showRoads,
        showWater: this.editorState.showWater,
        atmosphereStrength: this.editorState.atmosphereStrength,
        heightScale: this.editorState.heightScale,
        planetRadius: this.scenePlanetRadius,
      });
      if (chunk.osmRoadMask) {
        updateTerrainMaterial(material, { roadMask: createMaskTexture(chunk.osmRoadMask) });
      }
      if (chunk.osmWaterMask) {
        updateTerrainMaterial(material, { waterMask: createMaskTexture(chunk.osmWaterMask) });
      }
      this.keyToMaterial.set(id, material);
    }

    this.attachChunkToPatch(patch, displayKey, chunk, sourceKey, material);
    this.activeSlots.set(id, patch.slot);
    this.fallbackGlobe.visible = false;
  }

  private attachChunkToPatch(
    patch: PatchMesh,
    displayKey: TileKey,
    chunk: DecodedChunk,
    sourceKey: TileKey,
    material: THREE.MeshBasicMaterial,
  ): void {
    const fallback = tileKeyString(sourceKey) !== tileKeyString(displayKey);
    this.geometryPool.updatePatch(
      patch,
      chunk,
      material,
      this.editorState.heightScale,
      displayKey,
      fallback ? sourceKey : undefined,
    );
  }

  private syncActiveMeshes(): void {
    if (!this.quadtree) return;
    for (const id of [...this.activeSlots.keys()]) {
      if (!this.quadtree.desiredLeaves.has(id)) {
        this.onTileEvicted(parseTileKeyFromString(id));
      }
    }

    for (const id of this.quadtree.desiredLeaves) {
      if (this.activeSlots.has(id)) continue;
      const displayKey = parseTileKeyFromString(id);
      const chunk = this.quadtree.getChunk(displayKey);
      if (!chunk) continue;

      const patch = this.geometryPool.acquire(displayKey);
      if (!patch) continue;

      let material = this.keyToMaterial.get(id);
      if (!material) {
        material = createTerrainMaterial({
          showRoads: this.editorState.showRoads,
          showWater: this.editorState.showWater,
          atmosphereStrength: this.editorState.atmosphereStrength,
          heightScale: this.editorState.heightScale,
          planetRadius: this.scenePlanetRadius,
        });
        if (chunk.osmRoadMask) {
          updateTerrainMaterial(material, { roadMask: createMaskTexture(chunk.osmRoadMask) });
        }
        if (chunk.osmWaterMask) {
          updateTerrainMaterial(material, { waterMask: createMaskTexture(chunk.osmWaterMask) });
        }
        this.keyToMaterial.set(id, material);
      }

      const sourceKey = this.quadtree.getSourceKey(displayKey);
      this.attachChunkToPatch(patch, displayKey, chunk, sourceKey, material);
      this.activeSlots.set(id, patch.slot);
    }

    this.fallbackGlobe.visible = this.activeSlots.size === 0;
  }

  private onTileEvicted(key: TileKey): void {
    const id = tileKeyString(key);
    const slot = this.activeSlots.get(id);
    if (slot !== undefined) {
      this.geometryPool.release(slot);
      this.activeSlots.delete(id);
    }
    const mat = this.keyToMaterial.get(id);
    if (mat) {
      mat.dispose();
      this.keyToMaterial.delete(id);
    }
  }

  private animate = (): void => {
    this.animationId = requestAnimationFrame(this.animate);
    this.controls.update();

    if (this.quadtree && this.manifest) {
      this.quadtree.config.sseThreshold = this.editorState.sseThreshold;
      this.quadtree.config.skirtDepth = toScene(this.editorState.skirtDepth);
      this.quadtree.config.flatCompression = this.editorState.flatCompression;
      this.quadtree.config.flatThresholdM = this.editorState.flatThresholdM;
      this.quadtree.update(this.camera, this.renderer.domElement.clientHeight);
      this.syncActiveMeshes();
      this.updateDebugOverlay();
    }

    const status = worldToLatLonAlt(
      {
        x: this.camera.position.x * SCENE_SCALE,
        y: this.camera.position.y * SCENE_SCALE,
        z: this.camera.position.z * SCENE_SCALE,
      },
      this.manifest?.planetRadius,
    );
    const lodStats = this.quadtree?.getLodStats();
    this.onStatusUpdate?.(status.lat, status.lon, status.alt, lodStats);

    for (const patch of this.geometryPool.pool) {
      if (patch.mesh.material instanceof THREE.MeshBasicMaterial) {
        patch.mesh.material.wireframe = this.editorState.showWireframe;
        updateTerrainMaterial(patch.mesh.material, { cameraPosition: this.camera.position });
      }
      patch.mesh.visible = this.editorState.showDem && patch.key !== null;
    }

    if (this.fallbackGlobe.material instanceof THREE.MeshBasicMaterial) {
      updateTerrainMaterial(this.fallbackGlobe.material, { cameraPosition: this.camera.position });
    }

    this.renderer.render(this.scene, this.camera);
  };

  private updateDebugOverlay(): void {
    while (this.debugGroup.children.length) {
      const child = this.debugGroup.children[0];
      this.debugGroup.remove(child);
      if (child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
    if (!this.editorState.showQuadtree || !this.quadtree || !this.manifest) return;

    const leaves = this.quadtree.getVisibleLeaves();
    const maxLod = this.manifest.maxLod;
    for (const leaf of leaves) {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const edges = new THREE.EdgesGeometry(geo);
      const t = maxLod > 0 ? leaf.key.lod / maxLod : 0;
      const color = new THREE.Color().setHSL(0.38 - t * 0.38, 0.85, 0.52);
      const line = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.65 }),
      );
      line.position.copy(leaf.center);
      line.scale.setScalar(leaf.bounds.radius * 2);
      line.lookAt(0, 0, 0);
      this.debugGroup.add(line);
      geo.dispose();
    }
  }

  private onResize(container: HTMLElement): void {
    const w = container.clientWidth;
    const h = container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  dispose(): void {
    cancelAnimationFrame(this.animationId);
    this.geometryPool.dispose();
    this.terrainMaterial.dispose();
    for (const mat of this.keyToMaterial.values()) mat.dispose();
    this.renderer.dispose();
  }
}

function parseTileKeyFromString(id: string): TileKey {
  const [face, lod, x, y] = id.split('/').map(Number);
  return { face: face as CubeFace, lod, x, y };
}
