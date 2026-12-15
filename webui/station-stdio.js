import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {stationServer} from './station-mcp.js';
await stationServer(process.argv[2]).connect(new StdioServerTransport());
