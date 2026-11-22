import type {
  BookmarkRecord, FolderRecord, OrganizationFolder, OrganizationMove, OrganizationPreview,
  OrganizationProgressListener, OrganizationScope
} from '../types';

export type OrganizationBookmark = Pick<BookmarkRecord, 'id' | 'title' | 'folderId'>;
export type OrganizationSource = {
  id: string;
  kind: OrganizationMove['kind'];
  label: string;
  parentId: string | null;
};
export type TitleVectors = ReadonlyMap<string, ArrayLike<number>>;
type TitleSimilarity = (left: string, right: string) => number;

const MIN_FOLDER_SCORE = 0.55;
const MIN_FOLDER_MARGIN = 0.08;
const MIN_GROUP_SCORE = 0.65;

export function folderLineage(folderId: string | null, folders: ReadonlyMap<string, FolderRecord>): FolderRecord[] {
  const lineage: FolderRecord[] = [];
  const seen = new Set<string>();
  let current = folders.get(folderId);
  while (current && !seen.has(current.id)) {
    lineage.push(current);
    seen.add(current.id);
    current = folders.get(current.parentId);
  }
  return lineage;
}

export function getOrganizationSources(
  scope: OrganizationScope, folders: FolderRecord[], bookmarks: OrganizationBookmark[]
): OrganizationSource[] {
  const selectedFolders = new Set(scope.selectedFolderIds);
  const selectedBookmarks = new Set(scope.selectedBookmarkIds);
  const hasSelection = selectedFolders.size > 0 || selectedBookmarks.size > 0;
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  if (scope.folderId !== null && !byId.has(scope.folderId)) {
    throw new Error('The open folder no longer exists. Reopen Organize from another folder.');
  }
  const inScope = (parentId: string | null) => scope.folderId === null
    || folderLineage(parentId, byId).some(folder => folder.id === scope.folderId);

  return [
    ...folders.filter(folder => hasSelection ? selectedFolders.has(folder.id) : inScope(folder.parentId))
      .map(folder => ({ id: folder.id, kind: 'folder' as const, label: folder.name, parentId: folder.parentId ?? null })),
    ...bookmarks.filter(bookmark => hasSelection ? selectedBookmarks.has(bookmark.id) : inScope(bookmark.folderId))
      .map(bookmark => ({ id: bookmark.id, kind: 'bookmark' as const, label: bookmark.title, parentId: bookmark.folderId ?? null }))
  ].sort((a, b) => a.id.localeCompare(b.id));
}

export function organizationRevision(folders: FolderRecord[], sources: OrganizationSource[]): string {
  return JSON.stringify([
    folders.map(folder => [folder.id, folder.name, folder.parentId ?? null]).sort((a, b) => a[0].localeCompare(b[0])),
    sources.filter(source => source.kind === 'bookmark').map(source => [source.id, source.label, source.parentId])
  ]);
}

function createSimilarity(vectors: TitleVectors): TitleSimilarity {
  const norms = new Map<ArrayLike<number>, number>();
  function norm(vector: ArrayLike<number>) {
    const cached = norms.get(vector);
    if (cached !== undefined) return cached;
    let sum = 0;
    for (let i = 0; i < vector.length; i += 1) sum += vector[i] * vector[i];
    const result = Math.sqrt(sum);
    norms.set(vector, result);
    return result;
  }

  return (left, right) => {
    const a = vectors.get(left.trim());
    const b = vectors.get(right.trim());
    if (!a?.length || a.length !== b?.length) return -Infinity;
    const denominator = norm(a) * norm(b);
    if (!(denominator > 0)) return -Infinity;
    if (a === b) return 1;
    let dot = 0;
    for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
    return dot / denominator;
  };
}

export function findBestFolder(
  label: string, candidates: FolderRecord[], vectors: TitleVectors, currentFolder?: FolderRecord
): FolderRecord | undefined {
  return selectBestFolder(label, candidates, createSimilarity(vectors), currentFolder);
}

