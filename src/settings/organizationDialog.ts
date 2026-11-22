import { applyAutoOrganization, cancelAutoOrganizationPreview, previewAutoOrganization } from '../services/dbService';
import type { OrganizationMove, OrganizationPreview, OrganizationProgress, OrganizationScope } from '../types';

const rootLabel = 'All Bookmarks';
const phases = {
  reading: { label: 'Reading bookmarks and folders…', start: 0, end: 0 },
  embedding: { label: 'Analyzing titles locally…', start: 5, end: 75 },
  matching: { label: 'Matching items to existing folders…', start: 75, end: 92 },
  grouping: { label: 'Looking for groups for new folders…', start: 92, end: 98 },
  preparing: { label: 'Preparing the preview…', start: 98, end: 98 },
  rendering: { label: 'Displaying proposed moves…', start: 98, end: 99 },
  validating: { label: 'Checking selected moves…', start: 0, end: 0 },
  moving: { label: 'Creating folders and moving items…', start: 15, end: 98 },
  saving: { label: 'Saving your changes…', start: 98, end: 98 }
};
const numberFormat = new Intl.NumberFormat();

function formatTime(milliseconds: number) {
  const seconds = Math.ceil(milliseconds / 1000);
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.ceil(seconds / 60);
  return `${numberFormat.format(minutes)} min`;
}

