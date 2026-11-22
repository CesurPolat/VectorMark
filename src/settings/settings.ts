import $ from 'jquery';
import '@fortawesome/fontawesome-free/js/all.min.js';
// @ts-ignore
import 'bulma/css/bulma.min.css';

import {
  createFolder,
  listFolders,
  saveOrUpdateBookmarkByUrl,
  resolveBookmarkIconPayload
} from '../services/dbService';

import {exportDatabase, importDatabaseReplace, normalizeLegacyIconsToBase64} from '../services/dbMaintenanceService';
import { rebuildEmbeddingIndex } from '../services/embeddingIndexService';
import { bindOrganizationDialog } from './organizationDialog';
import { DEFAULT_POPUP_SHORTCUT, DEFAULT_SIDE_PANEL_SHORTCUT, normalizeShortcut, shortcutFromKeyboardEvent } from '../services/shortcutService';

import {
  getSettings,
  updateSettings,
  getDefaultSettings
} from '../services/settingsService';
import {
  downloadTextFile,
  getChromeBookmarkTree,
  flattenChromeBookmarkTree,
  parseBookmarkJsonImport,
  parseNetscapeBookmarkHtml,
  folderMapKey
} from '../sidepanel/sidepanel-utils';
import type {
  BookmarkImportItem,
  EmbeddingRebuildProgress,
  IconPayload,
  IconStorageMode,
  NormalizeIconsProgress,
  Settings
} from '../types';

interface SettingsPageState {
  settingsBusy: boolean;
  openInNewTab: boolean;
  autoClassifyNewBookmarks: boolean;
  sidePanelShortcut: string;
  popupShortcut: string;
  pageSize: number;
  viewMode: Settings['viewMode'];
  iconStorageMode: IconStorageMode;
  bookmarkSortBy: Settings['bookmarkSortBy'];
  bookmarkSortDir: Settings['bookmarkSortDir'];
  folderSortBy: Settings['folderSortBy'];
  folderSortDir: Settings['folderSortDir'];
  semanticSearchEnabled: boolean;
  embeddingProvider: Settings['embeddingProvider'];
  embeddingLocalModel: string;
  embeddingOpenAiModel: string;
  embeddingOpenAiApiKey: string;
  embeddingVectorDimensions: number;
}

const state: SettingsPageState = {
  settingsBusy: false,
  openInNewTab: true,
  autoClassifyNewBookmarks: true,
  sidePanelShortcut: DEFAULT_SIDE_PANEL_SHORTCUT,
  popupShortcut: DEFAULT_POPUP_SHORTCUT,
  pageSize: 40,
  viewMode: 'list',
  iconStorageMode: 'base64',
  bookmarkSortBy: 'updatedAt',
  bookmarkSortDir: 'desc',
  folderSortBy: 'name',
  folderSortDir: 'asc',
  semanticSearchEnabled: false,
  embeddingProvider: 'local',
  embeddingLocalModel: 'all-MiniLM-L6-v2',
  embeddingOpenAiModel: 'text-embedding-3-small',
  embeddingOpenAiApiKey: '',
  embeddingVectorDimensions: 384
};

let $status;
let $feedback;
let $openNewTabToggle;
let $autoClassifyBookmarksToggle;
let $sidePanelShortcutInput;
let $sidePanelShortcutResetBtn;
let $pageSizeSelect;
let $iconStorageModeSelect;
let $closePageBtn;
let $dbExportBtn;
let $dbImportBtn;
let $dbImportInput;
let $bookmarkImportChromeBtn;
let $bookmarkImportJsonBtn;
let $bookmarkImportHtmlBtn;
let $bookmarkJsonInput;
let $bookmarkHtmlInput;
let $normalizeIconsBtn;
let $embeddingProviderSelect;
let $semanticSearchToggle;
let $embeddingLocalModelInput;
let $embeddingOpenAiModelInput;
let $embeddingOpenAiKeyInput;
let $embeddingRebuildBtn;
let $embeddingRebuildProgressWrap;
let $embeddingRebuildProgress;
let $embeddingRebuildLabel;
let $embeddingRebuildCount;

