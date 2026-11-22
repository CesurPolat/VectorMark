import { getEmbeddingProvider } from './embeddingService';
import { getDefaultSettings } from './settingsService';
import type { OrganizationProgressListener } from '../types';

export async function embedOrganizationTitles(labels: string[], onProgress?: OrganizationProgressListener) {
  const titles = Array.from(new Set(labels.map(label => label.trim()).filter(Boolean)));
  const vectors = new Map<string, Float32Array>();
  if (!titles.length) return vectors;

  onProgress?.({ stage: 'embedding', processed: 0, total: titles.length });
  const provider = await getEmbeddingProvider(getDefaultSettings());
  // Separate long titles so a single outlier cannot make the whole batch pad to its length.
  titles.sort((left, right) => left.length - right.length);
  for (let offset = 0; offset < titles.length;) {
    const batch = titles.slice(offset, offset + (titles[offset].length > 180 ? 4 : 24));
    let batchEnd = batch.length;
    while (batchEnd > 1 && batch[batchEnd - 1].length > titles[offset].length + 100) batchEnd -= 1;
    batch.length = batchEnd;
    const result = await provider.embedTexts(batch);
    if (result.vectors.length !== batch.length
      || result.vectors.some(vector => !vector.length || vector.length !== result.dimensions
        || vector.some(value => !Number.isFinite(value)))) {
      throw new Error('The local model returned invalid title embeddings.');
    }
    batch.forEach((title, index) => vectors.set(title, Float32Array.from(result.vectors[index])));
    offset += batch.length;
    onProgress?.({ stage: 'embedding', processed: offset, total: titles.length });
  }
  return vectors;
}
