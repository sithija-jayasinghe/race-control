import { MCP_SERVER_NAME, PATCH_TOOL, type HookPayload, type IngestedHookEvent } from '@race-control/shared';
import { z } from 'zod';
import { fullPaths, type PatchFiles } from '../../../lib/patch-files.ts';
import { codex } from './codex.ts';
import type { AgentAdapter } from './types.ts';

// OpenCode (https://opencode.ai, checked with 2.7.0 on 2026-12-31). It has plugins instead of hooks, so
// Race Control's own plugin sends these events (packages/shared/src/opencode-plugin.ts). It keeps OpenCode's
// tool names, and works out full paths on the developer's machine. The copy in a project can be older than
// this file, so nothing here trusts it to have left something out.

const FIELDS = ['session_id', 'hook_event_name', 'cwd', 'agent_id', 'agent_type', 'source', 'reason', 'tool_use_id'];

const MCP_PREFIX = `${MCP_SERVER_NAME}_`;
const CLAIM_TOOL = `${MCP_PREFIX}claim`;

/** OpenCode's tools that write the one file in `path`, and what the rest of the server calls them. */
const WRITES: Record<string, string> = { edit: 'Edit', write: 'Write', 'image-generate': 'Write', 'video-generate': 'Write' };

/** Any other tool only leaves its name. */
const OTHERS: Record<string, { name: string; input: (input: Record<string, unknown>) => Record<string, unknown> }> = {
  shell: { name: 'Bash', input: ({ command }) => ({ command }) },
  read: { name: 'Read', input: ({ path }) => ({ file_path: path }) },
  glob: { name: 'Glob', input: ({ pattern, path }) => ({ pattern, path }) },
  grep: { name: 'Grep', input: ({ pattern, path }) => ({ pattern, path }) },
  websearch: { name: 'WebSearch', input: ({ query }) => ({ query }) },
  subagent: { name: 'Agent', input: ({ description, agent }) => ({ description, subagent_type: agent }) },
};

/** The only error the plugin sends. The text of any other can hold output. */
const EXIT_CODE = /^Exit code -?\d{1,5}$/;

const editSchema = z.object({
  /** What a patch touches. */
  files: z.array(z.string()).min(1).optional(),
  /** What the other edits touch. */
  path: z.string().optional(),
  /** The plugin couldn't tell which files the edit touches. */
  unreadable: z.boolean().default(false),
});

function readFiles(input: Record<string, unknown>, cwd: string | undefined): PatchFiles {
  const edit = editSchema.safeParse(input);
  const paths = edit.success && !edit.data.unreadable ? (edit.data.files ?? (edit.data.path ? [edit.data.path] : [])) : [];
  return paths.length > 0 && cwd ? fullPaths(paths, cwd) : { files: [], unreadable: true };
}

/** The call as the rest of the server knows it. An edit nobody can read counts as a patch, which rules stop. */
function readTool(tool: string, input: Record<string, unknown>, cwd: string | undefined) {
  const write = Object.hasOwn(WRITES, tool) ? WRITES[tool]! : null;
  if (write || tool === 'patch') {
    // Images and videos without a path go to OpenCode's own temporary folder.
    if (tool.endsWith('-generate') && input.path === undefined && input.unreadable !== true) return { name: tool, input: {} };
    const patch = readFiles(input, cwd);
    return write && !patch.unreadable
      ? { name: write, input: { file_path: patch.files[0] } }
      : { name: PATCH_TOOL, input: {}, patch };
  }
  if (tool.startsWith(MCP_PREFIX)) return { name: `mcp__${MCP_SERVER_NAME}__${tool.slice(MCP_PREFIX.length)}`, input: {} };
  const other = Object.hasOwn(OTHERS, tool) ? OTHERS[tool]! : null;
  return other ? { name: other.name, input: other.input(input) } : { name: tool, input: {} };
}

export const opencode: AgentAdapter = {
  read<E extends IngestedHookEvent>(_event: E, received: HookPayload<E>) {
    const kept = Object.fromEntries(FIELDS.filter((field) => field in received).map((field) => [field, received[field]]));
    if (!('tool_name' in received)) return { payload: kept as HookPayload<E> };

    const { tool_name, tool_input, tool_response, cwd, error } = received as unknown as HookPayload<'PostToolUse' | 'PostToolUseFailure'>;
    const { name, input, patch } = readTool(tool_name, tool_input, cwd);
    return {
      payload: {
        ...kept,
        tool_name: name,
        tool_input: input,
        ...(tool_name === CLAIM_TOOL ? { tool_response } : {}),
        ...(typeof error === 'string' && EXIT_CODE.test(error) ? { error } : {}),
      } as unknown as HookPayload<E>,
      ...(patch ? { patch } : {}),
    };
  },

  // The plugin reads the same answer as Codex: a refusal, a heads-up, or nothing.
  reply: (event, outcome) => codex.reply(event, outcome),
};
