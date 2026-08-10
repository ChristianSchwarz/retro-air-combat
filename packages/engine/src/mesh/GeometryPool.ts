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
  sampleGridUv,
  snapMeshEdgesToNeighbors,
  snapMeshEdgesToWorldLine,
  tileBounds,
  tileKeyString,
  type NeighborEdgeInfo,
} from '@retro/shared';
import * as THREE from 'three';
import {
  createHeightTexture,
  createTerrainMaterial,
  disposeTerrainMaterial,
  isTerrainMaterial,
  type TerrainMaterial,
} from '../shaders/TerrainMaterial.js';

export interface PatchMesh {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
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
      this.pool.push({ mesh, geometry, key: null, slot: i, gridSize: MESH_GRID_SIZE });
    }
  }

  acquire(key: TileKey): PatchMesh | null {
    let slot = this.pool.find((p) => p.key === null);
    if (!slot) {
      slot = this.pool.find((p) => p.key !== null);
    }
    if (!slot) return null;
    slot.key = key;
    slot.mesh.visible = true;
    return slot;
  }

  release(slot: number): void {
    const patch = this.pool[slot];
    if (!patch) return;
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
    ensurePatchGeometry(patch, gridSize);

    const bounds = tileBounds(key);
    const baseDir = patch.geometry.getAttribute('baseDir') as THREE.BufferAttribute;
    const skirt = patch.geometry.getAttribute('skirt') as THREE.BufferAttribute;
    const useSkirt = key.lod > 2 && key.lod < 4;

    for (let iy = 0; iy < gridSize; iy++) {
      for (let ix = 0; ix < gridSize; ix++) {
        const idx = iy * gridSize + ix;
        const { u, v } = sampleGridUv(bounds, ix, iy, gridSize);
        const dir = faceUvToDirection(key.face, u, v);
        baseDir.setXYZ(idx, dir.x, dir.y, dir.z);
        const onEdge =
          useSkirt &&
          (ix === 0 || ix === gridSize - 1 || iy === 0 || iy === gridSize - 1);
        skirt.setX(idx, onEdge ? 1 : 0);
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
          baseDir.array as Float32Array,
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
          baseDir.array as Float32Array,
          gridSize,
          fallbackEdges,
          key,
          this.planetRadius,
          heightScale,
        );
      }
    }
    baseDir.needsUpdate = true;
    skirt.needsUpdate = true;

    if (isTerrainMaterial(material)) {
      uploadHeightTexture(material, heights, PATCH_SIZE);
      material.uniforms.planetRadius.value = this.planetRadius;
      material.uniforms.heightScale.value = heightScale;
      material.uniforms.skirtDepth.value = useSkirt ? this.skirtDepth : 0;
    }

    // Positions are displaced in the shader from baseDir; build bounds from that.
    setPatchBoundingSphere(
      patch.geometry,
      baseDir.array as Float32Array,
      heights,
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

function ensurePatchGeometry(patch: PatchMesh, gridSize: number): void {
  if (patch.gridSize === gridSize) return;
  patch.geometry.dispose();
  patch.geometry = createPatchGeometry(gridSize);
  patch.mesh.geometry = patch.geometry;
  patch.gridSize = gridSize;
}

function createPatchGeometry(gridSize: number): THREE.BufferGeometry {
  const vertCount = gridSize * gridSize;
  const positions = new Float32Array(vertCount * 3);
  const baseDir = new Float32Array(vertCount * 3);
  const skirt = new Float32Array(vertCount);
  const uvs = new Float32Array(vertCount * 2);

  for (let i = 0; i < vertCount; i++) {
    uvs[i * 2] = (i % gridSize) / (gridSize - 1);
    uvs[i * 2 + 1] = Math.floor(i / gridSize) / (gridSize - 1);
  }

  const indices = buildGridIndices(gridSize);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('baseDir', new THREE.BufferAttribute(baseDir, 3));
  geometry.setAttribute('skirt', new THREE.BufferAttribute(skirt, 1));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

function buildGridIndices(gridSize: number): Uint32Array {
  const cells = gridSize - 1;
  const indices = new Uint32Array(cells * cells * 6);
  let idx = 0;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const i0 = y * gridSize + x;
      const i1 = i0 + 1;
      const i2 = i0 + gridSize;
      const i3 = i2 + 1;
      // CCW when viewed from outside the sphere (required for FrontSide culling).
      indices[idx++] = i0;
      indices[idx++] = i1;
      indices[idx++] = i2;
      indices[idx++] = i1;
      indices[idx++] = i3;
      indices[idx++] = i2;
    }
  }
  return indices;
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
