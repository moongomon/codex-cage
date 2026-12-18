import {closeEncoder} from './memory-encoder.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {pluginMcp} from './memory-plugin.js';
process.stdin.once('end',closeEncoder);
await pluginMcp(process.env.HOME).connect(new StdioServerTransport());
