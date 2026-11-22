import { buildOrganizationPreview, getOrganizationSources } from './autoOrganization';
import type { OrganizationBookmark } from './autoOrganization';
import { embedOrganizationTitles } from './organizationEmbeddings';
import type { FolderRecord, OrganizationPreview, OrganizationProgress, OrganizationScope } from '../types';

export interface OrganizationWorkerRequest {
  scope: OrganizationScope;
  folders: FolderRecord[];
  bookmarks: OrganizationBookmark[];
  allowNewFolders: boolean;
}

export type OrganizationWorkerMessage =
  | { progress: OrganizationProgress }
  | { result: OrganizationPreview }
  | { error: string };

function send(message: OrganizationWorkerMessage) {
  globalThis.postMessage(message);
}

globalThis.addEventListener('message', async ({ data }: MessageEvent<OrganizationWorkerRequest>) => {
  try {
    const { scope, folders, bookmarks, allowNewFolders } = data;
    const sources = getOrganizationSources(scope, folders, bookmarks);
    const labels = (folders.length > 0 || (allowNewFolders && sources.length >= 2)) && sources.some(source => source.label.trim())
      ? [...folders.map(folder => folder.name), ...sources.map(source => source.label)]
      : [];
    const report = (progress: OrganizationProgress) => send({ progress });
    const vectors = await embedOrganizationTitles(labels, report);
    send({ result: await buildOrganizationPreview(scope, folders, sources, vectors, allowNewFolders, report) });
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'Could not analyze the bookmarks.' });
  }
}, { once: true });
