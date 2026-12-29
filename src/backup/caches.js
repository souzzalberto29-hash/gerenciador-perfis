/** Pastas que o Chromium refaz sozinho. Só valem no lugar exato: uma extensão pode ter uma pasta "Cache" que é dela. */
const ROOT = new Set([
  'BrowserMetrics', 'DeferredBrowserMetrics', 'Crashpad', 'ShaderCache', 'GrShaderCache', 'GraphiteDawnCache',
  'component_crx_cache', 'extensions_crx_cache',
]);
const IN_PROFILE = new Set([
  'Cache', 'Code Cache', 'Media Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  // Só os arquivos guardados pelos sites. O resto de "Service Worker" fica: sem ele o site perde o registro.
  'Service Worker/CacheStorage',
]);
/** Marca de "em uso": existe só com o navegador aberto. */
const LOCKFILE = 'lockfile';

/** @param {string} relative caminho dentro da pasta do perfil, com "/" */
export function isLeftOut(relative) {
  if (relative === LOCKFILE || ROOT.has(relative)) return true;
  const [first, ...rest] = relative.split('/');
  return (first === 'Default' || /^Profile \d+$/.test(first)) && IN_PROFILE.has(rest.join('/'));
}
