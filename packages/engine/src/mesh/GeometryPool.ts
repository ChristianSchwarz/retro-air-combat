import {
  DecodedChunk,
  MESH_GRID_SIZE,
  OSM_MASK_SIZE,
  PATCH_SIZE,
  TileEdge,
  TileKey,
  edgesNeedingSnap,
  faceUvToDirection,
  findAdjacentLeafAlongEdge,
  meshGridSizeForDisplay,
  buildCoastQuery,
  flattenSeaAndCoastHeights,
  isOceanAtUvIndexed,
  isWaterAtUvIndexed,
  prepareCoastlinesForMesh,
  remapCoastPolylines,
  sampleGridUv,
  snapGridUvsToCoasts,
  snapMeshEdgesToNeighbors,
  snapMeshEdgesToWorldLine,
  tileBounds,
  tileKeyString,
  type CoastPolyline,
  type NeighborEdgeInfo,
} from '@retro/shared';
import * as THREE from 'three';
import {
  createHeightTexture,
  createTerrainMaterial,
  disposeTerrainMaterial,
  isTerrainMaterial,
  shadeWithSun,
  type TerrainMaterial,
} from '../shaders/TerrainMaterial.js';
import { COASTLINE_COLOR, elevationBandColor } from '../shaders/elevation-palette.js';

export interface PatchMesh {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  /** Red OSM coastline edge overlay (not face fill). */
  coastLines: THREE.LineSegments | null;
  key: TileKey | null;
  slot: number;
  gridSize: number;
}

export class GeometryPool {
  readonly pool: PatchMesh[];
  planetRadius: number;
  readonly skirtDepth: number;

  constructor(poolSize: number, planetRadius: number, skirtDepth = 500) {
    this.planetRadius = planetRadius;
    this.skirtDepth = skirtDepth;
    this.pool = [];

    for (let i = 0; i < poolSize; i++) {
      const geometry = createPatchGeometry(MESH_GRID_SIZE);
      const material = createTerrainMaterial({ planetRadius });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = true;
      mesh.visible = false;
      this.pool.push({
        mesh,
        geometry,
        coastLines: null,
        key: null,
        slot: i,
        gridSize: MESH_GRID_SIZE,
      });
    }
  }

  acquire(key: TileKey): PatchMesh | null {
    let slot = this.pool.find((p) => p.key === null);
    if (!slot) {
      slot = this.pool.find((p) => p.key !== null);
    }
    if (!slot) return null;
    clearCoastLines(slot);
    slot.key = key;
    slot.mesh.visible = true;
    return slot;
  }

  release(slot: number): void {
    const patch = this.pool[slot];
    if (!patch) return;
    clearCoastLines(patch);
    patch.key = null;
    patch.mesh.visible = false;
  }

  /** Height field for a patch before edge stitching (used to batch same-LOD seams). */
  preparePatchHeights(
    chunk: DecodedChunk,
    displayKey: TileKey,
    sourceKey?: TileKey,
  ): Float32Array {
    if (sourceKey && tileKeyString(sourceKey) !== tileKeyString(displayKey)) {
      return subsampleHeights(chunk, sourceKey, displayKey);
    }
    return chunk.heights.slice();
  }

