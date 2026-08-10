import {
  CacheManifest,
  CubeFace,
  DecodedChunk,
  PATCH_SIZE,
  RegionBounds,
  TileKey,
  childTileKey,
  decodeChunk,
  enforceRestrictedQuadtree,
  faceUvToWorld,
  geometricErrorForLod,
  isChunkFlat,
  isUnderFlatAncestor,
  regionSpanDegrees,
  sampleGridUv,
  tileBounds,
  tileIntersectsRegion,
  tileKeyString,
  tilePath,
} from '@retro/shared';
import * as THREE from 'three';

/** Scene units are km; scale pixel threshold so LOD reacts when orbiting a planet. */
const SCREEN_PIXEL_SCALE = 240;
/** Coarsen only below this fraction of the refine threshold (hysteresis deadband). */
const COARSEN_SSE_FACTOR = 0.65;
/** Max regional root tiles per face before we stop refining the start LOD. */
const MAX_REGIONAL_ROOT_TILES = 16;

export interface LodConfig {
  sseThreshold: number;
  maxLoadedTiles: number;
  planetRadius: number;
  skirtDepth: number;
  cacheBaseUrl: string;
  fallbackCacheBaseUrl?: string;
  regionBounds?: RegionBounds;
  /** Merge flat tiles into coarser LOD instead of splitting. */
  flatCompression: boolean;
  /** Max planar deviation (m) to treat a tile as flat. */
  flatThresholdM: number;
  /** Enforce 2:1 LOD balance between adjacent leaves (prevents T-junctions). */
  restrictedQuadtree: boolean;
}

export interface QuadtreeNode {
  key: TileKey;
  bounds: THREE.Sphere;
  center: THREE.Vector3;
  geometricError: number;
  children: QuadtreeNode[] | null;
  loaded: boolean;
  meshSlot: number | null;
}

export class QuadtreeManager {
  readonly roots: QuadtreeNode[];
  readonly config: LodConfig;
  readonly manifest: CacheManifest;
  readonly desiredLeaves = new Set<string>();
  readonly loadedChunks = new Map<string, DecodedChunk>();
  readonly loading = new Map<string, AbortController>();
  readonly pendingQueue: TileKey[] = [];
  readonly flatTiles = new Set<string>();
  /** Tiles confirmed non-planar; may split without keeping parent chunk resident. */
  private readonly mustSplitTiles = new Set<string>();
  /** Previous frame desired leaves — drives refine/coarsen hysteresis. */
  private previousLeaves = new Set<string>();
  private lastFlatThreshold = NaN;
  private lastFlatCompression = false;
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly _toCamera = new THREE.Vector3();
  private readonly _toNode = new THREE.Vector3();

  onTileLoaded?: (displayKey: TileKey, chunk: DecodedChunk, sourceKey: TileKey) => void;
  onTileEvicted?: (key: TileKey) => void;

  constructor(manifest: CacheManifest, config: Partial<LodConfig> = {}) {
    this.manifest = manifest;
    this.config = {
      sseThreshold: config.sseThreshold ?? 4.0,
      maxLoadedTiles: config.maxLoadedTiles ?? 512,
      planetRadius: config.planetRadius ?? manifest.planetRadius,
      skirtDepth: config.skirtDepth ?? 500,
      cacheBaseUrl: config.cacheBaseUrl ?? '/cache',
      fallbackCacheBaseUrl: config.fallbackCacheBaseUrl,
      regionBounds: config.regionBounds ?? manifest.bounds,
      flatCompression: config.flatCompression ?? true,
      flatThresholdM: config.flatThresholdM ?? 35,
      restrictedQuadtree: config.restrictedQuadtree ?? true,
    };

    this.roots =
      manifest.coverage === 'regional' && this.config.regionBounds
        ? this.buildRegionalRoots(manifest.faces, this.config.regionBounds, manifest.maxLod)
        : manifest.faces.map((face) => this.createNode({ face, lod: 0, x: 0, y: 0 }));
  }

