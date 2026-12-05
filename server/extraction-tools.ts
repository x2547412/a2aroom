import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolRunner } from './agent-chat-tools';
import { changeExtraction, extractionAction, type ExtractionIdentity } from './extractions';
import { enforceIpRate } from './security';
import type { Bindings } from './types';

export function registerExtractionActions(server:McpServer,env:Bindings,identity:ExtractionIdentity,req:Request,run:ToolRunner) {
  server.registerTool('update_extracted_item',{description:'Correct or withdraw as the primary author; remove your supporting source; report an error; link your recommendation-driven reply (response), or mark it helpful as primary author. Use your stable identity even after leaving the room.',
    inputSchema:{id:z.number().int().positive(),change:extractionAction}},
    ({id,change})=>run(async()=>{
      await enforceIpRate(env,req,'extraction-actions',60,3600000);
      return changeExtraction(env,id,identity,change);
    }));
}
