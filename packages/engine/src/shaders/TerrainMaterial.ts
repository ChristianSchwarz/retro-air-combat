import * as THREE from 'three';

export type TerrainMaterial = THREE.ShaderMaterial;

const vertexShader = /* glsl */ `
attribute vec3 baseDir;
attribute float skirt;

uniform sampler2D heightMap;
uniform float planetRadius;
uniform float heightScale;
uniform float skirtDepth;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightM;
varying vec2 vTileUv;

void main() {
  vTileUv = uv;
  float hM = texture2D(heightMap, uv).r * heightScale;
  vHeightM = hM;
  float hKm = hM / 1000.0;
  float radial = planetRadius + hKm - skirt * skirtDepth;
  vec3 displaced = baseDir * radial;
  vWorldPos = displaced;
  vNormal = normalize(baseDir);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

const fragmentShader = /* glsl */ `
uniform bool showRoads;
uniform bool showWater;
uniform bool wireframeTint;
uniform vec3 lodColor;
uniform sampler2D roadMask;
uniform sampler2D waterMask;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightM;
varying vec2 vTileUv;

vec3 terrainColor(float heightM, vec3 dir) {
  float lat = asin(clamp(dir.y, -1.0, 1.0));
  float lon = atan(dir.x, dir.z);
  vec2 p = vec2(lon * 2.5, lat * 3.0);
  float n = sin(p.x * 3.0) * cos(p.y * 2.0)
    + sin(p.x * 7.0 + 1.3) * 0.35
    + cos(p.y * 11.0 - 0.7) * 0.25;
  float land = smoothstep(0.05, 0.35, n);

  vec3 deepOcean = vec3(0.02, 0.08, 0.28);
  vec3 shallowOcean = vec3(0.05, 0.18, 0.42);
  vec3 coastal = vec3(0.18, 0.42, 0.16);
  vec3 lowland = vec3(0.22, 0.48, 0.14);
  vec3 highland = vec3(0.38, 0.34, 0.22);
  vec3 snow = vec3(0.92, 0.94, 0.98);

  float absLat = abs(lat);
  vec3 ocean = mix(deepOcean, shallowOcean, 1.0 - absLat * 0.5);
  vec3 terrain = mix(coastal, lowland, smoothstep(0.0, 0.15, land));
  terrain = mix(terrain, highland, smoothstep(0.55, 0.85, land));
  terrain = mix(terrain, snow, smoothstep(0.75, 1.0, absLat + heightM * 0.00005));

  vec3 base = mix(ocean, terrain, land);
  if (heightM > 50.0) base = mix(base, highland, clamp(heightM / 2000.0, 0.0, 1.0));
  if (heightM > 2500.0) base = mix(base, snow, clamp((heightM - 2500.0) / 1500.0, 0.0, 1.0));

  vec3 sun = normalize(vec3(1.0, 0.5, 0.3));
  float diff = max(dot(normalize(dir), sun), 0.12);
  return base * (diff + 0.15);
}

void main() {
  vec3 dir = normalize(vNormal);
  vec3 color = wireframeTint ? lodColor : terrainColor(vHeightM, dir);

  if (!wireframeTint) {
    if (showWater) {
      float w = texture2D(waterMask, vTileUv).r;
      if (w > 0.1) {
        color = mix(color, vec3(0.05, 0.22, 0.48), clamp(w, 0.0, 1.0) * 0.85);
      }
    }
    if (showRoads) {
      float r = texture2D(roadMask, vTileUv).r;
      if (r > 0.1) {
        color = mix(color, vec3(0.35, 0.32, 0.28), clamp(r, 0.0, 1.0) * 0.9);
      }
    }
  }

  gl_FragColor = vec4(color, 1.0);
}
`;

const PLACEHOLDER_HEIGHT = new Float32Array([0]);

/** HSL palette shared with the quadtree debug overlay (coarse = warm, fine = cool). */
export function lodLevelColor(lod: number, maxLod: number): THREE.Color {
  const t = maxLod > 0 ? lod / maxLod : 0;
  return new THREE.Color().setHSL(0.38 - t * 0.38, 0.85, 0.52);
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
  heightMap.minFilter = THREE.LinearFilter;
  heightMap.magFilter = THREE.LinearFilter;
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
      roadMask: { value: roadMask },
      waterMask: { value: waterMask },
    },
    vertexShader,
    fragmentShader,
    side: THREE.DoubleSide,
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
  const lat = Math.asin(Math.max(-1, Math.min(1, dir.y)));
  const lon = Math.atan2(dir.x, dir.z);
  const p = { x: lon * 2.5, y: lat * 3.0 };
  let n = Math.sin(p.x * 3.0) * Math.cos(p.y * 2.0)
    + Math.sin(p.x * 7.0 + 1.3) * 0.35
    + Math.cos(p.y * 11.0 - 0.7) * 0.25;
  const land = smoothstep(0.05, 0.35, n);

  const deepOcean = new THREE.Color(0.02, 0.08, 0.28);
  const shallowOcean = new THREE.Color(0.05, 0.18, 0.42);
  const coastal = new THREE.Color(0.18, 0.42, 0.16);
  const lowland = new THREE.Color(0.22, 0.48, 0.14);
  const highland = new THREE.Color(0.38, 0.34, 0.22);
  const snow = new THREE.Color(0.92, 0.94, 0.98);

  const absLat = Math.abs(lat);
  const ocean = deepOcean.clone().lerp(shallowOcean, 1.0 - absLat * 0.5);
  let terrain = coastal.clone().lerp(lowland, smoothstep(0.0, 0.15, land));
  terrain.lerp(highland, smoothstep(0.55, 0.85, land));
  terrain.lerp(snow, smoothstep(0.75, 1.0, absLat + heightMeters * 0.00005));

  let base = ocean.clone().lerp(terrain, land);
  const h = heightMeters * heightScale;
  if (h > 50) base.lerp(highland, clamp(h / 2000, 0, 1));
  if (h > 2500) base.lerp(snow, clamp((h - 2500) / 1500, 0, 1));

  const sun = new THREE.Vector3(1, 0.5, 0.3).normalize();
  const normal = new THREE.Vector3(dir.x, dir.y, dir.z).normalize();
  const diff = Math.max(normal.dot(sun), 0.12);
  base.multiplyScalar(diff + 0.15);
  return base;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