  updatePatch(
    patch: PatchMesh,
    chunk: DecodedChunk,
    material: THREE.Material,
    heightScale = 1.0,
    displayKey?: TileKey,
    sourceKey?: TileKey,
    flatThresholdM = 500,
    underFlatAncestor = false,
    stitchContext?: {
      leaves: ReadonlySet<string>;
      meshGridSizeById: ReadonlyMap<string, number>;
      heightsById?: ReadonlyMap<string, Float32Array>;
    },
  ): void {
    const key = displayKey ?? chunk.key;
    const id = tileKeyString(key);
    const heights =
      stitchContext?.heightsById?.get(id)?.slice() ??
      (sourceKey && tileKeyString(sourceKey) !== tileKeyString(key)
        ? subsampleHeights(chunk, sourceKey, key)
        : chunk.heights.slice());

    const gridSize = meshGridSizeForDisplay(heights, flatThresholdM, {
      gridSize: PATCH_SIZE,
      chunk,
      underFlatAncestor,
    });

    const bounds = tileBounds(key);
    const useSkirt = key.lod > 2 && key.lod < 4;
    const latticeVerts = gridSize * gridSize;
    const gridBaseDir = new Float32Array(latticeVerts * 3);
    const gridSkirt = new Float32Array(latticeVerts);

    for (let iy = 0; iy < gridSize; iy++) {
      for (let ix = 0; ix < gridSize; ix++) {
        const idx = iy * gridSize + ix;
        const { u, v } = sampleGridUv(bounds, ix, iy, gridSize);
        const dir = faceUvToDirection(key.face, u, v);
        gridBaseDir[idx * 3] = dir.x;
        gridBaseDir[idx * 3 + 1] = dir.y;
        gridBaseDir[idx * 3 + 2] = dir.z;
        const onEdge =
          useSkirt &&
          (ix === 0 || ix === gridSize - 1 || iy === 0 || iy === gridSize - 1);
        gridSkirt[idx] = onEdge ? 1 : 0;
      }
    }

    if (stitchContext) {
      const edges = edgesNeedingSnap(key, gridSize, stitchContext.leaves, stitchContext.meshGridSizeById);
      const neighborByEdge = new Map<TileEdge, NeighborEdgeInfo>();
      for (const edge of edges) {
        const neighborId = findAdjacentLeafAlongEdge(key, edge, stitchContext.leaves);
        if (!neighborId) continue;
        const neighborHeights = stitchContext.heightsById?.get(neighborId);
        if (!neighborHeights) continue;
        const [face, lod, x, y] = neighborId.split('/').map(Number);
        neighborByEdge.set(edge, {
          key: { face: face as TileKey['face'], lod, x, y },
          heights: neighborHeights,
          gridSize: stitchContext.meshGridSizeById.get(neighborId) ?? MESH_GRID_SIZE,
        });
      }

      const fallbackEdges = new Set<TileEdge>();
      for (const edge of edges) {
        if (!neighborByEdge.has(edge)) fallbackEdges.add(edge);
      }

      if (neighborByEdge.size > 0) {
        snapMeshEdgesToNeighbors(
          heights,
          PATCH_SIZE,
          gridBaseDir,
          gridSize,
          key,
          edges,
          neighborByEdge,
          this.planetRadius,
          heightScale,
        );
      }

      if (fallbackEdges.size > 0) {
        snapMeshEdgesToWorldLine(
          heights,
          PATCH_SIZE,
          gridBaseDir,
          gridSize,
          fallbackEdges,
          key,
          this.planetRadius,
          heightScale,
        );
      }
    }

    const coasts = resolveCoastPolylines(chunk, key, sourceKey);
    let coastOpt:
      | {
          coasts: CoastPolyline[];
          gridUvs: Float32Array;
          snapped: Uint8Array;
          waterMask: Uint8Array | null;
        }
      | undefined;
    // GPU displaces from heightMap — flatten sea/coast DEM so shores aren't bumpy.
    let meshHeights = heights;
    if (coasts.length > 0) {
      meshHeights = flattenSeaAndCoastHeights(heights, PATCH_SIZE, coasts);
      const snap = snapGridUvsToCoasts(gridSize, coasts);
      applySnappedUvsToBaseDir(gridBaseDir, snap.uvs, gridSize, key, bounds);
      coastOpt = {
        coasts,
        gridUvs: snap.uvs,
        snapped: snap.snapped,
        waterMask: chunk.osmWaterMask,
      };
    }

    ensurePatchGeometry(patch, gridSize);
    fillFlatShadedGeometry(
      patch.geometry,
      gridBaseDir,
      gridSkirt,
      meshHeights,
      gridSize,
      PATCH_SIZE,
      this.planetRadius,
      heightScale,
      coastOpt,
    );
    if (coastOpt) {
      syncCoastLineOverlayFromMesh(
        patch,
        coastOpt.gridUvs,
        coastOpt.snapped,
        gridSize,
        key,
        this.planetRadius,
      );
    } else {
      clearCoastLines(patch);
    }

    if (isTerrainMaterial(material)) {
      uploadHeightTexture(material, meshHeights, PATCH_SIZE);
      material.uniforms.planetRadius.value = this.planetRadius;
      material.uniforms.heightScale.value = heightScale;
      material.uniforms.skirtDepth.value = useSkirt ? this.skirtDepth : 0;
    }

    setPatchBoundingSphere(
      patch.geometry,
      gridBaseDir,
      meshHeights,
      gridSize,
      PATCH_SIZE,
      this.planetRadius,
      heightScale,
    );
    patch.mesh.material = material;
    patch.mesh.renderOrder = key.lod;
    patch.mesh.visible = true;
  }