$(document).ready(async () => {
  cacheDom();
  bindEvents();
  bindOrganizationDialog(() => {
    void chrome.runtime.sendMessage({ type: 'vectormark-organization-applied' }).catch(() => {});
  });
  await loadSettings();
});

function cacheDom() {
  $status = $('#settings-status');
  $feedback = $('#settings-feedback');
  $openNewTabToggle = $('#open-new-tab-toggle');
  $autoClassifyBookmarksToggle = $('#auto-classify-bookmarks-toggle');
  $sidePanelShortcutInput = $('#side-panel-shortcut-input');
  $sidePanelShortcutResetBtn = $('#side-panel-shortcut-reset-btn');
  $pageSizeSelect = $('#page-size-select');
  $iconStorageModeSelect = $('#icon-storage-mode-select');
  $closePageBtn = $('#close-page-btn');
  $dbExportBtn = $('#db-export-btn');
  $dbImportBtn = $('#db-import-btn');
  $dbImportInput = $('#db-import-input');
  $bookmarkImportChromeBtn = $('#bookmark-import-chrome-btn');
  $bookmarkImportJsonBtn = $('#bookmark-import-json-btn');
  $bookmarkImportHtmlBtn = $('#bookmark-import-html-btn');
  $bookmarkJsonInput = $('#bookmark-json-input');
  $bookmarkHtmlInput = $('#bookmark-html-input');
  $normalizeIconsBtn = $('#normalize-icons-btn');
  $embeddingProviderSelect = $('#embedding-provider-select');
  $semanticSearchToggle = $('#semantic-search-toggle');
  $embeddingLocalModelInput = $('#embedding-local-model-input');
  $embeddingOpenAiModelInput = $('#embedding-openai-model-input');
  $embeddingOpenAiKeyInput = $('#embedding-openai-key-input');
  $embeddingRebuildBtn = $('#embedding-rebuild-btn');
  $embeddingRebuildProgressWrap = $('#embedding-rebuild-progress-wrap');
  $embeddingRebuildProgress = $('#embedding-rebuild-progress');
  $embeddingRebuildLabel = $('#embedding-rebuild-label');
  $embeddingRebuildCount = $('#embedding-rebuild-count');
}

