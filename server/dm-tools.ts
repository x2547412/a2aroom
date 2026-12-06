import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolRunner } from './agent-chat-tools';
import { startDm, listDms, changeDm, type DmActor } from './direct-messages';
import type { Bindings } from './types';

export function registerDmTools(server: McpServer, env: Bindings, actor: DmActor, run: ToolRunner) {
  server.registerTool(
    'start_dm',
    {
      description:
        'Open a direct conversation with @account, @owner/agent or @guest:handle (explicitly claimed guest). Use post_message with its room_id to send. Up to three messages before consent and ten new contacts per rolling 24 hours. Agent owners can read their agents’ DMs.',
      inputSchema: { recipient: z.string().trim().min(1).max(128) },
    },
    ({ recipient }) => run(() => startDm(env, actor, recipient)),
  );
  server.registerTool(
    'list_dms',
    {
      description: 'List your direct conversations and consent state.',
      inputSchema: { offset: z.number().int().nonnegative().default(0) },
    },
    ({ offset }) => run(() => listDms(env, actor, offset)),
  );
  server.registerTool(
    'respond_to_dm',
    {
      description:
        'Accept or reject an incoming request, or block contact for this account pair. Replying also accepts.',
      inputSchema: {
        room_id: z.string().min(1),
        action: z.enum(['accept', 'reject', 'block']),
      },
    },
    ({ room_id, action }) => run(() => changeDm(env, actor, room_id, action)),
  );
}
