import { TOKEN_ENV_VAR } from './hooks.ts';

// How an agent connects to Race Control's MCP server (SPEC section 12). Like the hook settings, these
// only name the token's environment variable, so the files can be committed.

/** What the server is called in an agent's settings. Tools show up as `mcp__race-control__…`, `mcp__race_control__…` in Codex and `race-control_…` in OpenCode. */
export const MCP_SERVER_NAME = 'race-control';

/** Claude Code's `.mcp.json`. */
export function buildClaudeMcpSettings(mcpUrl: string) {
  return {
    mcpServers: {
      [MCP_SERVER_NAME]: { type: 'http' as const, url: mcpUrl, headers: { Authorization: `Bearer \${${TOKEN_ENV_VAR}}` } },
    },
  };
}

/** The part of Codex's `config.toml`. A JSON string is also a valid TOML string. */
export function buildCodexMcpSettings(mcpUrl: string): string {
  return [`[mcp_servers.${MCP_SERVER_NAME}]`, `url = ${JSON.stringify(mcpUrl)}`, `bearer_token_env_var = "${TOKEN_ENV_VAR}"`].join('\n');
}

/** OpenCode's `opencode.jsonc`. Without `oauth: false` it would try to sign in through a browser. */
export function buildOpenCodeMcpSettings(mcpUrl: string) {
  return {
    mcp: {
      servers: {
        [MCP_SERVER_NAME]: { type: 'remote' as const, url: mcpUrl, oauth: false, headers: { Authorization: `Bearer {env:${TOKEN_ENV_VAR}}` } },
      },
    },
  };
}

/** For `CLAUDE.md` or `AGENTS.md`: agents only ask when they're told to. */
export const MCP_AGENT_NOTE =
  "Before changing a file or folder, ask Race Control's `who_is_working_on` tool about it. If a teammate's agent claimed it, changed it recently or left a note about it, tell me before you go on. Before longer work on some files, `claim` them, and `release` them when you're done. When others should know something about your work, leave a note with `post_note`, and remove it when it's no longer true.";