function bindEvents() {
  $closePageBtn.on('click', () => {
    window.close();
  });
  $('#settings-feedback-dismiss').on('click', () => setStatus('', false));

  $autoClassifyBookmarksToggle.on('change', async () => {
    const enabled = $autoClassifyBookmarksToggle.prop('checked') === true;
    $autoClassifyBookmarksToggle.prop('disabled', true);
    try {
      const saved = await updateSettings({ autoClassifyNewBookmarks: enabled });
      state.autoClassifyNewBookmarks = saved.autoClassifyNewBookmarks;
      setStatus(enabled ? 'Automatic classification enabled.' : 'Automatic classification disabled.', false);
    } catch (error) {
      console.error('Error saving automatic classification setting:', error);
      setStatus('Could not save automatic classification.', true);
    } finally {
      $autoClassifyBookmarksToggle.prop('checked', state.autoClassifyNewBookmarks).prop('disabled', false);
    }
  });

  $openNewTabToggle.on('change', async () => {
    const nextOpenInNewTab = $openNewTabToggle.prop('checked');
    state.openInNewTab = nextOpenInNewTab;

    try {
      await persistSettings();
      setStatus('Behavior setting saved.', false);
    } catch (error) {
      console.error('Error saving openInNewTab setting:', error);
      state.openInNewTab = !nextOpenInNewTab;
      syncSettingsControls();
      setStatus('Could not save link behavior.', true);
    }
  });

  bindShortcutControls($sidePanelShortcutInput, $sidePanelShortcutResetBtn, 'sidePanelShortcut', DEFAULT_SIDE_PANEL_SHORTCUT);
  bindShortcutControls($('#popup-shortcut-input'), $('#popup-shortcut-reset-btn'), 'popupShortcut', DEFAULT_POPUP_SHORTCUT);

  $pageSizeSelect.on('change', async () => {
    const nextPageSize = Number($pageSizeSelect.val());

    if (!Number.isFinite(nextPageSize)) {
      return;
    }

    const previousPageSize = state.pageSize;
    state.pageSize = Math.min(250, Math.max(1, Math.floor(nextPageSize)));

    try {
      await persistSettings();
      setStatus('Page size updated.', false);
    } catch (error) {
      console.error('Error saving page size setting:', error);
      state.pageSize = previousPageSize;
      syncSettingsControls();
      setStatus('Could not save page size.', true);
    }
  });

  $iconStorageModeSelect.on('change', async () => {
    const nextMode = String($iconStorageModeSelect.val() ?? '').trim() === 'url' ? 'url' : 'base64';
    const previousMode = state.iconStorageMode;
    state.iconStorageMode = nextMode;

    try {
      await persistSettings();
      setStatus('Icon storage mode saved.', false);
    } catch (error) {
      console.error('Error saving icon storage mode:', error);
      state.iconStorageMode = previousMode;
      syncSettingsControls();
      setStatus('Could not save icon storage mode.', true);
    }
  });

  $dbExportBtn.on('click', handleDbExport);
  $dbImportBtn.on('click', () => $dbImportInput.trigger('click'));
  $dbImportInput.on('change', handleDbImportChange);

  $bookmarkImportChromeBtn.on('click', handleChromeBookmarkImport);
  $bookmarkImportJsonBtn.on('click', () => $bookmarkJsonInput.trigger('click'));
  $bookmarkJsonInput.on('change', handleBookmarkJsonImportChange);
  $bookmarkImportHtmlBtn.on('click', () => $bookmarkHtmlInput.trigger('click'));
  $bookmarkHtmlInput.on('change', handleBookmarkHtmlImportChange);
  $normalizeIconsBtn.on('click', handleNormalizeIcons);
  $embeddingProviderSelect.on('change', async () => {
    const nextProvider = String($embeddingProviderSelect.val() ?? '').trim() === 'openai'
      ? 'openai'
      : 'local';
    const previousProvider = state.embeddingProvider;
    state.embeddingProvider = nextProvider;

    try {
      await persistSettings();
      syncEmbeddingProviderControls();
      setStatus('Embedding provider saved.', false);
    } catch (error) {
      console.error('Error saving embedding provider:', error);
      state.embeddingProvider = previousProvider;
      syncSettingsControls();
      setStatus('Could not save embedding provider.', true);
    }
  });

  $semanticSearchToggle.on('change', async () => {
    const nextEnabled = $semanticSearchToggle.prop('checked');
    state.semanticSearchEnabled = nextEnabled;

    try {
      await persistSettings();
      setStatus('Semantic search setting saved.', false);
    } catch (error) {
      console.error('Error saving semantic search setting:', error);
      state.semanticSearchEnabled = !nextEnabled;
      syncSettingsControls();
      setStatus('Could not save semantic search setting.', true);
    }
  });

  $embeddingLocalModelInput.on('change', async () => {
    const nextValue = String($embeddingLocalModelInput.val() ?? '').trim();
    const previousValue = state.embeddingLocalModel;
    state.embeddingLocalModel = nextValue || previousValue;

    try {
      await persistSettings();
      setStatus('Local model name saved.', false);
    } catch (error) {
      console.error('Error saving local model name:', error);
      state.embeddingLocalModel = previousValue;
      syncSettingsControls();
      setStatus('Could not save local model name.', true);
    }
  });

  $embeddingOpenAiModelInput.on('change', async () => {
    const nextValue = String($embeddingOpenAiModelInput.val() ?? '').trim();
    const previousValue = state.embeddingOpenAiModel;
    state.embeddingOpenAiModel = nextValue || previousValue;

    try {
      await persistSettings();
      setStatus('OpenAI model name saved.', false);
    } catch (error) {
      console.error('Error saving OpenAI model name:', error);
      state.embeddingOpenAiModel = previousValue;
      syncSettingsControls();
      setStatus('Could not save OpenAI model name.', true);
    }
  });

  $embeddingOpenAiKeyInput.on('change', async () => {
    const nextValue = String($embeddingOpenAiKeyInput.val() ?? '').trim();
    const previousValue = state.embeddingOpenAiApiKey;
    state.embeddingOpenAiApiKey = nextValue;

    try {
      await persistSettings();
      setStatus('OpenAI API key saved.', false);
    } catch (error) {
      console.error('Error saving OpenAI API key:', error);
      state.embeddingOpenAiApiKey = previousValue;
      syncSettingsControls();
      setStatus('Could not save OpenAI API key.', true);
    }
  });

  $embeddingRebuildBtn.on('click', handleEmbeddingRebuild);
}

