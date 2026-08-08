#!/usr/bin/env node
import { resolve } from 'node:path';
import { Command } from 'commander';
import { runDemOnly, runIngest, runValidate, generateDemoCache, runImportRegion, runBaselineEarth } from './commands.js';

const program = new Command();

program
  .name('retro-pipeline')
  .description('Planetary terrain tile cache builder')
  .version('0.1.0');

program
  .command('dem-only')
  .description('Build height/normal tile pyramid from DEM only')
  .requiredOption('--dem <path>', 'Path to GeoTIFF/HGT/BIL DEM')
  .requiredOption('--out <dir>', 'Output cache directory')
  .option('--max-lod <n>', 'Maximum LOD level', '6')
  .option('--workers <n>', 'Worker thread count')
  .action(async (opts) => {
    await runDemOnly({
      demPath: opts.dem,
      outDir: resolve(opts.out),
      maxLod: parseInt(opts.maxLod, 10),
      workers: opts.workers ? parseInt(opts.workers, 10) : undefined,
    });
  });

program
  .command('ingest')
  .description('Full ingest: DEM + OSM vector masks')
  .requiredOption('--dem <path>', 'Path to DEM')
  .option('--osm <path>', 'Path to OSM PBF')
  .requiredOption('--out <dir>', 'Output cache directory')
  .option('--max-lod <n>', 'Maximum LOD level', '6')
  .option('--workers <n>', 'Worker thread count')
  .action(async (opts) => {
    await runIngest({
      demPath: opts.dem,
      osmPath: opts.osm,
      outDir: resolve(opts.out),
      maxLod: parseInt(opts.maxLod, 10),
      workers: opts.workers ? parseInt(opts.workers, 10) : undefined,
    });
  });

program
  .command('validate')
  .description('Validate tile cache integrity')
  .argument('<cacheDir>', 'Cache directory')
  .action(async (cacheDir) => {
    await runValidate(cacheDir);
  });

program
  .command('demo')
  .description('Generate procedural demo cache (no GDAL required)')
  .requiredOption('--out <dir>', 'Output cache directory')
  .option('--max-lod <n>', 'Maximum LOD level', '4')
  .action(async (opts) => {
    await generateDemoCache(resolve(opts.out), parseInt(opts.maxLod, 10));
  });

program
  .command('baseline')
  .description('Generate flat sea-level LOD-0 Earth baseline (6 tiles)')
  .requiredOption('--out <dir>', 'Output cache directory')
  .action(async (opts) => {
    await runBaselineEarth(resolve(opts.out));
  });

program
  .command('import-region')
  .description('Import a geographic region (auto-fetch DEM + OSM, or use overrides)')
  .requiredOption('--min-lat <n>', 'South latitude')
  .requiredOption('--max-lat <n>', 'North latitude')
  .requiredOption('--min-lon <n>', 'West longitude')
  .requiredOption('--max-lon <n>', 'East longitude')
  .requiredOption('--out <dir>', 'Output cache directory')
  .option('--name <name>', 'Region display name')
  .option('--max-lod <n>', 'Maximum LOD level')
  .option('--region-id <id>', 'Region cache folder name')
  .option('--dem <path>', 'Override DEM file')
  .option('--osm <path>', 'Override OSM PBF file')
  .option('--workers <n>', 'Worker thread count')
  .action(async (opts) => {
    await runImportRegion({
      bounds: {
        minLat: parseFloat(opts.minLat),
        maxLat: parseFloat(opts.maxLat),
        minLon: parseFloat(opts.minLon),
        maxLon: parseFloat(opts.maxLon),
      },
      outDir: resolve(opts.out),
      regionId: opts.regionId,
      regionName: opts.name,
      maxLod: opts.maxLod ? parseInt(opts.maxLod, 10) : undefined,
      demPath: opts.dem,
      osmPath: opts.osm,
      workers: opts.workers ? parseInt(opts.workers, 10) : undefined,
    });
  });

program.parse();
