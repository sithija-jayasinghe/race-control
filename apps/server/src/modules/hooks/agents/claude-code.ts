import type { AgentAdapter } from './types.ts';

/** Claude Code (https://code.claude.com/docs/en/hooks). The server's own payload format is Claude Code's. */
export const claudeCode: AgentAdapter = {
  read: (_event, payload) => ({ payload }),

  reply(event, { permission, additionalContext }) {
    if (!permission && !additionalContext) return null;
    return {
      hookSpecificOutput: {
        hookEventName: event,
        ...(permission ? { permissionDecision: permission.decision, permissionDecisionReason: permission.reason } : {}),
        ...(additionalContext ? { additionalContext } : {}),
      },
    };
  },
};