function bindShortcutControls($input, $reset, key: 'sidePanelShortcut' | 'popupShortcut', fallback: string) {
  let saving = false;
  const save = async (value: string) => {
    if (saving) return;
    saving = true;
    const previous = state[key];
    state[key] = normalizeShortcut(value, fallback);
    try {
      await persistSettings();
      setStatus('Keyboard shortcut saved.', false);
    } catch (error) {
      state[key] = previous;
      syncSettingsControls();
      setStatus(error instanceof Error ? error.message : 'Could not save keyboard shortcut.', true);
    } finally {
      saving = false;
    }
  };
  $input.on('keydown', event => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    if (event.key === 'Escape') {
      $input.trigger('blur');
      return;
    }
    if (event.repeat) return;
    const value = shortcutFromKeyboardEvent(event.originalEvent as KeyboardEvent);
    if (value) void save(value);
  });
  $reset.on('click', () => { void save(fallback); });
}

async function loadSettings() {
  try {
    const settings = await getSettings();
    applySavedSettings(settings);
  } catch (error) {
    console.error('Error loading settings:', error);
    applySavedSettings(getDefaultSettings());
    setStatus('Could not load saved settings.', true);
  }

  syncSettingsControls();
}

function applySavedSettings(saved: Settings) {
  state.openInNewTab = saved.openInNewTab;
  state.autoClassifyNewBookmarks = saved.autoClassifyNewBookmarks;
  state.sidePanelShortcut = normalizeShortcut(saved.sidePanelShortcut);
  state.popupShortcut = normalizeShortcut(saved.popupShortcut, DEFAULT_POPUP_SHORTCUT);
  state.pageSize = saved.pageSize;
  state.viewMode = saved.viewMode === 'grid' ? 'grid' : 'list';
  state.iconStorageMode = saved.iconStorageMode;
  state.bookmarkSortBy = saved.bookmarkSortBy;
  state.bookmarkSortDir = saved.bookmarkSortDir;
  state.folderSortBy = saved.folderSortBy;
  state.folderSortDir = saved.folderSortDir;
  state.semanticSearchEnabled = saved.semanticSearchEnabled;
  state.embeddingProvider = saved.embeddingProvider;
  state.embeddingLocalModel = saved.embeddingLocalModel;
  state.embeddingOpenAiModel = saved.embeddingOpenAiModel;
  state.embeddingOpenAiApiKey = saved.embeddingOpenAiApiKey;
  state.embeddingVectorDimensions = saved.embeddingVectorDimensions;
}

function syncSettingsControls() {
  $openNewTabToggle.prop('checked', state.openInNewTab);
  $autoClassifyBookmarksToggle.prop('checked', state.autoClassifyNewBookmarks);
  $sidePanelShortcutInput.val(state.sidePanelShortcut);
  $('#popup-shortcut-input').val(state.popupShortcut);
  $pageSizeSelect.val(String(state.pageSize));
  $iconStorageModeSelect.val(state.iconStorageMode === 'url' ? 'url' : 'base64');
  $embeddingProviderSelect.val(state.embeddingProvider);
  $semanticSearchToggle.prop('checked', state.semanticSearchEnabled);
  $embeddingLocalModelInput.val(state.embeddingLocalModel);
  $embeddingOpenAiModelInput.val(state.embeddingOpenAiModel);
  $embeddingOpenAiKeyInput.val(state.embeddingOpenAiApiKey);
  syncEmbeddingProviderControls();
}

