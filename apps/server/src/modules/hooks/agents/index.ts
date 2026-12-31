import type { Agent } from '@race-control/shared';
import { claudeCode } from './claude-code.ts';
import { codex } from './codex.ts';
import { opencode } from './opencode.ts';
import type { AgentAdapter } from './types.ts';

/** How each agent app's hooks are read and answered. */
export const AGENT_ADAPTERS: Record<Agent, AgentAdapter> = { claude_code: claudeCode, codex, opencode };
