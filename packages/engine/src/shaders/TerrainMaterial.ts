import * as THREE from 'three';
import { elevationBandColor } from './elevation-palette.js';

export type TerrainMaterial = THREE.ShaderMaterial;

/** Fixed world-space sun at ~14:00 local time (SSW, ~50° elevation at mid-latitudes). */
export const SUN_DIRECTION_14H = new THREE.Vector3(-0.32, 0.77, -0.56).normalize();

export const AMBIENT = 0.18;

/**
 * Solid fill: pre-lit flat faceColor (same on all 3 verts of a triangle).
 * No Gouraud blend, no GLSL3 flat, no screen derivatives.
 */
const vertexShader = /* glsl */ `
attribute vec3 baseDir;
attribute float skirt;
attribute vec3 faceColor;

uniform sampler2D heightMap;
uniform float planetRadius;
uniform float heightScale;
uniform float skirtDepth;
uniform bool wireframeTint;
uniform vec3 lodColor;

varying vec3 vColor;

void main() {
  float hM = texture2D(heightMap, uv).r * heightScale;
  float hKm = hM / 1000.0;
  float radial = planetRadius + hKm - skirt * skirtDepth;
  vec3 displaced = baseDir * radial;
  vColor = wireframeTint ? lodColor : faceColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

const fragmentShader = /* glsl */ `
varying vec3 vColor;

void main() {
  gl_FragColor = vec4(vColor, 1.0);
}
`;

const PLACEHOLDER_HEIGHT = new Float32Array([0]);

/** HSL palette shared with the quadtree debug overlay (coarse = warm, fine = cool). */
export function lodLevelColor(lod: number, maxLod: number): THREE.Color {
  const t = maxLod > 0 ? lod / maxLod : 0;
  return new THREE.Color().setHSL(0.38 - t * 0.38, 0.85, 0.52);
}

/** Lambert shade an albedo with the fixed 14:00 sun. */
export function shadeWithSun(albedo: THREE.Color, normal: THREE.Vector3): THREE.Color {
  const n = normal.clone().normalize();
  if (n.dot(n) === 0) return albedo.clone().multiplyScalar(AMBIENT);
  const diff = Math.max(n.dot(SUN_DIRECTION_14H), 0);
  return albedo.clone().multiplyScalar(AMBIENT + diff * (1 - AMBIENT));
}

export function createTerrainMaterial(
  opts?: Partial<{
    showRoads: boolean;
    showWater: boolean;
    heightScale: number;
    planetRadius: number;
    lod: number;
    maxLod: number;
  }>,
): TerrainMaterial {
  const heightMap = new THREE.DataTexture(
    PLACEHOLDER_HEIGHT,
    1,
    1,
    THREE.RedFormat,
    THREE.FloatType,
  );
  heightMap.needsUpdate = true;
  heightMap.minFilter = THREE.NearestFilter;
  heightMap.magFilter = THREE.NearestFilter;
  heightMap.wrapS = THREE.ClampToEdgeWrapping;
  heightMap.wrapT = THREE.ClampToEdgeWrapping;

  const roadMask = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat);
  roadMask.needsUpdate = true;
  const waterMask = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat);
  waterMask.needsUpdate = true;

  return new THREE.ShaderMaterial({
    uniforms: {
      heightMap: { value: heightMap },
      planetRadius: { value: opts?.planetRadius ?? 6371 },
      heightScale: { value: opts?.heightScale ?? 1.0 },
      skirtDepth: { value: 0 },
      showRoads: { value: opts?.showRoads ?? true },
      showWater: { value: opts?.showWater ?? true },
      wireframeTint: { value: false },
      lodColor: { value: lodLevelColor(opts?.lod ?? 0, opts?.maxLod ?? 0) },
      sunDirection: { value: SUN_DIRECTION_14H.clone() },
      roadMask: { value: roadMask },
      waterMask: { value: waterMask },
    },
    vertexShader,
    fragmentShader,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 0.5,
    polygonOffsetUnits: 0.5,
    depthTest: true,
    depthWrite: true,
  });
}

export function updateTerrainMaterial(
  material: THREE.Material,
  opts: Partial<{
    roadMask: THREE.Texture;
    waterMask: THREE.Texture;
    showRoads: boolean;
    showWater: boolean;
    heightScale: number;
    skirtDepth: number;
    planetRadius: number;
    wireframeTint: boolean;
    lodColor: THREE.Color;
  }>,
): void {
  if (!(material instanceof THREE.ShaderMaterial)) return;
  const u = material.uniforms;
  if (opts.roadMask) u.roadMask.value = opts.roadMask;
  if (opts.waterMask) u.waterMask.value = opts.waterMask;
  if (opts.showRoads !== undefined) u.showRoads.value = opts.showRoads;
  if (opts.showWater !== undefined) u.showWater.value = opts.showWater;
  if (opts.heightScale !== undefined) u.heightScale.value = opts.heightScale;
  if (opts.skirtDepth !== undefined) u.skirtDepth.value = opts.skirtDepth;
  if (opts.planetRadius !== undefined) u.planetRadius.value = opts.planetRadius;
  if (opts.wireframeTint !== undefined) u.wireframeTint.value = opts.wireframeTint;
  if (opts.lodColor) u.lodColor.value = opts.lodColor;
}

export function disposeTerrainMaterial(material: TerrainMaterial): void {
  (material.uniforms.heightMap.value as THREE.Texture)?.dispose();
  (material.uniforms.roadMask.value as THREE.Texture)?.dispose();
  (material.uniforms.waterMask.value as THREE.Texture)?.dispose();
  material.dispose();
}

/** Upload full-resolution height field for GPU displacement. */
export function createHeightTexture(heights: Float32Array, size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(heights, size, size, THREE.RedFormat, THREE.FloatType);
  tex.needsUpdate = true;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export function isTerrainMaterial(material: THREE.Material): material is TerrainMaterial {
  return material instanceof THREE.ShaderMaterial && material.uniforms?.heightMap != null;
}

/** CPU fallback coloring used by non-shader paths (e.g. tests). */
export function heightToTerrainColor(
  heightMeters: number,
  dir: { x: number; y: number; z: number },
  heightScale = 1.0,
): THREE.Color {
  const h = heightMeters * heightScale;
  const base = elevationBandColor(h);
  return shadeWithSun(base, new THREE.Vector3(dir.x, dir.y, dir.z));
}