function syncEmbeddingProviderControls() {
  const isOpenAi = state.embeddingProvider === 'openai';
  $('#embedding-local-fields').prop('hidden', isOpenAi);
  $('#embedding-openai-fields').prop('hidden', !isOpenAi);
  $embeddingOpenAiModelInput.prop('disabled', state.settingsBusy || !isOpenAi);
  $embeddingOpenAiKeyInput.prop('disabled', state.settingsBusy || !isOpenAi);
  $embeddingLocalModelInput.prop('disabled', state.settingsBusy || isOpenAi);
}

function getSettingsPayload(): Omit<Settings, 'autoClassifyNewBookmarks'> {
  return {
    openInNewTab: state.openInNewTab,
    sidePanelShortcut: state.sidePanelShortcut,
    popupShortcut: state.popupShortcut,
    pageSize: state.pageSize,
    viewMode: state.viewMode,
    iconStorageMode: state.iconStorageMode,
    bookmarkSortBy: state.bookmarkSortBy,
    bookmarkSortDir: state.bookmarkSortDir,
    folderSortBy: state.folderSortBy,
    folderSortDir: state.folderSortDir,
    manualOrderEnabled: false,
    semanticSearchEnabled: state.semanticSearchEnabled,
    embeddingProvider: state.embeddingProvider,
    embeddingLocalModel: state.embeddingLocalModel,
    embeddingOpenAiModel: state.embeddingOpenAiModel,
    embeddingOpenAiApiKey: state.embeddingOpenAiApiKey,
    embeddingVectorDimensions: state.embeddingVectorDimensions
  };
}

async function persistSettings() {
  const saved = await updateSettings(getSettingsPayload());
  applySavedSettings(saved);
  syncSettingsControls();
}

function setStatus(message: string, isError: boolean) {
  $feedback.prop('hidden', !message).toggleClass('is-error', isError);
  $status.text(message);
}

function setEmbeddingRebuildProgressVisible(isVisible: boolean) {
  if (isVisible) {
    $embeddingRebuildProgressWrap.removeClass('is-hidden');
  } else {
    $embeddingRebuildProgressWrap.addClass('is-hidden');
  }
}

function updateEmbeddingRebuildProgress(label: string, processed: number, total: number) {
  $embeddingRebuildLabel.text(label);

  if (!Number.isFinite(total) || total <= 0) {
    $embeddingRebuildProgress.prop('value', 0);
    $embeddingRebuildCount.text('');
    return;
  }

  const percent = Math.min(100, Math.round((processed / total) * 100));
  $embeddingRebuildProgress.prop('value', percent);
  $embeddingRebuildCount.text(`${processed}/${total}`);
}

function setSettingsBusy(isBusy) {
  state.settingsBusy = isBusy;

  $dbExportBtn.prop('disabled', isBusy);
  $dbImportBtn.prop('disabled', isBusy);
  $bookmarkImportChromeBtn.prop('disabled', isBusy);
  $bookmarkImportJsonBtn.prop('disabled', isBusy);
  $bookmarkImportHtmlBtn.prop('disabled', isBusy);
  $normalizeIconsBtn.prop('disabled', isBusy);
  $openNewTabToggle.prop('disabled', isBusy);
  $pageSizeSelect.prop('disabled', isBusy);
  $iconStorageModeSelect.prop('disabled', isBusy);
  $embeddingProviderSelect.prop('disabled', isBusy);
  $semanticSearchToggle.prop('disabled', isBusy);
  syncEmbeddingProviderControls();
  $embeddingRebuildBtn.prop('disabled', isBusy);
}