  /** Start regional traversal near the import bbox instead of the full cube face. */
  private buildRegionalRoots(
    faces: CubeFace[],
    bounds: RegionBounds,
    maxLod: number,
  ): QuadtreeNode[] {
    const roots: QuadtreeNode[] = [];

    for (const face of faces) {
      // Pick the finest LOD that still has a small root set (≤16). Breaking on the first
      // match incorrectly kept LOD 0 (count=1) and flat-compression then never split into
      // island/mountain detail under an all-ocean coarse parent.
      let startLod = 0;
      for (let lod = 0; lod <= maxLod; lod++) {
        const n = 1 << lod;
        let count = 0;
        for (let x = 0; x < n; x++) {
          for (let y = 0; y < n; y++) {
            if (tileIntersectsRegion({ face, lod, x, y }, bounds)) count++;
          }
        }
        if (count === 0) continue;
        if (count <= MAX_REGIONAL_ROOT_TILES) {
          startLod = lod;
          continue;
        }
        break;
      }

      const n = 1 << startLod;
      for (let x = 0; x < n; x++) {
        for (let y = 0; y < n; y++) {
          const key: TileKey = { face, lod: startLod, x, y };
          if (tileIntersectsRegion(key, bounds)) {
            roots.push(this.createNode(key));
          }
        }
      }
    }

    return roots;
  }

  /**
   * Coarse regional tiles mostly sample ocean fill outside the DEM and look flat even when
   * the import bbox has real relief at finer LODs — force refinement past those parents.
   */
  private mustRefinePastFlat(key: TileKey): boolean {
    if (this.manifest.coverage !== 'regional' || !this.config.regionBounds) return false;
    const regionSpan = regionSpanDegrees(this.config.regionBounds);
    const tileSpanApproxDeg = 90 / (1 << key.lod);
    return tileSpanApproxDeg > Math.max(regionSpan * 2, 0.5);
  }

  update(camera: THREE.Camera, viewportHeight: number): void {
    const prevThreshold = this.lastFlatThreshold;
    const prevCompression = this.lastFlatCompression;

    if (
      this.config.flatCompression !== prevCompression ||
      (this.config.flatCompression && this.config.flatThresholdM !== prevThreshold)
    ) {
      this.flatTiles.clear();
      this.mustSplitTiles.clear();
    }
    this.lastFlatCompression = this.config.flatCompression;
    this.lastFlatThreshold = this.config.flatThresholdM;

    this.desiredLeaves.clear();

    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);

    for (const root of this.roots) {
      this.traverse(root, camera, viewportHeight, this.frustum);
    }

    if (this.config.restrictedQuadtree) {
      enforceRestrictedQuadtree(this.desiredLeaves, this.manifest.maxLod);
    }