  dispose(): void {
    for (const patch of this.pool) {
      clearCoastLines(patch);
      patch.geometry.dispose();
      const mat = patch.mesh.material;
      const single = Array.isArray(mat) ? mat[0] : mat;
      if (isTerrainMaterial(single)) {
        disposeTerrainMaterial(single);
      } else if (single instanceof THREE.Material) {
        single.dispose();
      }
    }
  }
}

function resolveCoastPolylines(
  chunk: DecodedChunk,
  displayKey: TileKey,
  sourceKey?: TileKey,
): CoastPolyline[] {
  const raw = chunk.coastPolylines ?? [];
  if (raw.length === 0) return [];
  const src = sourceKey ?? chunk.key;
  const remapped =
    tileKeyString(src) === tileKeyString(displayKey)
      ? raw
      : remapCoastPolylines(raw, src, displayKey);
  // Drop water rings (mask handles inland water) and hard-cap segment count.
  return prepareCoastlinesForMesh(remapped);
}

function clearCoastLines(patch: PatchMesh): void {
  if (!patch.coastLines) return;
  patch.mesh.remove(patch.coastLines);
  patch.coastLines.geometry.dispose();
  (patch.coastLines.material as THREE.Material).dispose();
  patch.coastLines = null;
}

/**
 * Red coastline edges = lattice edges whose both endpoints snapped onto the
 * coast vectors, so the overlay is exactly the connected terrain mesh shore.
 */