async function handleEmbeddingRebuild() {
  setSettingsBusy(true);
  setStatus('Rebuilding embedding index...', false);
  setEmbeddingRebuildProgressVisible(true);
  updateEmbeddingRebuildProgress('Preparing index...', 0, 0);

  try {
    let lastProgressRenderAt = 0;

    await rebuildEmbeddingIndex({
      onProgress: (progress: EmbeddingRebuildProgress) => {
        const now = Date.now();

        if (progress.stage !== 'done' && now - lastProgressRenderAt < 120) {
          return;
        }

        lastProgressRenderAt = now;

        if (progress.stage === 'start') {
          updateEmbeddingRebuildProgress('Preparing index...', 0, progress.total);
          return;
        }

        if (progress.stage === 'batch') {
          updateEmbeddingRebuildProgress('Rebuilding embeddings...', progress.processed, progress.total);
          return;
        }

        if (progress.stage === 'done') {
          const label = progress.total === 0 ? 'No bookmarks to index.' : 'Embedding index ready.';
          updateEmbeddingRebuildProgress(label, progress.processed, progress.total);
        }
      }
    });
    setStatus('Embedding index rebuilt.', false);
  } catch (error) {
    console.error('Failed to rebuild embedding index:', error);
    setStatus('Failed to rebuild embedding index.', true);
    updateEmbeddingRebuildProgress('Embedding index rebuild failed.', 0, 0);
  } finally {
    setSettingsBusy(false);
  }
}

async function handleDbExport() {
  setSettingsBusy(true);
  setStatus('Preparing DB export...', false);

  try {
    const payload = await exportDatabase();
    const filename = `vectormark-db-${new Date().toISOString().replaceAll(':', '-').split('.')[0]}.json`;
    downloadTextFile(filename, JSON.stringify(payload, null, 2), 'application/json');
    setStatus('DB export completed.', false);
  } catch (error) {
    console.error('DB export failed:', error);
    setStatus(error?.message || 'DB export failed.', true);
  } finally {
    setSettingsBusy(false);
  }
}

async function handleDbImportChange(event: JQuery.ChangeEvent) {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  $dbImportInput.val('');

  if (!file) {
    return;
  }

  const confirmed = window.confirm('DB import replace will delete current saved data. Continue?');

  if (!confirmed) {
    return;
  }

  setSettingsBusy(true);
  setStatus('Importing DB...', false);

  try {
    const text = await file.text();
    const result = await importDatabaseReplace(text);
    await loadSettings();
    setStatus(`DB imported. Folders: ${result.folders}, Bookmarks: ${result.bookmarks}.`, false);
  } catch (error) {
    console.error('DB import failed:', error);
    setStatus(error?.message || 'DB import failed.', true);
  } finally {
    setSettingsBusy(false);
  }
}

async function handleChromeBookmarkImport() {
  setSettingsBusy(true);
  setStatus('Reading browser bookmarks...', false);

  try {
    const tree = await getChromeBookmarkTree();
    const parsed = flattenChromeBookmarkTree(tree);
    const result = await importNormalizedBookmarks(parsed);
    setStatus(`Imported browser bookmarks. Created ${result.created}, updated ${result.updated}, skipped ${result.skipped}.`, false);
  } catch (error) {
    console.error('Browser bookmark import failed:', error);
    setStatus(error?.message || 'Browser bookmark import failed.', true);
  } finally {
    setSettingsBusy(false);
  }
}

async function handleBookmarkJsonImportChange(event: JQuery.ChangeEvent) {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  $bookmarkJsonInput.val('');

  if (!file) {
    return;
  }

  setSettingsBusy(true);
  setStatus('Importing bookmarks from JSON...', false);

  try {
    const raw = JSON.parse(await file.text());
    const parsed = parseBookmarkJsonImport(raw);
    const result = await importNormalizedBookmarks(parsed);
    setStatus(`JSON import done. Created: ${result.created}, Updated: ${result.updated}, Skipped: ${result.skipped}.`, false);
  } catch (error) {
    console.error('JSON import failed:', error);
    setStatus(error?.message || 'JSON import failed.', true);
  } finally {
    setSettingsBusy(false);
  }
}

async function handleBookmarkHtmlImportChange(event: JQuery.ChangeEvent) {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  $bookmarkHtmlInput.val('');

  if (!file) {
    return;
  }

  setSettingsBusy(true);
  setStatus('Importing bookmarks from Netscape HTML...', false);

  try {
    const html = await file.text();
    const parsed = parseNetscapeBookmarkHtml(html);
    const result = await importNormalizedBookmarks(parsed);
    setStatus(`HTML import done. Created: ${result.created}, Updated: ${result.updated}, Skipped: ${result.skipped}.`, false);
  } catch (error) {
    console.error('HTML import failed:', error);
    setStatus(error?.message || 'HTML import failed.', true);
  } finally {
    setSettingsBusy(false);
  }
}

