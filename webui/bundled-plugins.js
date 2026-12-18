// Trusted build-time registration only. An empty installation exports [].
import {memoryBundle} from './plugins/memory/memory-host.js';
export const bundles=[memoryBundle];