function selectBestFolder(
  label: string, candidates: FolderRecord[], similarity: TitleSimilarity, currentFolder?: FolderRecord
): FolderRecord | undefined {
  let best: FolderRecord | undefined;
  let bestScore = -Infinity;
  let secondScore = -Infinity;
  for (const folder of candidates) {
    const score = similarity(label, folder.name);
    if (score > bestScore) {
      best = folder;
      secondScore = bestScore;
      bestScore = score;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  const baseline = currentFolder ? similarity(label, currentFolder.name) : -Infinity;
  if (bestScore >= MIN_FOLDER_SCORE && bestScore - Math.max(secondScore, baseline) >= MIN_FOLDER_MARGIN) {
    return best;
  }
}

export function folderNameKey(parentId: string | null, name: string): string {
  return JSON.stringify([parentId, name.trim().toLowerCase()]);
}

interface TitleGroup {
  members: OrganizationSource[];
  titles: Map<string, { count: number; score: number }>;
  folderNames: Set<string>;
}

function addToTitleGroup(group: TitleGroup, source: OrganizationSource, similarity: TitleSimilarity): boolean {
  const title = source.label.trim();
  const folderName = title.toLowerCase();
  if (source.kind === 'folder' && group.folderNames.has(folderName)) return false;

  let pairScores: number[] | undefined;
  let total = similarity(title, title);
  for (const [other, stats] of group.titles) {
    const score = similarity(other, title);
    if (!(score >= MIN_GROUP_SCORE)) return false;
    (pairScores ??= []).push(score);
    total += score * stats.count;
  }

  let index = 0;
  for (const stats of group.titles.values()) stats.score += pairScores[index++];
  const existing = group.titles.get(title);
  if (existing) existing.count += 1;
  else group.titles.set(title, { count: 1, score: total });
  group.members.push(source);
  if (source.kind === 'folder') group.folderNames.add(folderName);
  return true;
}

export async function buildOrganizationPreview(
  scope: OrganizationScope, folders: FolderRecord[], sources: OrganizationSource[], vectors: TitleVectors,
  allowNewFolders = false, onProgress?: OrganizationProgressListener
): Promise<OrganizationPreview> {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const lineages = new Map(folders.map(folder => [folder.id, folderLineage(folder.id, byId)]));
  const occupiedNames = new Set(folders.map(folder => folderNameKey(folder.parentId ?? null, folder.name)));
  const movingFolders = new Set<string>();
  const requiredAncestors = new Set<string>();
  const moves: OrganizationMove[] = [];
  const newFolders: OrganizationFolder[] = [];
  const unmatched: OrganizationSource[] = [];
  const similarity = createSimilarity(vectors);
  const lineage = (id: string | null) => lineages.get(id) ?? [];
  const path = (id: string | null) => lineage(id).map(folder => folder.name).reverse();
  let lastUpdate = Date.now();

  function shouldReport() {
    if (!onProgress || Date.now() - lastUpdate < 100) return false;
    lastUpdate = Date.now();
    return true;
  }

  function yieldToUi() {
    return new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  async function reportAndYield(stage: 'matching' | 'grouping', processed: number, total: number) {
    onProgress?.({ stage, processed, total });
    if (onProgress) await yieldToUi();
  }

  function addMove(source: OrganizationSource, destination: OrganizationMove['destination'], destinationPath: string[], parentId: string | null) {
    moves.push({
      kind: source.kind, id: source.id, label: source.label,
      sourcePath: path(source.parentId), destination, destinationPath
    });
    if (source.kind === 'folder') movingFolders.add(source.id);
    lineage(parentId).forEach(folder => requiredAncestors.add(folder.id));
  }

  await reportAndYield('matching', 0, sources.length);
  for (let index = 0; index < sources.length; index += 1) {
    if (shouldReport()) await reportAndYield('matching', index, sources.length);
    const source = sources[index];
    if (!vectors.has(source.label.trim())) continue;
    if (source.kind === 'folder' && requiredAncestors.has(source.id)) continue;
    const candidates = folders.filter(folder => folder.id !== source.parentId
      && !lineage(folder.id).some(ancestor => movingFolders.has(ancestor.id) || ancestor.id === source.id)
      && (source.kind === 'bookmark' || !occupiedNames.has(folderNameKey(folder.id, source.label))));
    const current = byId.get(source.parentId);
    const match = selectBestFolder(source.label, candidates, similarity, current);

    if (match) {
      addMove(source, { folderId: match.id }, path(match.id), match.id);
      if (source.kind === 'folder') occupiedNames.add(folderNameKey(match.id, source.label));
    } else if (allowNewFolders && (!current || similarity(source.label, current.name) < MIN_FOLDER_SCORE)) {
      unmatched.push(source);
    }
  }
  onProgress?.({ stage: 'matching', processed: sources.length, total: sources.length });

  const groupAncestors = lineage(scope.folderId);
  const groups: TitleGroup[] = [];
  if (unmatched.length >= 2 && !groupAncestors.some(folder => movingFolders.has(folder.id))) {
    await reportAndYield('grouping', 0, unmatched.length);
    for (let index = 0; index < unmatched.length; index += 1) {
      if (shouldReport()) await reportAndYield('grouping', index, unmatched.length);
      const source = unmatched[index];
      if (source.kind === 'folder' && (requiredAncestors.has(source.id)
        || groupAncestors.some(folder => folder.id === source.id))) continue;
      if (!groups.some(group => addToTitleGroup(group, source, similarity))) {
        const group: TitleGroup = { members: [], titles: new Map(), folderNames: new Set() };
        addToTitleGroup(group, source, similarity);
        groups.push(group);
      }
    }
    onProgress?.({ stage: 'grouping', processed: unmatched.length, total: unmatched.length });
  }

  onProgress?.({ stage: 'preparing' });
  if (onProgress) await yieldToUi();
  for (const group of groups) {
    if (group.members.length < 2) continue;
    if (shouldReport()) await yieldToUi();
    let label = '';
    let bestScore = -Infinity;
    for (const [title, stats] of group.titles) {
      if (stats.score > bestScore) {
        label = title;
        bestScore = stats.score;
      }
    }
    let name = label;
    for (let suffix = 2; occupiedNames.has(folderNameKey(scope.folderId, name)); suffix += 1) name = `${label} (${suffix})`;
    occupiedNames.add(folderNameKey(scope.folderId, name));
    const key = `group-${newFolders.length + 1}`;
    newFolders.push({ key, name, parentId: scope.folderId });
    for (const source of group.members) {
      addMove(source, { newFolderKey: key }, [...path(scope.folderId), name], scope.folderId);
    }
  }

  return { revision: organizationRevision(folders, sources), moves, newFolders };
}