export function bindOrganizationDialog(onApplied: () => void) {
  const params = new URLSearchParams(location.search);
  const scope: OrganizationScope = {
    folderId: params.get('organizeFolder'),
    selectedBookmarkIds: params.getAll('organizeBookmark'),
    selectedFolderIds: params.getAll('organizeSelectedFolder')
  };
  const hasSelection = scope.selectedBookmarkIds.length > 0 || scope.selectedFolderIds.length > 0;
  document.getElementById('organize-scope')!.textContent = hasSelection
    ? 'Selected items from the bookmark panel'
    : scope.folderId ? 'Current folder and its subfolders' : 'All bookmarks and folders';

  const dialog = document.querySelector<HTMLDialogElement>('#organize-dialog')!;
  const allowNewFolders = document.querySelector<HTMLInputElement>('#organize-allow-new-folders')!;
  const appliedStatus = document.getElementById('organize-result')!;
  const status = document.getElementById('organize-status')!;
  const progress = document.getElementById('organize-progress')!;
  const bar = document.querySelector<HTMLProgressElement>('#organize-progress-bar')!;
  const detail = document.getElementById('organize-progress-detail')!;
  const list = document.getElementById('organize-moves')!;
  const open = document.querySelector<HTMLButtonElement>('#organize-btn')!;
  const cancel = document.querySelector<HTMLButtonElement>('#organize-cancel')!;
  const refresh = document.querySelector<HTMLButtonElement>('#organize-refresh')!;
  const apply = document.querySelector<HTMLButtonElement>('#organize-apply')!;
  const rows = new Map<OrganizationMove, HTMLInputElement>();
  const names = new Map<string, HTMLInputElement>();
  let preview: OrganizationPreview | undefined;
  let activePreviewId: string | undefined;
  let loadingPreview = false;
  let applying = false;
  let needsRefresh = false;

  function syncControls() {
    const busy = loadingPreview || applying;
    progress.hidden = !busy;
    apply.disabled = busy || needsRefresh || !Array.from(rows.values()).some(input => input.checked)
      || [...names.values()].some(input => !input.disabled && !input.value.trim());
    cancel.disabled = applying;
    refresh.disabled = busy;
  }

  function createProgressReporter(isCurrent: () => boolean) {
    let stage: OrganizationProgress['stage'] | undefined;
    let firstSample: { time: number; processed: number } | undefined;

    return (event: OrganizationProgress) => {
      if (!isCurrent()) return;
      const phase = phases[event.stage];
      if (event.stage !== stage) {
        stage = event.stage;
        firstSample = undefined;
        status.textContent = phase.label;
      }

      let percent = phase.start;
      const parts: string[] = [];
      if ('processed' in event && event.total > 0) {
        const { processed, total } = event;
        percent = Math.floor(phase.start + (phase.end - phase.start) * (processed / total));
        parts.push(`${numberFormat.format(processed)} / ${numberFormat.format(total)}`);
        if (processed < total) {
          const now = performance.now();
          if (processed > 0 && !firstSample) firstSample = { time: now, processed };
          const elapsed = firstSample ? now - firstSample.time : 0;
          const completed = firstSample ? processed - firstSample.processed : 0;
          parts.push(elapsed >= 750 && completed > 0
            ? `About ${formatTime((elapsed / completed) * (total - processed))} left for this step`
            : 'Estimating time…');
        }
      }
      bar.value = percent;
      detail.textContent = [`${percent}%`, ...parts].join(' · ');
    };
  }

  function appendMove(container: HTMLElement, move: OrganizationMove, folderName?: HTMLInputElement) {
    const row = document.createElement('label');
    row.className = 'vm-organize-row';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    rows.set(move, checkbox);
    const title = document.createElement('strong');
    title.textContent = move.kind === 'folder' ? `${move.label} (folder and contents)` : move.label;
    const source = document.createElement('small');
    source.textContent = `From ${[rootLabel, ...move.sourcePath, move.label].join(' / ')}`;
    const destination = document.createElement('small');
    function updatePath() {
      const path = folderName
        ? [...move.destinationPath.slice(0, -1), folderName.value.trim() || 'New folder']
        : move.destinationPath;
      destination.textContent = `To ${[rootLabel, ...path, move.label].join(' / ')}`;
    }
    updatePath();
    folderName?.addEventListener('input', updatePath);
    checkbox.addEventListener('change', syncControls);
    row.append(checkbox, title, source, destination);
    container.append(row);
    return checkbox;
  }

  async function renderPreview(result: OrganizationPreview, isCurrent: () => boolean, report: (event: OrganizationProgress) => void) {
    const total = result.moves.length;
    let rendered = 0;
    const batchSize = 64;

    async function reportRows() {
      report({ stage: 'rendering', processed: rendered, total });
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    if (total > batchSize) await reportRows();
    if (!isCurrent()) return;
    const groupedMoves = new Map<string, OrganizationMove[]>();
    for (const move of result.moves) {
      if ('folderId' in move.destination) {
        appendMove(list, move);
        rendered += 1;
        if (rendered % batchSize === 0) {
          await reportRows();
          if (!isCurrent()) return;
        }
      } else {
        const key = move.destination.newFolderKey;
        if (!groupedMoves.has(key)) groupedMoves.set(key, []);
        groupedMoves.get(key).push(move);
      }
    }
    for (const folder of result.newFolders) {
      const group = document.createElement('fieldset');
      group.className = 'vm-organize-group';
      const label = document.createElement('label');
      label.className = 'vm-field-label';
      label.textContent = 'New folder name';
      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'vm-settings-input';
      name.value = folder.name;
      label.append(name);
      group.append(label);
      names.set(folder.key, name);
      const checkboxes: HTMLInputElement[] = [];
      list.append(group);
      for (const move of groupedMoves.get(folder.key)) {
        checkboxes.push(appendMove(group, move, name));
        rendered += 1;
        if (rendered % batchSize === 0) {
          await reportRows();
          if (!isCurrent()) return;
        }
      }
      group.addEventListener('change', () => {
        name.disabled = !checkboxes.some(checkbox => checkbox.checked);
        syncControls();
      });
      name.addEventListener('input', syncControls);
    }
  }

  async function loadPreview() {
    const current = crypto.randomUUID();
    activePreviewId = current;
    loadingPreview = true;
    preview = undefined;
    needsRefresh = false;
    rows.clear();
    names.clear();
    list.replaceChildren();
    list.inert = true;
    const isCurrent = () => current === activePreviewId && dialog.open;
    const report = createProgressReporter(isCurrent);
    report({ stage: 'reading' });
    syncControls();
    try {
      const result = await previewAutoOrganization(scope, allowNewFolders.checked, current, report);
      if (!isCurrent()) return;
      await renderPreview(result, isCurrent, report);
      if (!isCurrent()) return;
      preview = result;
      status.textContent = result.moves.length
        ? 'Review the proposed moves and select the ones to apply.'
        : 'No moves found.';
    } catch (error) {
      if (!isCurrent()) return;
      status.textContent = error instanceof Error ? error.message : 'Could not generate an organization preview.';
    } finally {
      if (isCurrent()) {
        activePreviewId = undefined;
        loadingPreview = false;
        list.inert = false;
        syncControls();
      }
    }
  }

  open.addEventListener('click', () => {
    appliedStatus.textContent = '';
    dialog.showModal();
    void loadPreview();
  });
  refresh.addEventListener('click', () => void loadPreview());

  function abortActivePreview() {
    const id = activePreviewId;
    activePreviewId = undefined;
    if (id) void Promise.resolve(cancelAutoOrganizationPreview(id)).catch(() => {});
  }

  function cancelPreview() {
    if (applying) return;
    abortActivePreview();
    loadingPreview = false;
    dialog.close();
    syncControls();
  }

  cancel.addEventListener('click', cancelPreview);
  window.addEventListener('pagehide', abortActivePreview);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    cancelPreview();
  });
  apply.addEventListener('click', async () => {
    if (!preview || apply.disabled) return;
    const selected = preview.moves.filter(move => rows.get(move).checked);
    const newFolders = preview.newFolders.filter(folder => !names.get(folder.key).disabled)
      .map(folder => ({ ...folder, name: names.get(folder.key).value.trim() }));
    const inputs = [...rows.values(), ...newFolders.map(folder => names.get(folder.key))];
    inputs.forEach(input => { input.disabled = true; });
    applying = true;
    const report = createProgressReporter(() => applying && dialog.open);
    report({ stage: 'validating' });
    syncControls();
    try {
      const moves = selected.map(({ kind, id, destination }) => ({ kind, id, destination }));
      const count = await applyAutoOrganization(scope, preview.revision, moves, newFolders, report);
      dialog.close();
      appliedStatus.textContent = count === 1 ? 'Moved 1 item.' : `Moved ${count} items.`;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not apply the selected moves.';
      needsRefresh = status.textContent.includes('Refresh the preview');
      return;
    } finally {
      applying = false;
      inputs.forEach(input => { input.disabled = false; });
      syncControls();
    }
    onApplied();
  });
}
