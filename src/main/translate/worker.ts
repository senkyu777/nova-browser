import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Отдельный процесс с переводчиком Mozilla (Bergamot, им же переводит Firefox). Сети здесь
 * нет: модели приходят от Nova готовыми. Обёртка из пакета рассчитана на Web Worker, поэтому
 * даём ей то, что она там находит.
 */
const folder = join(__dirname, 'bergamot');
const port = process.parentPort;
const scope = globalThis as unknown as Record<string, unknown>;

Object.assign(scope, {
  self: globalThis,
  location: new URL('file:///bergamot/'),
  postMessage: (message: unknown) => port.postMessage(message),
  addEventListener: (_type: string, heard: (e: { data: unknown }) => void) => void port.on('message', (e) => heard({ data: e.data })),
  importScripts: (name: string) => (0, eval)(readFileSync(join(folder, name), 'utf8')),
  fetch: () => new Response(new Uint8Array(readFileSync(join(folder, 'bergamot-translator-worker.wasm'))), { headers: { 'Content-Type': 'application/wasm' } }),
});
// В служебном процессе Electron этой функции нет.
WebAssembly.instantiateStreaming ??= async (source, imports) => WebAssembly.instantiate(await (await source).arrayBuffer(), imports);
(0, eval)(readFileSync(join(folder, 'translator-worker.js'), 'utf8'));
