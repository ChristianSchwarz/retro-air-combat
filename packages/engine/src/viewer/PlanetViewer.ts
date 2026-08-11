import {
  CacheManifest,
  CubeFace,
  DecodedChunk,
  MANIFEST_FILENAME,
  PATCH_SIZE,
  RegionBounds,
  TileKey,
  findAdjacentLeafAlongEdge,
  latLonToDirection,
  meshGridSizeForDisplay,
  regionCenter,
  stitchSameLodEdges,
  tileKeyString,
  worldToLatLonAlt,
  type TileEdge,
} from '@retro/shared';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GeometryPool, createMaskTexture, type PatchMesh } from '../mesh/GeometryPool.js';
import { QuadtreeManager } from '../lod/QuadtreeManager.js';
import { createTerrainMaterial, disposeTerrainMaterial, isTerrainMaterial, lodLevelColor, updateTerrainMaterial, type TerrainMaterial } from '../shaders/TerrainMaterial.js';

/** Render planets in kilometers so GPU float32 vertex precision stays stable. */
const SCENE_SCALE = 1000;
/** LOD traverse + mesh sync at most ~20 Hz — per-orbit-frame updates hitch. */
const LOD_UPDATE_MS = 48;
/** Coast snap + flat fill is expensive; spread rebuilds across frames. */
const MAX_MESH_REBUILDS_PER_FRAME = 3;
/** Limit how many new leaves become active in one sync. */
const MAX_ACTIVATIONS_PER_FRAME = 2;
const TILE_EDGES: TileEdge[] = ['west', 'east', 'north', 'south'];

function toScene(meters: number): number {
  return meters / SCENE_SCALE;
}

export interface PlanetViewerOptions {
  container: HTMLElement;
  cacheBaseUrl?: string;
  sseThreshold?: number;
}

export interface RenderStats {
  fps: number;
  renderedTriangles: number;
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
  restrictedQuadtree: boolean;
  atmosphereStrength: number;
  heightScale: number;
}

