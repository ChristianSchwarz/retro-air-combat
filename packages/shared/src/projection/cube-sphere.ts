import {
  CubeFace,
  DEFAULT_PLANET_RADIUS,
  LatLon,
  TileBounds,
  TileKey,
  Vec3,
  tileBounds,
} from '../constants.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** Convert cube face + normalized UV [0,1] to unit direction on cube sphere. */
export function faceUvToDirection(face: CubeFace, u: number, v: number): Vec3 {
  const a = u * 2 - 1;
  const b = v * 2 - 1;

  switch (face) {
    case CubeFace.PosX:
      return normalize({ x: 1, y: b, z: -a });
    case CubeFace.NegX:
      return normalize({ x: -1, y: b, z: a });
    case CubeFace.PosY:
      return normalize({ x: a, y: 1, z: -b });
    case CubeFace.NegY:
      return normalize({ x: a, y: -1, z: b });
    case CubeFace.PosZ:
      return normalize({ x: a, y: b, z: 1 });
    case CubeFace.NegZ:
      return normalize({ x: -a, y: b, z: -1 });
  }
}

/** Cube-sphere direction to geographic lat/lon (degrees). */
export function directionToLatLon(dir: Vec3): LatLon {
  const n = normalize(dir);
  const lat = Math.asin(clamp(n.y, -1, 1)) * RAD2DEG;
  const lon = Math.atan2(n.x, n.z) * RAD2DEG;
  return { lat, lon };
}

export function latLonToDirection(lat: number, lon: number): Vec3 {
  const latRad = lat * DEG2RAD;
  const lonRad = lon * DEG2RAD;
  return normalize({
    x: Math.cos(latRad) * Math.sin(lonRad),
    y: Math.sin(latRad),
    z: Math.cos(latRad) * Math.cos(lonRad),
  });
}

/** Map direction to cube face and UV coordinates. */
export function directionToFaceUv(dir: Vec3): { face: CubeFace; u: number; v: number } {
  const n = normalize(dir);
  const ax = Math.abs(n.x);
  const ay = Math.abs(n.y);
  const az = Math.abs(n.z);

  if (ax >= ay && ax >= az) {
    if (n.x >= 0) {
      return { face: CubeFace.PosX, u: (-n.z / n.x + 1) * 0.5, v: (n.y / n.x + 1) * 0.5 };
    }
    return { face: CubeFace.NegX, u: (n.z / -n.x + 1) * 0.5, v: (n.y / -n.x + 1) * 0.5 };
  }
  if (ay >= ax && ay >= az) {
    if (n.y >= 0) {
      return { face: CubeFace.PosY, u: (n.x / n.y + 1) * 0.5, v: (-n.z / n.y + 1) * 0.5 };
    }
    return { face: CubeFace.NegY, u: (n.x / -n.y + 1) * 0.5, v: (n.z / -n.y + 1) * 0.5 };
  }
  if (n.z >= 0) {
    return { face: CubeFace.PosZ, u: (n.x / n.z + 1) * 0.5, v: (n.y / n.z + 1) * 0.5 };
  }
  return { face: CubeFace.NegZ, u: (-n.x / -n.z + 1) * 0.5, v: (n.y / -n.z + 1) * 0.5 };
}

export function faceUvToLatLon(face: CubeFace, u: number, v: number): LatLon {
  return directionToLatLon(faceUvToDirection(face, u, v));
}

export function latLonToFaceUv(lat: number, lon: number): { face: CubeFace; u: number; v: number } {
  return directionToFaceUv(latLonToDirection(lat, lon));
}

export function faceUvToWorld(
  face: CubeFace,
  u: number,
  v: number,
  height = 0,
  radius = DEFAULT_PLANET_RADIUS,
): Vec3 {
  const dir = faceUvToDirection(face, u, v);
  const r = radius + height;
  return { x: dir.x * r, y: dir.y * r, z: dir.z * r };
}

export function tileKeyToCenterLatLon(key: TileKey): LatLon {
  const bounds = tileBounds(key);
  const u = (bounds.uMin + bounds.uMax) * 0.5;
  const v = (bounds.vMin + bounds.vMax) * 0.5;
  return faceUvToLatLon(key.face, u, v);
}

export function sampleGridUv(bounds: TileBounds, ix: number, iy: number, gridSize: number): {
  u: number;
  v: number;
} {
  const fu = ix / (gridSize - 1);
  const fv = iy / (gridSize - 1);
  return {
    u: bounds.uMin + fu * (bounds.uMax - bounds.uMin),
    v: bounds.vMin + fv * (bounds.vMax - bounds.vMin),
  };
}

export function geometricErrorForLod(lod: number, planetRadius: number): number {
  const tiles = 1 << lod;
  const arcLength = (Math.PI * 0.5 * planetRadius) / tiles;
  return arcLength * 0.5;
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function worldToLatLonAlt(
  pos: Vec3,
  radius = DEFAULT_PLANET_RADIUS,
): { lat: number; lon: number; alt: number } {
  const dist = Math.hypot(pos.x, pos.y, pos.z);
  const { lat, lon } = directionToLatLon(pos);
  return { lat, lon, alt: dist - radius };
}
