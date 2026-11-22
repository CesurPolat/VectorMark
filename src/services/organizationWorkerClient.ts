import type { OrganizationPreview, OrganizationProgressListener } from '../types';
import type { OrganizationWorkerMessage, OrganizationWorkerRequest } from './organizationWorker';

export function analyzeOrganization(
  request: OrganizationWorkerRequest, signal: AbortSignal, onProgress?: OrganizationProgressListener
): Promise<OrganizationPreview> {
  return new Promise((resolve, reject) => {
    const abortError = () => new DOMException('Preview cancelled.', 'AbortError');
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const worker = new Worker(chrome.runtime.getURL('organizationWorker.js'), { type: 'module' });
    let timeout: ReturnType<typeof setTimeout>;

    function finish() {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }

    function fail(error: Error) {
      finish();
      reject(error);
    }

    function abort() {
      fail(abortError());
    }

    function resetTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => fail(new Error('Bookmark analysis stopped responding. Retry the preview or open it from a smaller folder.')), 60_000);
    }

    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<OrganizationWorkerMessage>) => {
      if ('progress' in data) {
        resetTimeout();
        onProgress?.(data.progress);
      } else if ('result' in data) {
        finish();
        resolve(data.result);
      } else {
        fail(new Error(data.error));
      }
    };
    worker.onerror = event => fail(new Error(event.message || 'The bookmark analysis worker could not start.'));
    worker.onmessageerror = () => fail(new Error('Could not read the bookmark analysis result.'));
    try {
      resetTimeout();
      worker.postMessage(request);
    } catch (error) {
      finish();
      reject(error);
    }
  });
}