export class PlanetViewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly geometryPool: GeometryPool;
  readonly terrainMaterial: TerrainMaterial;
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
    sseThreshold: 3.0,
    skirtDepth: 500,
    flatCompression: true,
    flatThresholdM: 25,
    restrictedQuadtree: true,
    atmosphereStrength: 0.3,
    heightScale: 1.5,
  };

  onStatusUpdate?: (
    lat: number,
    lon: number,
    alt: number,
    lod?: { count: number; minLod: number; maxLod: number; flatMerged?: number },
    render?: RenderStats,
  ) => void;
  private animationId = 0;
  private lastFrameTime = performance.now();
  private fpsFrameCount = 0;
  private fpsAccumMs = 0;
  private displayedFps = 0;
  private statusAccumMs = 0;
  private lodUpdateAccumMs = 0;
  /** True when editor params require rebuilding every active patch. */
  private meshNeedsStitch = false;
  /** Patch ids waiting for stitched geometry rebuild. */
  private readonly geometryRebuildQueue: string[] = [];
  private readonly geometryRebuildQueued = new Set<string>();
  private lastWireframe = false;
  private readonly keyToMaterial = new Map<string, TerrainMaterial>();
  private readonly cacheBaseUrl: string;

  constructor(options: PlanetViewerOptions) {
    this.cacheBaseUrl = options.cacheBaseUrl ?? '/cache';

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    // Cap DPR for fill-rate headroom at high LOD (Detail=1 / dense meshes).
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1));
    this.renderer.setSize(options.container.clientWidth, options.container.clientHeight);
    options.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x020210);

    this.camera = new THREE.PerspectiveCamera(
      60,
      options.container.clientWidth / options.container.clientHeight,
      1e-4,
      100_000,
    );
    this.camera.position.set(0, 0, toScene(9_556_500));

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    // No practical min zoom — allow camera down to the surface / into detail.
    this.controls.minDistance = 0;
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
      restrictedQuadtree: this.editorState.restrictedQuadtree,
    });

    this.quadtree.onTileLoaded = (displayKey, chunk, sourceKey) => {
      this.onTileLoaded(displayKey, chunk, sourceKey);
    };

    this.controls.minDistance = 0;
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
      if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineLoop) {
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
      new THREE.LineBasicMaterial({ color: 0xffcc22, transparent: true, opacity: 0.85 }),
    );
    this.regionOutlineGroup.add(line);

    const center = regionCenter(bounds);
    const cDir = latLonToDirection(center.lat, center.lon);
    const spanDeg = Math.max(bounds.maxLat - bounds.minLat, bounds.maxLon - bounds.minLon);
    const markerR = r * Math.min(Math.max(spanDeg * 0.00008, 0.00003), 0.00012);
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(markerR, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xffcc22 }),
    );
    marker.position.set(cDir.x * r * 1.001, cDir.y * r * 1.001, cDir.z * r * 1.001);
    this.regionOutlineGroup.add(marker);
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
    this.syncActiveMaterials();
    this.meshNeedsStitch = true;
    this.refreshActivePatchGeometry();
  }

  /** Push editor shading flags to active materials (not every frame). */
  private syncActiveMaterials(): void {
    const opts = {
      showRoads: this.editorState.showRoads,
      showWater: this.editorState.showWater,
      heightScale: this.editorState.heightScale,
      planetRadius: this.scenePlanetRadius,
      skirtDepth: toScene(this.editorState.skirtDepth),
      wireframeTint: this.editorState.showWireframe,
    };
    const maxLod = this.manifest?.maxLod ?? 0;
    for (const [id, mat] of this.keyToMaterial) {
      const [, lod] = id.split('/').map(Number);
      mat.wireframe = this.editorState.showWireframe;
      updateTerrainMaterial(mat, {
        ...opts,
        lodColor: lodLevelColor(lod, maxLod),
      });
    }
    updateTerrainMaterial(this.terrainMaterial, opts);
    const fallbackMat = meshMaterial(this.fallbackGlobe);
    if (isTerrainMaterial(fallbackMat)) {
      updateTerrainMaterial(fallbackMat, opts);
    }
    this.lastWireframe = this.editorState.showWireframe;
  }

  private refreshActivePatchGeometry(): void {
    if (!this.quadtree) return;
    this.meshNeedsStitch = false;
    this.enqueueGeometryRebuilds(this.activeSlots.keys());
    this.drainGeometryRebuilds(Infinity);
  }

  private enqueueGeometryRebuilds(ids: Iterable<string>): void {
    for (const id of ids) {
      if (!this.activeSlots.has(id) || this.geometryRebuildQueued.has(id)) continue;
      this.geometryRebuildQueued.add(id);
      this.geometryRebuildQueue.push(id);
    }
  }

  private enqueueDirtyNeighbors(changedIds: Iterable<string>): void {
    if (!this.quadtree) return;
    const leaves = this.quadtree.desiredLeaves;
    const dirty = new Set<string>();
    for (const id of changedIds) {
      if (this.activeSlots.has(id)) dirty.add(id);
      const key = parseTileKeyFromString(id);
      for (const edge of TILE_EDGES) {
        const neighbor = findAdjacentLeafAlongEdge(key, edge, leaves);
        if (neighbor && this.activeSlots.has(neighbor)) dirty.add(neighbor);
      }
    }
    this.enqueueGeometryRebuilds(dirty);
  }

  /**
   * Rebuild a budgeted number of queued patches with edge stitch + coast snap.
   * Spreads hitchy CPU work across frames while the camera moves.
   */
  private drainGeometryRebuilds(maxPatches = MAX_MESH_REBUILDS_PER_FRAME): void {
    if (!this.quadtree || this.geometryRebuildQueue.length === 0 || this.activeSlots.size === 0) {
      return;
    }

    const leaves = this.quadtree.desiredLeaves;
    const heightsById = new Map<string, Float32Array>();
    const meshGridSizeById = new Map<string, number>();

    for (const [id, slot] of this.activeSlots) {
      const patch = this.geometryPool.pool[slot];
      if (!patch?.key) continue;
      const chunk = this.quadtree.getChunk(patch.key);
      if (!chunk) continue;
      const sourceKey = this.quadtree.getSourceKey(patch.key);
      const fallback = tileKeyString(sourceKey) !== tileKeyString(patch.key);
      const h = this.geometryPool.preparePatchHeights(
        chunk,
        patch.key,
        fallback ? sourceKey : undefined,
      );
      heightsById.set(id, h);
      meshGridSizeById.set(
        id,
        meshGridSizeForDisplay(h, this.editorState.flatThresholdM, {
          gridSize: PATCH_SIZE,
          chunk,
          underFlatAncestor: this.quadtree.isMeshFlat(patch.key),
        }),
      );
    }

    stitchSameLodEdges(leaves, meshGridSizeById, heightsById, PATCH_SIZE);
    const stitchContext = { leaves, meshGridSizeById, heightsById };

    let rebuilt = 0;
    while (this.geometryRebuildQueue.length > 0 && rebuilt < maxPatches) {
      const id = this.geometryRebuildQueue.shift()!;
      this.geometryRebuildQueued.delete(id);
      const slot = this.activeSlots.get(id);
      if (slot === undefined) continue;
      this.updateActivePatch(id, slot, stitchContext);
      rebuilt++;
    }
  }

  private updateActivePatch(
    id: string,
    slot: number,
    stitchContext?: {
      leaves: ReadonlySet<string>;
      meshGridSizeById: ReadonlyMap<string, number>;
      heightsById?: ReadonlyMap<string, Float32Array>;
    },
  ): void {
    if (!this.quadtree) return;
    const patch = this.geometryPool.pool[slot];
    if (!patch?.key) return;
    const chunk = this.quadtree.getChunk(patch.key);
    const material = this.keyToMaterial.get(id);
    if (!chunk || !material) return;
    const sourceKey = this.quadtree.getSourceKey(patch.key);
    const fallback = tileKeyString(sourceKey) !== tileKeyString(patch.key);
    this.geometryPool.updatePatch(
      patch,
      chunk,
      material,
      this.editorState.heightScale,
      patch.key,
      fallback ? sourceKey : undefined,
      this.editorState.flatThresholdM,
      this.quadtree.isMeshFlat(patch.key),
      stitchContext,
    );
  }

  private resetTerrainState(): void {
    if (this.quadtree) {
      for (const id of [...this.activeSlots.keys()]) {
        this.onTileEvicted(parseTileKeyFromString(id));
      }
    }
    this.quadtree = null;
    this.manifest = null;
    this.geometryRebuildQueue.length = 0;
    this.geometryRebuildQueued.clear();
    this.meshNeedsStitch = false;
    this.fallbackGlobe.visible = true;
  }

  private onTileLoaded(_displayKey: TileKey, _chunk: DecodedChunk, _sourceKey: TileKey): void {
    // Attach via sync so refine/coarsen swaps stay atomic (no parent/children holes).
    this.syncActiveMeshes();
  }

  private attachChunkToPatch(
    patch: PatchMesh,
    displayKey: TileKey,
    chunk: DecodedChunk,
    sourceKey: TileKey,
    material: TerrainMaterial,
  ): void {
    const fallback = tileKeyString(sourceKey) !== tileKeyString(displayKey);
    this.geometryPool.updatePatch(
      patch,
      chunk,
      material,
      this.editorState.heightScale,
      displayKey,
      fallback ? sourceKey : undefined,
      this.editorState.flatThresholdM,
      this.quadtree?.isMeshFlat(displayKey) ?? false,
    );
  }

  private syncActiveMeshes(): void {
    if (!this.quadtree) return;
    const changedIds: string[] = [];
    let activations = 0;

    // Activate replacements first, then drop coverage only when the new LOD is shown.
    for (const id of this.quadtree.desiredLeaves) {
      if (this.activeSlots.has(id)) continue;
      if (!this.canActivateDesiredLeaf(id)) continue;
      if (activations >= MAX_ACTIVATIONS_PER_FRAME) break;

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
          heightScale: this.editorState.heightScale,
          planetRadius: this.scenePlanetRadius,
          lod: displayKey.lod,
          maxLod: this.manifest?.maxLod ?? displayKey.lod,
        });
        material.wireframe = this.editorState.showWireframe;
        if (chunk.osmRoadMask) {
          updateTerrainMaterial(material, { roadMask: createMaskTexture(chunk.osmRoadMask) });
        }
        if (chunk.osmWaterMask) {
          updateTerrainMaterial(material, { waterMask: createMaskTexture(chunk.osmWaterMask) });
        }
        this.keyToMaterial.set(id, material);
      }

      // Immediate unstitched paint, then budgeted restitch of self + neighbors.
      const sourceKey = this.quadtree.getSourceKey(displayKey);
      this.attachChunkToPatch(patch, displayKey, chunk, sourceKey, material);
      this.activeSlots.set(id, patch.slot);
      changedIds.push(id);
      activations++;
    }

    for (const id of [...this.activeSlots.keys()]) {
      if (this.quadtree.desiredLeaves.has(id)) continue;
      if (!this.canEvictActiveLeaf(id)) continue;
      this.onTileEvicted(parseTileKeyFromString(id));
      changedIds.push(id);
    }

    this.fallbackGlobe.visible = this.activeSlots.size === 0;

    if (this.meshNeedsStitch) {
      this.meshNeedsStitch = false;
      this.enqueueGeometryRebuilds(this.activeSlots.keys());
    } else if (changedIds.length > 0) {
      this.enqueueDirtyNeighbors(changedIds);
    }
  }

  /** During refine, wait until every in-frustum sibling is loaded before swapping. */
  private canActivateDesiredLeaf(id: string): boolean {
    if (!this.quadtree) return false;
    if (!this.quadtree.getChunk(parseTileKeyFromString(id))) return false;
    const key = parseTileKeyFromString(id);
    if (key.lod <= 0) return true;
    const parentId = tileKeyString({
      face: key.face,
      lod: key.lod - 1,
      x: Math.floor(key.x / 2),
      y: Math.floor(key.y / 2),
    });
    if (!this.activeSlots.has(parentId)) return true;
    const siblings = this.quadtree.getDesiredChildIds(parentId);
    return siblings.every((cid) => this.quadtree!.getChunk(parseTileKeyFromString(cid)) != null);
  }

  /** Keep old coverage until the replacement parent/children are active. */
  private canEvictActiveLeaf(id: string): boolean {
    if (!this.quadtree) return true;
    const desiredKids = this.quadtree.getDesiredChildIds(id);
    if (desiredKids.length > 0) {
      return desiredKids.every((cid) => this.activeSlots.has(cid));
    }
    const key = parseTileKeyFromString(id);
    if (key.lod <= 0) return true;
    const parentId = tileKeyString({
      face: key.face,
      lod: key.lod - 1,
      x: Math.floor(key.x / 2),
      y: Math.floor(key.y / 2),
    });
    if (this.quadtree.desiredLeaves.has(parentId)) {
      return this.activeSlots.has(parentId);
    }
    return true;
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
      disposeTerrainMaterial(mat);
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
      this.quadtree.config.restrictedQuadtree = this.editorState.restrictedQuadtree;

      // Always throttle LOD — orbiting used to hit this every frame and hitch.
      this.lodUpdateAccumMs += performance.now() - this.lastFrameTime;
      if (this.lodUpdateAccumMs >= LOD_UPDATE_MS || this.meshNeedsStitch) {
        this.lodUpdateAccumMs = 0;
        this.quadtree.update(this.camera, this.renderer.domElement.clientHeight);
        this.syncActiveMeshes();
      }
      this.drainGeometryRebuilds();
      this.updateDebugOverlay();
    }

    if (this.editorState.showWireframe !== this.lastWireframe) {
      this.syncActiveMaterials();
    }

    const showDem = this.editorState.showDem;
    for (const slot of this.activeSlots.values()) {
      const patch = this.geometryPool.pool[slot];
      if (patch) patch.mesh.visible = showDem && patch.key !== null;
    }

    this.renderer.info.reset();
    this.renderer.render(this.scene, this.camera);

    const now = performance.now();
    const dt = now - this.lastFrameTime;
    this.lastFrameTime = now;
    this.fpsFrameCount++;
    this.fpsAccumMs += dt;
    this.statusAccumMs += dt;
    if (this.fpsAccumMs >= 500) {
      this.displayedFps = (this.fpsFrameCount / this.fpsAccumMs) * 1000;
      this.fpsFrameCount = 0;
      this.fpsAccumMs = 0;
    }

    // Status DOM updates are relatively expensive; keep ~10 Hz.
    if (this.statusAccumMs >= 100) {
      this.statusAccumMs = 0;
      const status = worldToLatLonAlt(
        {
          x: this.camera.position.x * SCENE_SCALE,
          y: this.camera.position.y * SCENE_SCALE,
          z: this.camera.position.z * SCENE_SCALE,
        },
        this.manifest?.planetRadius,
      );
      const lodStats = this.quadtree?.getLodStats();
      this.onStatusUpdate?.(status.lat, status.lon, status.alt, lodStats, {
        fps: this.displayedFps,
        renderedTriangles: this.renderer.info.render.triangles,
      });
    }
  };

  private updateDebugOverlay(): void {
    if (!this.editorState.showQuadtree) {
      if (this.debugGroup.children.length === 0) return;
      while (this.debugGroup.children.length) {
        const child = this.debugGroup.children[0];
        this.debugGroup.remove(child);
        if (child instanceof THREE.LineSegments) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
      }
      return;
    }

    while (this.debugGroup.children.length) {
      const child = this.debugGroup.children[0];
      this.debugGroup.remove(child);
      if (child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
    if (!this.quadtree || !this.manifest) return;

    const leaves = this.quadtree.getVisibleLeaves();
    const maxLod = this.manifest.maxLod;
    for (const leaf of leaves) {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const edges = new THREE.EdgesGeometry(geo);
      const color = lodLevelColor(leaf.key.lod, maxLod);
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
    disposeTerrainMaterial(this.terrainMaterial);
    for (const mat of this.keyToMaterial.values()) disposeTerrainMaterial(mat);
    this.renderer.dispose();
  }
}

function parseTileKeyFromString(id: string): TileKey {
  const [face, lod, x, y] = id.split('/').map(Number);
  return { face: face as CubeFace, lod, x, y };
}

function meshMaterial(mesh: THREE.Mesh): THREE.Material {
  const material = mesh.material;
  return Array.isArray(material) ? material[0] : material;
}
