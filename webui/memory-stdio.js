import {closeEncoder} from './memory-encoder.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {MemoryService,searchServer} from './memory-mcp.js';
process.stdin.once('end',closeEncoder);
await searchServer(new MemoryService(process.env.HOME)).connect(new StdioServerTransport());
