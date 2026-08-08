import * as THREE from 'three';

export type TerrainMaterial = THREE.MeshBasicMaterial;

export function createTerrainMaterial(
  _uniforms?: Partial<{
    showRoads: boolean;
    showWater: boolean;
    heightScale: number;
    seaLevel: number;
    atmosphereStrength: number;
    planetRadius: number;
  }>,
): TerrainMaterial {
  return new THREE.MeshBasicMaterial({
    vertexColors: true,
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
    seaLevel: number;
    atmosphereStrength: number;
    sunDirection: THREE.Vector3;
    planetRadius: number;
    cameraPosition: THREE.Vector3;
  }>,
): void {
  if (opts.showRoads !== undefined || opts.showWater !== undefined) {
    material.needsUpdate = true;
  }
  void opts;
}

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

  // Simple directional shading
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
