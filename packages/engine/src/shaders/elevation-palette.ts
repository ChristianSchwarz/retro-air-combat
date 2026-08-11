import * as THREE from 'three';

/** Shore / coastline facet tint (flat sun-shaded). */
export const COASTLINE_COLOR = new THREE.Color(0xe02020);

/** Hard elevation bands for 90s flat-shaded terrain (meters). */
export const ELEVATION_BANDS = [
  { maxM: 1, color: new THREE.Color(0x6ec8e8) },
  { maxM: 200, color: new THREE.Color(0x3a7a28) },
  { maxM: 800, color: new THREE.Color(0x4a9a32) },
  { maxM: 1500, color: new THREE.Color(0x8a7848) },
  { maxM: 2500, color: new THREE.Color(0x706860) },
  { maxM: Infinity, color: new THREE.Color(0xe8ecf4) },
] as const;

/** GLSL: hard-step albedo from height (meters). */
export const ELEVATION_BAND_GLSL = /* glsl */ `
vec3 elevationBandColor(float heightM) {
  if (heightM < 1.0) return vec3(0.431, 0.784, 0.910);
  if (heightM < 200.0) return vec3(0.227, 0.478, 0.157);
  if (heightM < 800.0) return vec3(0.290, 0.604, 0.196);
  if (heightM < 1500.0) return vec3(0.541, 0.471, 0.282);
  if (heightM < 2500.0) return vec3(0.439, 0.408, 0.376);
  return vec3(0.910, 0.925, 0.957);
}
`;

export function elevationBandColor(heightMeters: number): THREE.Color {
  for (const band of ELEVATION_BANDS) {
    if (heightMeters < band.maxM) return band.color.clone();
  }
  return ELEVATION_BANDS[ELEVATION_BANDS.length - 1].color.clone();
}
