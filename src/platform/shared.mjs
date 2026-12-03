// Load synchronously: the editor library's hot reload clears CommonJS feature caches.
// An asynchronous ESM-to-CJS load racing that reset fails in Node's module loader.
import { createRequire } from 'node:module';
export default createRequire(import.meta.url)('../../editor-plugin/platform.cjs');
