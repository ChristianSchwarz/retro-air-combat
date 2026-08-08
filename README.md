# Planetary Terrain Pipeline

Modular planetary terrain editor with regional Earth import. Specify a lat/lon bounding box in the browser editor; the backend auto-downloads SRTM elevation and OpenStreetMap vector data, builds a tile cache, and renders it on a real-scale Earth globe.

## Architecture

```
packages/shared   — Tile format, cube-sphere projection, region bounds
packages/pipeline — Node CLI + fetchers: SRTM DEM, Overpass OSM, regional pyramid
packages/engine   — Three.js SSE quadtree LOD, geometry pool, terrain shaders
apps/server       — Hono API: region import jobs, tile cache serving
apps/web          — Vite editor with lil-gui + regional import UI
```

## Quick start

```bash
pnpm install
pnpm build
pnpm earth-baseline    # flat sea-level Earth (6 LOD-0 tiles)
pnpm dev               # starts web editor + import server
```

Open http://localhost:5173

1. The editor loads the Earth baseline globe automatically
2. Pick a **preset** (Munich, Alps, Grand Canyon) or **Shift+click** two corners on the globe  
   For bundled demos, run `pnpm demo-alps` and/or `pnpm demo-grand-canyon` once if tiles are missing.
3. Click **Import Region** — downloads DEM + OSM, builds tiles (~1–5 min)
4. Camera flies to the imported region with real elevation and road/water overlays

## Regional import (editor)

| Control | Action |
|---------|--------|
| Preset dropdown | Load known bbox (Munich, Alps, Grand Canyon) |
| Min/Max Lat/Lon | Manual bounding box |
| Shift+click × 2 | Pick bbox corners on the globe |
| Override DEM/OSM | Upload local GeoTIFF/HGT or OSM PBF instead of auto-fetch |
| Import Region | Start backend import job |
| Loaded Regions | Switch between previously imported regions |

**Limits:** max region span 2°×2° (configurable in pipeline). Larger areas will be rejected.

## Regional import (CLI)

```bash
pnpm pipeline import-region \
  --min-lat 47.5 --max-lat 48.5 --min-lon 10.5 --max-lon 12.0 \
  --out data/regions/munich --name Munich

# With file overrides (skip auto-download)
pnpm pipeline import-region \
  --min-lat 47.5 --max-lat 48.5 --min-lon 10.5 --max-lon 12.0 \
  --out data/regions/munich --dem ./data/elevation.tif --osm ./data/region.osm.pbf
```

## Data sources (auto-fetch)

| Layer | Source |
|-------|--------|
| DEM | AWS Terrain Tiles (SRTM GL1 `.hgt.gz`) |
| OSM | Overpass API (`overpass-api.de`) — highways, water, waterways |

Optional **GDAL** improves GeoTIFF support when using local `--dem` overrides. SRTM `.hgt` files are read natively without GDAL.

### GDAL install (optional, for GeoTIFF overrides)

**Windows:** [OSGeo4W](https://gwportal.osgeo.org/download.html) — add `C:\OSGeo4W64\bin` to PATH

**macOS:** `brew install gdal`

## API server (`apps/server`)

Runs on http://localhost:3001 (proxied by Vite in dev):

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/regions/import` | POST | Start import `{ bounds, name?, maxLod?, demPath?, osmPath? }` |
| `/api/regions/:id/status` | GET | Poll job progress |
| `/api/regions` | GET | List imported regions |
| `/api/regions/upload` | POST | Upload DEM/OSM override file |
| `/cache/regions/:id/*` | GET | Serve regional tile cache |
| `/cache/earth/*` | GET | Serve Earth baseline cache |

## Tile cache layout

```
data/
├── earth/                  # LOD-0 baseline (pnpm earth-baseline)
│   └── manifest.json
└── regions/
    └── {regionId}/
        ├── manifest.json
        └── {face}/{lod}/{x}/{y}.chunk
```

## Development

```bash
pnpm dev              # web + server in parallel
pnpm build            # build all packages
pnpm test             # vitest
pnpm earth-baseline   # regenerate Earth baseline
pnpm pipeline validate data/regions/{id}
```

## Editor features

- **Import panel:** bbox, presets, file overrides, progress
- **Layers:** DEM, roads, water toggles
- **LOD debug:** SSE threshold, wireframe, quadtree overlay
- **Region outline:** orange bbox on globe surface
- **Click pick:** lat/lon/alt readout

## Tech stack

TypeScript, pnpm workspaces, Three.js, Hono, lil-gui, gdal-async (optional), Overpass API, SRTM terrain tiles.
