import { describe, expect, it } from 'vitest';
import { buildClaudeMcpSettings, buildCodexMcpSettings, buildOpenCodeMcpSettings } from '../src/index.ts';

const URL = 'https://racecontrol.example/mcp';

describe('MCP settings', () => {
  it('connects Claude Code with the token from the environment', () => {
    expect(buildClaudeMcpSettings(URL)).toEqual({
      mcpServers: { 'race-control': { type: 'http', url: URL, headers: { Authorization: 'Bearer ${RACE_CONTROL_TOKEN}' } } },
    });
  });

  it('connects Codex with the token from the environment', () => {
    expect(buildCodexMcpSettings(URL)).toBe(`[mcp_servers.race-control]\nurl = "${URL}"\nbearer_token_env_var = "RACE_CONTROL_TOKEN"`);
  });

  it('connects OpenCode with the token from the environment, without a browser sign-in', () => {
    expect(buildOpenCodeMcpSettings(URL)).toEqual({
      mcp: {
        servers: {
          'race-control': { type: 'remote', url: URL, oauth: false, headers: { Authorization: 'Bearer {env:RACE_CONTROL_TOKEN}' } },
        },
      },
    });
  });
});