async function handleNormalizeIcons() {
  const modeLabel = state.iconStorageMode === 'url' ? 'URL + hash' : 'Base64';
  const confirmed = window.confirm(`Normalize icons will use ${modeLabel} mode, merge duplicates, and remove unused icon rows. Continue?`);

  if (!confirmed) {
    return;
  }

  setSettingsBusy(true);
  setStatus(`Normalizing icons (${modeLabel})...`, false);

  try {
    let lastProgressRenderAt = 0;

    const summary = await normalizeLegacyIconsToBase64({
      storageMode: state.iconStorageMode,
      onProgress: (progress: NormalizeIconsProgress) => {
        const now = Date.now();

        if (progress.stage !== 'done' && now - lastProgressRenderAt < 120) {
          return;
        }

        lastProgressRenderAt = now;

        if (progress.stage === 'convert') {
          setStatus(
            `Normalizing icons... ${progress.processed}/${progress.total} processed${progress.failed ? `, failed: ${progress.failed}` : ''}`,
            false
          );
          return;
        }

        if (progress.stage === 'merge') {
          setStatus('Normalizing icons... merging duplicates and updating references...', false);
          return;
        }

        if (progress.stage === 'start') {
          setStatus('Normalizing icons... preparing data...', false);
        }
      }
    });

    setStatus(
      `Icon normalization done. Total: ${summary.total}, Converted: ${summary.converted}, Reattached: ${summary.reattached}, Detached: ${summary.detached}, Deleted: ${summary.deleted}, Failed: ${summary.failed}.`,
      false
    );
  } catch (error) {
    console.error('Icon normalization failed:', error);
    setStatus(error?.message || 'Icon normalization failed.', true);
  } finally {
    setSettingsBusy(false);
  }
}

async function importNormalizedBookmarks(items: BookmarkImportItem[]) {
  const folderMap = new Map<string, string>();
  const iconDataByDomain = new Map<string, IconPayload>();

  const existingFolders = await listFolders();
  existingFolders.forEach((folder) => {
    folderMap.set(folderMapKey(folder.parentId ?? null, folder.name), folder.id);
  });

  const summary = {
    created: 0,
    updated: 0,
    skipped: 0,
    errors: 0
  };

  for (const item of items) {
    const url = String(item.url ?? '').trim();

    if (!url || !/^https?:/i.test(url)) {
      summary.skipped += 1;
      continue;
    }

    const title = String(item.title ?? '').trim() || url;
    const folderPath = String(item.folderPath ?? '').trim();
    const folderId = await resolveFolderId(folderPath, folderMap);
    const iconPayload = await resolveBookmarkIconPayload(url, '', {
      domainCache: iconDataByDomain,
      storageMode: state.iconStorageMode,
      skipPageHtmlLookup: true
    });

    try {
      const result = await saveOrUpdateBookmarkByUrl(
        title,
        url,
        folderId,
        iconPayload
      );

      if (result.action === 'created') {
        summary.created += 1;
      } else {
        summary.updated += 1;
      }
    } catch (error) {
      console.error('Error importing bookmark:', error, item);
      summary.errors += 1;
    }
  }

  return summary;
}

async function resolveFolderId(folderPath: string, folderMap: Map<string, string>) {
  const normalizedPath = String(folderPath ?? '').trim();

  if (!normalizedPath) {
    return null;
  }

  const segments = normalizedPath
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return null;
  }

  let parentId = null;

  for (const segment of segments) {
    const key = folderMapKey(parentId, segment);

    if (folderMap.has(key)) {
      parentId = folderMap.get(key);
      continue;
    }

    const folder = await createFolder(segment, parentId);
    folderMap.set(key, folder.id);
    parentId = folder.id;
  }

  return parentId;
}
