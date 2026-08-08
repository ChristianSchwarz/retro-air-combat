import {
  DecodedChunk,
  OSM_MASK_SIZE,
  PATCH_SIZE,
  TileKey,
  faceUvToDirection,
  sampleGridUv,
  tileBounds,
  tileKeyString,
} from '@retro/shared';
import * as THREE from 'three';
import { heightToTerrainColor } from '../shaders/TerrainMaterial.js';

export interface PatchMesh {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  key: TileKey | null;
  slot: number;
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
      const geometry = createPatchGeometry(PATCH_SIZE);
      const material = new THREE.MeshStandardMaterial({ color: 0x888888 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.pool.push({ mesh, geometry, key: null, slot: i });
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

  updatePatch(
    patch: PatchMesh,
    chunk: DecodedChunk,
    material: THREE.Material,
    heightScale = 1.0,
    displayKey?: TileKey,
    sourceKey?: TileKey,
  ): void {
    const key = displayKey ?? chunk.key;
    const heights =
      sourceKey && tileKeyString(sourceKey) !== tileKeyString(key)
        ? subsampleHeights(chunk, sourceKey, key)
        : chunk.heights;
    const positions = patch.geometry.getAttribute('position') as THREE.BufferAttribute;
    const normals = patch.geometry.getAttribute('normal') as THREE.BufferAttribute;
    let colors = patch.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!colors) {
      colors = new THREE.BufferAttribute(new Float32Array(positions.count * 3), 3);
      patch.geometry.setAttribute('color', colors);
    }
    const bounds = tileBounds(key);

    for (let iy = 0; iy < PATCH_SIZE; iy++) {
      for (let ix = 0; ix < PATCH_SIZE; ix++) {
        const idx = iy * PATCH_SIZE + ix;
        const { u, v } = sampleGridUv(bounds, ix, iy, PATCH_SIZE);
        const h = (heights[idx] * heightScale) / 1000;
        const dir = faceUvToDirection(key.face, u, v);
        const r = this.planetRadius + h;
        const px = dir.x * r;
        const py = dir.y * r;
        const pz = dir.z * r;
        positions.setXYZ(idx, px, py, pz);

        const len = Math.hypot(px, py, pz) || 1;
        normals.setXYZ(idx, px / len, py / len, pz / len);

        const color = heightToTerrainColor(heights[idx], dir, heightScale);
        colors.setXYZ(idx, color.r, color.g, color.b);
      }
    }

    addSkirts(positions, this.skirtDepth, key.lod);
    positions.needsUpdate = true;
    normals.needsUpdate = true;
    colors.needsUpdate = true;
    patch.geometry.computeBoundingSphere();
    patch.mesh.material = material;
    patch.mesh.visible = true;
  }

  dispose(): void {
    for (const patch of this.pool) {
      patch.geometry.dispose();
      (patch.mesh.material as THREE.Material).dispose();
    }
  }
}

function createPatchGeometry(gridSize: number): THREE.BufferGeometry {
  const vertCount = gridSize * gridSize;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  for (let i = 0; i < vertCount; i++) {
    uvs[i * 2] = (i % gridSize) / (gridSize - 1);
    uvs[i * 2 + 1] = Math.floor(i / gridSize) / (gridSize - 1);
  }

  const indices = buildGridIndices(gridSize);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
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
      indices[idx++] = i0;
      indices[idx++] = i2;
      indices[idx++] = i1;
      indices[idx++] = i1;
      indices[idx++] = i2;
      indices[idx++] = i3;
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

function addSkirts(
  positions: THREE.BufferAttribute,
  skirtDepth: number,
  lod: number,
): void {
  // Skirts on coarse full-face tiles create bowls; high-LOD regional tiles are uniform LOD — skip both.
  if (lod <= 2 || lod >= 4) return;

  const n = PATCH_SIZE;
  const edges: number[][] = [[], [], [], []];
  for (let i = 0; i < n; i++) {
    edges[0].push(i);
    edges[1].push((n - 1) * n + i);
    edges[2].push(i * n);
    edges[3].push(i * n + (n - 1));
  }

  for (const edge of edges) {
    for (const i of edge) {
      const x = positions.getX(i);
      const y = positions.getY(i);
      const z = positions.getZ(i);
      const len = Math.hypot(x, y, z) || 1;
      // Drop edge vertices radially from their displaced height — not to a fixed planetary radius.
      const scale = Math.max(len - skirtDepth, 0) / len;
      positions.setXYZ(i, x * scale, y * scale, z * scale);
    }
  }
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
