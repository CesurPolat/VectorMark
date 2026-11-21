const DATABASE_MESSAGE = 'vectormark-database-request';
const DATABASE_PROGRESS = 'vectormark-database-progress';

export function createDatabaseClient<T extends Record<string, any>>(local: T, api: typeof chrome): T {
  const privateFirefox = api.runtime.getManifest().browser_specific_settings != null
    && api.extension.inIncognitoContext;
  if (!privateFirefox) return local;

  return new Proxy(local, {
    get(target, method: string) {
      if (typeof target[method] !== 'function') return target[method];
      return (...args: unknown[]) => new Promise((resolve, reject) => {
        const onProgress = args.at(-1);
        const progressId = typeof onProgress === 'function' ? crypto.randomUUID() : undefined;
        const handleProgress: Parameters<typeof api.runtime.onMessage.addListener>[0] = (message, sender) => {
          if (sender.id === api.runtime.id && message?.type === DATABASE_PROGRESS && message.progressId === progressId) {
            if (typeof onProgress === 'function') onProgress(message.progress);
          }
        };
        if (progressId) {
          args.pop();
          api.runtime.onMessage.addListener(handleProgress);
        }
        api.runtime.sendMessage({ type: DATABASE_MESSAGE, method, args, progressId }, response => {
          if (progressId) api.runtime.onMessage.removeListener(handleProgress);
          const transportError = api.runtime.lastError;
          if (transportError) {
            reject(new Error(transportError.message || 'Database background is unavailable.'));
          } else if (!response?.ok) {
            reject(new Error(response?.error || 'Could not access the bookmark database.'));
          } else {
            resolve(response.value);
          }
        });
      });
    }
  });
}

export function registerDatabaseBridge(local: Record<string, any>, api: typeof chrome) {
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== DATABASE_MESSAGE) return;
    // Content scripts and arbitrary web pages cannot invoke database mutations.
    if (sender.id !== api.runtime.id || !sender.url?.startsWith(api.runtime.getURL(''))
      || !Object.prototype.hasOwnProperty.call(local, message.method)
      || typeof local[message.method] !== 'function' || !Array.isArray(message.args)) {
      sendResponse({ ok: false, error: 'Invalid database request.' });
      return;
    }

    const args = [...message.args];
    if (typeof message.progressId === 'string' && message.progressId) {
      args.push((progress: unknown) => {
        api.runtime.sendMessage({ type: DATABASE_PROGRESS, progressId: message.progressId, progress }, () => {
          void api.runtime.lastError;
        });
      });
    }
    Promise.resolve().then(() => local[message.method](...args)).then(
      value => sendResponse({ ok: true, value: value ?? null }),
      error => sendResponse({ ok: false, error:
        error?.name === 'DatabaseClosedError' || error?.name === 'InvalidStateError'
          ? 'Firefox cannot access the bookmark database in this browsing mode. Open a normal Firefox window; Always use private browsing mode is not supported.'
          : String(error?.message || 'Database operation failed.') })
    );
    return true;
  });
}
