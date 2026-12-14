import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {MemoryService,searchServer} from './memory-mcp.js';
await searchServer(new MemoryService(process.env.HOME)).connect(new StdioServerTransport());
