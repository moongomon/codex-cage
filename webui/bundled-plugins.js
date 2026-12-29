import {supervisorBundle} from './plugins/supervisor/host.js';
import {redactBundle} from './plugins/redact/host.js';
// Trusted build-time registration only. An empty installation exports [].
import {memoryBundle} from './plugins/memory/memory-host.js';
import {roomsBundle} from './plugins/rooms/host.js';
export const bundles=[memoryBundle,roomsBundle,redactBundle,supervisorBundle];