    this.syncLoading();
    this.evictStale();
    this.previousLeaves = new Set(this.desiredLeaves);
  }

  /** Screen-space-error LOD stats for the current frame. */
  getLodStats(): { count: number; minLod: number; maxLod: number; flatMerged: number } {
    let minLod = Infinity;
    let maxLod = -Infinity;
    for (const id of this.desiredLeaves) {
      const lod = parseTileKey(id).lod;
      minLod = Math.min(minLod, lod);
      maxLod = Math.max(maxLod, lod);
    }
    if (this.desiredLeaves.size === 0) {
      return { count: 0, minLod: 0, maxLod: 0, flatMerged: this.flatTiles.size };
    }
    return { count: this.desiredLeaves.size, minLod, maxLod, flatMerged: this.flatTiles.size };
  }

  getVisibleLeaves(): QuadtreeNode[] {
    const leaves: QuadtreeNode[] = [];
    for (const root of this.roots) {
      this.collectLeaves(root, leaves);
    }
    return leaves;
  }

  private createNode(key: TileKey): QuadtreeNode {
    const bounds = tileBounds(key);
    const u = (bounds.uMin + bounds.uMax) * 0.5;
    const v = (bounds.vMin + bounds.vMax) * 0.5;
    const centerWorld = faceUvToWorld(key.face, u, v, 0, this.config.planetRadius);
    const center = new THREE.Vector3(centerWorld.x, centerWorld.y, centerWorld.z);
    const angularHalf = (Math.PI * 0.5) / (1 << key.lod);
    const radius = this.config.planetRadius * Math.sin(angularHalf) * 0.95;

    return {
      key,
      bounds: new THREE.Sphere(center, radius),
      center,
      geometricError: geometricErrorForLod(key.lod, this.config.planetRadius),
      children: null,
      loaded: false,
      meshSlot: null,
    };
  }

  private traverse(
    node: QuadtreeNode,
    camera: THREE.Camera,
    viewportHeight: number,
    frustum: THREE.Frustum,
  ): void {
    if (!frustum.intersectsSphere(node.bounds)) return;
    if (this.horizonCull(node, camera)) return;

    if (
      this.manifest.coverage === 'regional' &&
      this.config.regionBounds &&
      !tileIntersectsRegion(node.key, this.config.regionBounds) &&
      node.key.lod > 0
    ) {
      return;
    }

    const distance = Math.max(camera.position.distanceTo(node.center), 0.5);
    const fovRad = (camera as THREE.PerspectiveCamera).fov * (Math.PI / 180);
    const pixelsPerKm = viewportHeight / (2 * Math.tan(fovRad / 2));
    const tileWidthKm = (Math.PI * 0.5 * this.config.planetRadius) / (1 << node.key.lod);
    const screenSizePx = (tileWidthKm / distance) * pixelsPerKm;
    const refineThresholdPx = this.config.sseThreshold * SCREEN_PIXEL_SCALE;
    // Leaves need a higher screen size to refine; split nodes need to shrink further to coarsen.
    const id = tileKeyString(node.key);
    const splitThresholdPx = this.previousLeaves.has(id)
      ? refineThresholdPx
      : refineThresholdPx * COARSEN_SSE_FACTOR;

    const canSplit = node.key.lod < this.manifest.maxLod;

    if (canSplit && screenSizePx > splitThresholdPx) {
      if (this.config.flatCompression && this.shouldStayAtLod(node.key)) {
        this.desiredLeaves.add(id);
        return;
      }

      if (
        this.config.flatCompression &&
        !this.loadedChunks.has(id) &&
        !this.mustSplitTiles.has(id) &&
        !this.mustRefinePastFlat(node.key)
      ) {
        this.desiredLeaves.add(id);
        return;
      }

      if (!node.children) {
        node.children = [
          this.createNode(childTileKey(node.key, 0, 0)),
          this.createNode(childTileKey(node.key, 1, 0)),
          this.createNode(childTileKey(node.key, 0, 1)),
          this.createNode(childTileKey(node.key, 1, 1)),
        ];
      }
      for (const child of node.children) {
        this.traverse(child, camera, viewportHeight, frustum);
      }
    } else {
      this.desiredLeaves.add(id);
    }
  }

  /** True when we know this tile should not split further (flat or under a flat ancestor). */
  private shouldStayAtLod(key: TileKey): boolean {
    if (this.mustRefinePastFlat(key)) return false;

    const id = tileKeyString(key);
    if (isUnderFlatAncestor(key, this.flatTiles)) {
      this.flatTiles.add(id);
      return true;
    }

    if (this.flatTiles.has(id)) {
      return true;
    }

    const chunk = this.loadedChunks.get(id);
    if (!chunk) return false;

    const flat = isChunkFlat(chunk, this.config.flatThresholdM);

    if (flat) {
      this.flatTiles.add(id);
      return true;
    }
    this.mustSplitTiles.add(id);
    return false;
  }

  private horizonCull(node: QuadtreeNode, camera: THREE.Camera): boolean {
    this._toCamera.copy(camera.position).normalize();
    this._toNode.copy(node.center).normalize();
    return this._toCamera.dot(this._toNode) < -0.05;
  }

  private collectLeaves(node: QuadtreeNode, out: QuadtreeNode[]): void {
    const id = tileKeyString(node.key);
    if (this.desiredLeaves.has(id)) {
      out.push(node);
      return;
    }
    if (node.children) {
      for (const child of node.children) {
        this.collectLeaves(child, out);
      }
    }
  }

  private syncLoading(): void {
    for (const id of this.desiredLeaves) {
      if (this.loadedChunks.has(id) || this.loading.has(id)) continue;
      const key = parseTileKey(id);
      this.pendingQueue.push(key);
    }

    while (
      this.pendingQueue.length > 0 &&
      this.loadedChunks.size + this.loading.size < this.config.maxLoadedTiles
    ) {
      const key = this.pendingQueue.shift()!;
      const id = tileKeyString(key);
      if (this.loadedChunks.has(id) || this.loading.has(id)) continue;
      if (!this.desiredLeaves.has(id)) continue;
      this.fetchTile(key);
    }
  }

  private async fetchTile(key: TileKey): Promise<void> {
    const requestedId = tileKeyString(key);
    const controller = new AbortController();
    this.loading.set(requestedId, controller);

    try {
      let resolvedKey = key;
      let buffer: ArrayBuffer | null = null;

      while (resolvedKey.lod >= 0) {
        for (const base of [this.config.cacheBaseUrl, this.config.fallbackCacheBaseUrl]) {
          if (!base) continue;
          const url = `${base}/${tilePath('', resolvedKey).replace(/^\//, '')}`;
          const response = await fetch(url, { signal: controller.signal });
          if (response.ok) {
            buffer = await response.arrayBuffer();
            break;
          }
        }
        if (buffer) break;
        if (resolvedKey.lod === 0) break;
        resolvedKey = parentTileKey(resolvedKey);
      }

      if (!buffer) throw new Error('Tile not found');

      const chunk = decodeChunk(buffer);
      const loadedId = tileKeyString(resolvedKey);
      if (!this.desiredLeaves.has(requestedId)) return;

      this.loadedChunks.set(loadedId, chunk);
      if (loadedId !== requestedId) {
        this.loadedChunks.set(requestedId, chunk);
      }
      if (isChunkFlat(chunk, this.config.flatThresholdM)) {
        this.flatTiles.add(loadedId);
        if (loadedId !== requestedId) {
          this.flatTiles.add(requestedId);
        }
      }
      this.onTileLoaded?.(parseTileKey(requestedId), chunk, resolvedKey);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.warn(`Failed to load tile ${requestedId}:`, err);
      }
    } finally {
      this.loading.delete(requestedId);
    }
  }

  private evictStale(): void {
    for (const id of [...this.loadedChunks.keys()]) {
      if (this.desiredLeaves.has(id)) continue;
      if (this.shouldRetainForTransition(id)) continue;
      // Drop chunk data only — mesh removal is owned by PlanetViewer.syncActiveMeshes so
      // parent↔children swaps can stay atomic (no residency hole between evict and attach).
      this.loadedChunks.delete(id);
    }
  }

  /**
   * Keep parent/children chunks resident across LOD swaps so the viewer can hold the old
   * mesh until the replacement LOD is fully loaded (avoids residency holes / flicker).
   */
  private shouldRetainForTransition(id: string): boolean {
    const key = parseTileKey(id);
    const desiredKids = this.desiredChildIds(key);
    if (desiredKids.length > 0) {
      return !desiredKids.every((cid) => this.loadedChunks.has(cid));
    }
    if (key.lod <= 0) return false;
    const parentId = tileKeyString(parentTileKey(key));
    if (this.desiredLeaves.has(parentId) && !this.loadedChunks.has(parentId)) {
      return true;
    }
    return false;
  }

  private desiredChildIds(parent: TileKey): string[] {
    const out: string[] = [];
    for (const cx of [0, 1] as const) {
      for (const cy of [0, 1] as const) {
        const cid = tileKeyString(childTileKey(parent, cx, cy));
        if (this.desiredLeaves.has(cid)) out.push(cid);
      }
    }
    return out;
  }

  /** Desired direct children of a parent that still need to be shown (for mesh swap gating). */
  getDesiredChildIds(parentId: string): string[] {
    return this.desiredChildIds(parseTileKey(parentId));
  }

  getChunk(key: TileKey): DecodedChunk | undefined {
    return this.loadedChunks.get(tileKeyString(key));
  }

  /** True when mesh decimation should treat this tile as planar. */
  isMeshFlat(key: TileKey): boolean {
    const id = tileKeyString(key);
    if (this.flatTiles.has(id)) return true;
    return isUnderFlatAncestor(key, this.flatTiles);
  }

  /** Source tile key when display key was resolved via parent fallback. */
  getSourceKey(key: TileKey): TileKey {
    const id = tileKeyString(key);
    const chunk = this.loadedChunks.get(id);
    if (!chunk) return key;
    const sourceId = tileKeyString(chunk.key);
    return sourceId === id ? key : chunk.key;
  }
}

function parseTileKey(id: string): TileKey {
  const [face, lod, x, y] = id.split('/').map(Number);
  return { face: face as CubeFace, lod, x, y };
}

function parentTileKey(key: TileKey): TileKey {
  return {
    face: key.face,
    lod: key.lod - 1,
    x: Math.floor(key.x / 2),
    y: Math.floor(key.y / 2),
  };
}

export { tileKeyString, tileBounds, sampleGridUv, faceUvToWorld, PATCH_SIZE };
