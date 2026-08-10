import { ImportProgress, ImportStage } from './import.js';

const STAGE_ORDER: ImportStage[] = [
  'queued',
  'fetching_dem',
  'fetching_osm',
  'building_tiles',
  'rasterizing_osm',
  'done',
];

const STAGE_LABELS: Record<ImportStage, string> = {
  queued: 'Queued',
  fetching_dem: 'Downloading elevation (SRTM)',
  fetching_osm: 'Fetching OpenStreetMap data',
  building_tiles: 'Building terrain tiles',
  rasterizing_osm: 'Rasterizing roads & water',
  done: 'Ready',
  error: 'Failed',
};

export interface ImportFeedbackHandle {
  setStarting(detail: string): void;
  update(progress: ImportProgress): void;
  setLoadingViewer(): void;
  succeed(detail: string): void;
  fail(error: unknown): void;
  close(): void;
}

export function openImportFeedback(regionName: string): ImportFeedbackHandle {
  const overlay = document.createElement('div');
  overlay.className = 'import-feedback-overlay';
  overlay.innerHTML = `
    <div class="import-feedback" role="status" aria-live="polite" aria-busy="true">
      <header class="import-feedback-header">
        <div>
          <h2 class="import-feedback-title">Importing ${escapeHtml(regionName)}</h2>
          <p class="import-feedback-subtitle">DEM + OSM → terrain tile cache</p>
        </div>
        <span class="import-feedback-pct">0%</span>
      </header>
      <div class="import-feedback-bar" aria-hidden="true">
        <div class="import-feedback-bar-fill"></div>
      </div>
      <p class="import-feedback-stage">Starting import…</p>
      <p class="import-feedback-detail"></p>
      <ol class="import-feedback-steps">
        ${STAGE_ORDER.filter((s) => s !== 'done')
          .map(
            (stage) =>
              `<li data-stage="${stage}"><span class="import-feedback-step-dot"></span>${STAGE_LABELS[stage]}</li>`,
          )
          .join('')}
      </ol>
      <footer class="import-feedback-footer" hidden>
        <button type="button" class="import-feedback-dismiss">Close</button>
      </footer>
    </div>
  `;

  document.body.appendChild(overlay);

  const root = overlay.querySelector('.import-feedback') as HTMLElement;
  const pctEl = overlay.querySelector('.import-feedback-pct') as HTMLElement;
  const fillEl = overlay.querySelector('.import-feedback-bar-fill') as HTMLElement;
  const stageEl = overlay.querySelector('.import-feedback-stage') as HTMLElement;
  const detailEl = overlay.querySelector('.import-feedback-detail') as HTMLElement;
  const footer = overlay.querySelector('.import-feedback-footer') as HTMLElement;
  const dismissBtn = overlay.querySelector('.import-feedback-dismiss') as HTMLButtonElement;
  const stepEls = [...overlay.querySelectorAll<HTMLElement>('.import-feedback-steps li')];

  let closed = false;
  let autoCloseTimer: ReturnType<typeof setTimeout> | undefined;

  function close(): void {
    if (closed) return;
    closed = true;
    if (autoCloseTimer) clearTimeout(autoCloseTimer);
    overlay.remove();
  }

  dismissBtn.addEventListener('click', close);

  function setProgress(progress: number): void {
    const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
    pctEl.textContent = `${pct}%`;
    fillEl.style.width = `${pct}%`;
  }

  function markSteps(stage: ImportStage): void {
    if (stage === 'done') {
      for (const el of stepEls) {
        el.classList.add('is-done');
        el.classList.remove('is-active', 'is-error');
      }
      return;
    }
    if (stage === 'error') {
      const active = stepEls.find((el) => el.classList.contains('is-active'));
      if (active) {
        active.classList.remove('is-active');
        active.classList.add('is-error');
      }
      return;
    }
    const activeIdx = STAGE_ORDER.indexOf(stage);
    for (const el of stepEls) {
      const idx = STAGE_ORDER.indexOf(el.dataset.stage as ImportStage);
      el.classList.toggle('is-done', activeIdx >= 0 && idx < activeIdx);
      el.classList.toggle('is-active', idx === activeIdx);
      el.classList.remove('is-error');
    }
  }

  function finish(kind: 'ok' | 'error', title: string, detail: string): void {
    root.classList.toggle('is-ok', kind === 'ok');
    root.classList.toggle('is-error', kind === 'error');
    root.setAttribute('aria-busy', 'false');
    stageEl.textContent = title;
    detailEl.textContent = detail;
    footer.hidden = false;
    if (kind === 'ok') {
      setProgress(1);
      markSteps('done');
      autoCloseTimer = setTimeout(close, 2800);
    } else {
      pctEl.textContent = 'Error';
      fillEl.style.width = '100%';
    }
  }

  return {
    setStarting(detail: string) {
      if (closed) return;
      setProgress(0.02);
      markSteps('queued');
      stageEl.textContent = STAGE_LABELS.queued;
      detailEl.textContent = detail;
    },
    update(progress: ImportProgress) {
      if (closed) return;
      if (progress.stage === 'error') {
        finish('error', STAGE_LABELS.error, progress.error ?? 'Import failed');
        return;
      }
      setProgress(progress.progress);
      markSteps(progress.stage);
      stageEl.textContent = STAGE_LABELS[progress.stage] ?? progress.stage;
      detailEl.textContent = progress.message ?? '';
    },
    setLoadingViewer() {
      if (closed) return;
      setProgress(0.99);
      markSteps('done');
      stageEl.textContent = 'Loading terrain into viewer…';
      detailEl.textContent = 'Import finished — applying tile cache';
    },
    succeed(detail: string) {
      if (closed) return;
      finish('ok', 'Import complete', detail);
    },
    fail(error: unknown) {
      if (closed) return;
      const message = error instanceof Error ? error.message : String(error);
      finish('error', STAGE_LABELS.error, message);
      markSteps('error');
    },
    close,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
