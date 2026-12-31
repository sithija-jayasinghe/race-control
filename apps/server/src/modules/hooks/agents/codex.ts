import { PATCH_TOOL, type HookPayload, type IngestedHookEvent } from '@race-control/shared';
import { patchFiles, type PatchFiles } from '../../../lib/patch-files.ts';
import type { AgentAdapter } from './types.ts';

// Codex (https://learn.chatgpt.com/docs/hooks, checked 2026-12-31). Its events look like Claude Code's, except
// that every edit is one `apply_patch` call with the text of the files in it.

/** The fields the server uses. Codex also sends its reply text, and a new version may send more. */
const FIELDS = [
  'session_id',
  'hook_event_name',
  'cwd',
  'permission_mode',
  'agent_id',
  'agent_type',
  'source',
  'model',
  'reason',
  'tool_name',
  'tool_use_id',
];

/** Only a shell command is needed from the input, and only an MCP tool's answer (a claim) from the output. */
function toolFields(toolName: string, input: Record<string, unknown>, response: unknown) {
  return {
    tool_input: toolName === 'Bash' ? { command: input.command } : {},
    ...(toolName.startsWith('mcp__') ? { tool_response: response } : {}),
  };
}

/** The files in a patch. Without the text or the folder its paths start from, there's no telling. */
function readPatch({ command }: Record<string, unknown>, cwd: string | undefined): PatchFiles {
  return typeof command === 'string' && cwd ? patchFiles(command, cwd) : { files: [], unreadable: true };
}

export const codex: AgentAdapter = {
  read<E extends IngestedHookEvent>(_event: E, received: HookPayload<E>) {
    const kept = Object.fromEntries(FIELDS.filter((field) => field in received).map((field) => [field, received[field]]));
    if (!('tool_name' in received)) return { payload: kept as HookPayload<E> };

    const { tool_name, tool_input, tool_response, cwd } = received as unknown as HookPayload<'PostToolUse'>;
    return {
      payload: { ...kept, ...toolFields(tool_name, tool_input, tool_response) } as unknown as HookPayload<E>,
      ...(tool_name === 'Bash' ? { patchesInShell: true } : {}),
      ...(tool_name === PATCH_TOOL ? { patch: readPatch(tool_input, cwd) } : {}),
    };
  },

  reply(event, { permission, additionalContext }) {
    // Codex has no plain "allow": a call nobody stops goes ahead, under Codex's own approval settings.
    const denied = permission?.decision === 'deny' ? permission : null;
    if (!denied && !additionalContext) return null;
    return {
      hookSpecificOutput: {
        hookEventName: event,
        ...(denied ? { permissionDecision: 'deny', permissionDecisionReason: denied.reason } : {}),
        ...(additionalContext ? { additionalContext } : {}),
      },
    };
  },
};