function syncCoastLineOverlayFromMesh(
  patch: PatchMesh,
  gridUvs: Float32Array,
  snapped: Uint8Array,
  gridSize: number,
  key: TileKey,
  planetRadiusKm: number,
): void {
  clearCoastLines(patch);
  const bounds = tileBounds(key);
  const du = bounds.uMax - bounds.uMin;
  const dv = bounds.vMax - bounds.vMin;
  // Slight lift (~2 m) to reduce z-fight with the flat sea mesh.
  const r = planetRadiusKm + 0.002;
  const positions: number[] = [];

  const pushEdge = (i0: number, i1: number): void => {
    if (!snapped[i0] || !snapped[i1]) return;
    const u0 = gridUvs[i0 * 2];
    const v0 = gridUvs[i0 * 2 + 1];
    const u1 = gridUvs[i1 * 2];
    const v1 = gridUvs[i1 * 2 + 1];
    const d0 = faceUvToDirection(key.face, bounds.uMin + u0 * du, bounds.vMin + v0 * dv);
    const d1 = faceUvToDirection(key.face, bounds.uMin + u1 * du, bounds.vMin + v1 * dv);
    positions.push(d0.x * r, d0.y * r, d0.z * r, d1.x * r, d1.y * r, d1.z * r);
  };

  for (let iy = 0; iy < gridSize; iy++) {
    for (let ix = 0; ix < gridSize - 1; ix++) {
      const i0 = iy * gridSize + ix;
      pushEdge(i0, i0 + 1);
    }
  }
  for (let iy = 0; iy < gridSize - 1; iy++) {
    for (let ix = 0; ix < gridSize; ix++) {
      const i0 = iy * gridSize + ix;
      pushEdge(i0, i0 + gridSize);
    }
  }
  if (positions.length < 6) return;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const material = new THREE.LineBasicMaterial({
    color: COASTLINE_COLOR,
    depthTest: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.frustumCulled = false;
  lines.renderOrder = key.lod + 1;
  patch.mesh.add(lines);
  patch.coastLines = lines;
}

function ensurePatchGeometry(patch: PatchMesh, gridSize: number, vertCount?: number): void {
  const cells = Math.max(1, gridSize - 1);
  const needed = vertCount ?? cells * cells * 6;
  const hasFlatLayout =
    patch.geometry.getAttribute('faceColor') != null && patch.geometry.getIndex() == null;
  const current = patch.geometry.getAttribute('baseDir')?.count ?? 0;
  if (patch.gridSize === gridSize && hasFlatLayout && current === needed) return;
  patch.geometry.dispose();
  patch.geometry = createPatchGeometry(gridSize, needed);
  patch.mesh.geometry = patch.geometry;
  patch.gridSize = gridSize;
}

function createPatchGeometry(gridSize: number, vertCount?: number): THREE.BufferGeometry {
  const cells = Math.max(1, gridSize - 1);
  // Non-indexed: default 2 tris × 3 verts per cell so each face can own a solid color.
  const count = vertCount ?? cells * cells * 6;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('baseDir', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('skirt', new THREE.BufferAttribute(new Float32Array(count), 1));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  geometry.setAttribute('faceColor', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  return geometry;
}

/** Rewrite baseDir from coast-snapped tile UVs so the mesh meets the vectors. */
function applySnappedUvsToBaseDir(
  gridBaseDir: Float32Array,
  gridUvs: Float32Array,
  gridSize: number,
  key: TileKey,
  bounds: ReturnType<typeof tileBounds>,
): void {
  const du = bounds.uMax - bounds.uMin;
  const dv = bounds.vMax - bounds.vMin;
  for (let iy = 0; iy < gridSize; iy++) {
    for (let ix = 0; ix < gridSize; ix++) {
      const idx = iy * gridSize + ix;
      const u = gridUvs[idx * 2];
      const v = gridUvs[idx * 2 + 1];
      const dir = faceUvToDirection(key.face, bounds.uMin + u * du, bounds.vMin + v * dv);
      gridBaseDir[idx * 3] = dir.x;
      gridBaseDir[idx * 3 + 1] = dir.y;
      gridBaseDir[idx * 3 + 2] = dir.z;
    }
  }
}

/**
 * Expand the grid into non-indexed triangles with identical faceColor on all 3 verts
 * (true flat fill + face sun, no interpolated color transitions).
 * Optional coast snap uses lattice topology with verts pulled onto shorelines.
 */
function fillFlatShadedGeometry(
  geometry: THREE.BufferGeometry,
  gridBaseDir: Float32Array,
  gridSkirt: Float32Array,
  heights: Float32Array,
  gridSize: number,
  heightSize: number,
  planetRadiusKm: number,
  heightScale: number,
  coastOpt?: {
    coasts: CoastPolyline[];
    gridUvs: Float32Array;
    snapped: Uint8Array;
    waterMask: Uint8Array | null;
  },
): void {
  const baseDir = geometry.getAttribute('baseDir') as THREE.BufferAttribute;
  const skirt = geometry.getAttribute('skirt') as THREE.BufferAttribute;
  const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
  const faceColor = geometry.getAttribute('faceColor') as THREE.BufferAttribute;
  const gLast = Math.max(1, gridSize - 1);
  const hLast = heightSize - 1;
  const tmpN = new THREE.Vector3();
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();
  const gridUvs = coastOpt?.gridUvs;
  const snapped = coastOpt?.snapped;
  const coastIndex = coastOpt ? buildCoastQuery(coastOpt.coasts) : null;
  const waterMask = coastOpt?.waterMask ?? null;
  let o = 0;

  const uvAt = (ix: number, iy: number): { u: number; v: number } => {
    if (gridUvs) {
      const i = (iy * gridSize + ix) * 2;
      return { u: gridUvs[i], v: gridUvs[i + 1] };
    }
    return { u: ix / gLast, v: iy / gLast };
  };

  const heightAt = (ix: number, iy: number): number => {
    // Ocean / snapped coastline at sea level; inland water keeps DEM height.
    if (snapped && snapped[iy * gridSize + ix]) return 0;
    const { u, v } = uvAt(ix, iy);
    if (coastIndex && isOceanAtUvIndexed(u, v, coastIndex)) return 0;
    if (gridUvs) {
      return sampleHeightBilinear(heights, heightSize, u * hLast, v * hLast) * heightScale;
    }
    const tx = Math.round((ix / gLast) * hLast);
    const ty = Math.round((iy / gLast) * hLast);
    return heights[ty * heightSize + tx] * heightScale;
  };

  const worldAt = (ix: number, iy: number, out: THREE.Vector3): void => {
    const idx = iy * gridSize + ix;
    const hM = heightAt(ix, iy);
    const r = planetRadiusKm + hM / 1000;
    out.set(gridBaseDir[idx * 3] * r, gridBaseDir[idx * 3 + 1] * r, gridBaseDir[idx * 3 + 2] * r);
  };

  const writeVert = (ix: number, iy: number, cr: number, cg: number, cb: number): void => {
    const idx = iy * gridSize + ix;
    const { u, v } = uvAt(ix, iy);
    baseDir.setXYZ(o, gridBaseDir[idx * 3], gridBaseDir[idx * 3 + 1], gridBaseDir[idx * 3 + 2]);
    skirt.setX(o, gridSkirt[idx]);
    uv.setXY(o, u, v);
    faceColor.setXYZ(o, cr, cg, cb);
    o++;
  };

  const emitTri = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
    worldAt(ax, ay, tmpA);
    worldAt(bx, by, tmpB);
    worldAt(cx, cy, tmpC);
    const e1x = tmpB.x - tmpA.x;
    const e1y = tmpB.y - tmpA.y;
    const e1z = tmpB.z - tmpA.z;
    const e2x = tmpC.x - tmpA.x;
    const e2y = tmpC.y - tmpA.y;
    const e2z = tmpC.z - tmpA.z;
    tmpN.set(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    // Face outward (away from planet center).
    const cxw = (tmpA.x + tmpB.x + tmpC.x) / 3;
    const cyw = (tmpA.y + tmpB.y + tmpC.y) / 3;
    const czw = (tmpA.z + tmpB.z + tmpC.z) / 3;
    if (tmpN.x * cxw + tmpN.y * cyw + tmpN.z * czw < 0) tmpN.negate();

    let faceH = (heightAt(ax, ay) + heightAt(bx, by) + heightAt(cx, cy)) / 3;
    let albedo = elevationBandColor(faceH);
    if (coastOpt && coastIndex) {
      const au = uvAt(ax, ay);
      const bu = uvAt(bx, by);
      const cu = uvAt(cx, cy);
      if (
        isWaterAtUvIndexed(
          (au.u + bu.u + cu.u) / 3,
          (au.v + bu.v + cu.v) / 3,
          coastIndex,
          waterMask,
          OSM_MASK_SIZE,
        )
      ) {
        // Ocean / inland water fill — coastline itself is a separate red line overlay.
        albedo = elevationBandColor(0);
      }
    }
    const lit = shadeWithSun(albedo, tmpN);
    writeVert(ax, ay, lit.r, lit.g, lit.b);
    writeVert(bx, by, lit.r, lit.g, lit.b);
    writeVert(cx, cy, lit.r, lit.g, lit.b);
  };

  const cells = gridSize - 1;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      // CCW from outside.
      emitTri(x, y, x + 1, y, x, y + 1);
      emitTri(x + 1, y, x + 1, y + 1, x, y + 1);
    }
  }

  geometry.setDrawRange(0, o);
  baseDir.needsUpdate = true;
  skirt.needsUpdate = true;
  uv.needsUpdate = true;
  faceColor.needsUpdate = true;
  geometry.computeBoundingSphere();
}

function subsampleHeights(
  chunk: DecodedChunk,
  sourceKey: TileKey,
  displayKey: TileKey,
): Float32Array {
  const srcBounds = tileBounds(sourceKey);
  const dstBounds = tileBounds(displayKey);
  const out = new Float32Array(PATCH_SIZE * PATCH_SIZE);

  for (let iy = 0; iy < PATCH_SIZE; iy++) {
    for (let ix = 0; ix < PATCH_SIZE; ix++) {
      const { u, v } = sampleGridUv(dstBounds, ix, iy, PATCH_SIZE);
      const su = (u - srcBounds.uMin) / (srcBounds.uMax - srcBounds.uMin);
      const sv = (v - srcBounds.vMin) / (srcBounds.vMax - srcBounds.vMin);
      out[iy * PATCH_SIZE + ix] = sampleHeightBilinear(
        chunk.heights,
        PATCH_SIZE,
        su * (PATCH_SIZE - 1),
        sv * (PATCH_SIZE - 1),
      );
    }
  }
  return out;
}

export function createMaskTexture(mask: Uint8Array | null, size = OSM_MASK_SIZE): THREE.DataTexture {
  const data = mask ?? new Uint8Array(size * size);
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.needsUpdate = true;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Rewrite height DataTexture in place when size matches (avoids GPU alloc churn). */
function uploadHeightTexture(
  material: TerrainMaterial,
  heights: Float32Array,
  size: number,
): void {
  const prev = material.uniforms.heightMap.value as THREE.DataTexture | null;
  const data = prev?.image?.data as Float32Array | undefined;
  if (prev && prev.image?.width === size && prev.image?.height === size && data?.length === heights.length) {
    data.set(heights);
    prev.needsUpdate = true;
    return;
  }
  prev?.dispose();
  material.uniforms.heightMap.value = createHeightTexture(heights, size);
}

/**
 * Frustum bounds for GPU-displaced patches. `position` is unused (all zeros);
 * world points are baseDir * (planetRadius + heightKm).
 */
function setPatchBoundingSphere(
  geometry: THREE.BufferGeometry,
  baseDir: Float32Array,
  heights: Float32Array,
  gridSize: number,
  heightSize: number,
  planetRadiusKm: number,
  heightScale: number,
): void {
  const gLast = Math.max(1, gridSize - 1);
  const hLast = heightSize - 1;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let iy = 0; iy < gridSize; iy++) {
    for (let ix = 0; ix < gridSize; ix++) {
      const idx = iy * gridSize + ix;
      const tx = Math.round((ix / gLast) * hLast);
      const ty = Math.round((iy / gLast) * hLast);
      const hM = heights[ty * heightSize + tx] * heightScale;
      const r = planetRadiusKm + hM / 1000;
      const x = baseDir[idx * 3] * r;
      const y = baseDir[idx * 3 + 1] * r;
      const z = baseDir[idx * 3 + 2] * r;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const sphere = geometry.boundingSphere ?? new THREE.Sphere();
  sphere.center.set(cx, cy, cz);
  // AABB half-diagonal + pad for skirts / grazing frustum tests.
  sphere.radius = Math.hypot(maxX - cx, maxY - cy, maxZ - cz) * 1.05 + 0.5;
  geometry.boundingSphere = sphere;
}

function sampleHeightBilinear(
  heights: Float32Array,
  gridSize: number,
  fx: number,
  fy: number,
): number {
  const x = Math.max(0, Math.min(gridSize - 1, fx));
  const y = Math.max(0, Math.min(gridSize - 1, fy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, gridSize - 1);
  const y1 = Math.min(y0 + 1, gridSize - 1);
  const tx = x - x0;
  const ty = y - y0;
  const h00 = heights[y0 * gridSize + x0];
  const h10 = heights[y0 * gridSize + x1];
  const h01 = heights[y1 * gridSize + x0];
  const h11 = heights[y1 * gridSize + x1];
  return (
    h00 * (1 - tx) * (1 - ty) +
    h10 * tx * (1 - ty) +
    h01 * (1 - tx) * ty +
    h11 * tx * ty
  );
}
