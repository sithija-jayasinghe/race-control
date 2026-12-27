import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { createTestDb, seedTeam } from '../helpers/db.ts';

// Migration 0009 cleans commands stored by earlier versions. The test database already has it, so each test
// adds old-style rows and runs the file again.
const statements = readFileSync(new URL('../../drizzle/0009_hide_text_in_commands.sql', import.meta.url), 'utf8').split('--> statement-breakpoint');

let t: Awaited<ReturnType<typeof createTestDb>>;
let seed: Awaited<ReturnType<typeof seedTeam>>;

beforeEach(async () => {
  t = await createTestDb();
  seed = await seedTeam(t.db, 'Old');
});
afterEach(() => t.close());

async function clean(command: string, extra: Record<string, unknown> = {}, type = 'PreToolUse') {
  const [row] = await t.db
    .insert(schema.events)
    .values({
      teamId: seed.team.id,
      sessionId: seed.session.id,
      type,
      toolName: 'Bash',
      target: command,
      summary: `bash ${command}`.slice(0, 160),
      payloadRedacted: { tool_use_id: 'u1', input: { command, run_in_background: true }, ...extra },
      decision: 'allow',
    })
    .returning();
  for (const statement of statements) await t.client.exec(statement);
  const [after] = await t.db.select().from(schema.events).where(eq(schema.events.id, row!.id));
  return after!;
}

describe('cleaning stored commands', () => {
  it.each([
    ['pnpm test --run', 'pnpm test --run'],
    ['git commit -m "fix: x" && git push', 'git commit -m "fix: x" && git push'],
    ["cat > n.md <<'EOF'\nPRIVATE\nEOF", 'cat > n.md <<EOF\n[2 lines hidden]'],
    ['git commit -m "PRIVATE\nmore"', 'git commit -m [text hidden]\n[1 line hidden]'],
    [`gh pr create --body "PRIVATE ${'x'.repeat(130)}"`, 'gh pr create --body [text hidden]'],
    ['ls && echo PRIVATE > n.md', 'ls && echo [text hidden]'],
    ['cat <<< PRIVATE', 'cat <<< [text hidden]'],
    ['cat /Users/nimal/a "/home/nimal p/b" ~/.claude/-Users-nimal-x/c', 'cat ~/a "~/b" ~/.claude/-Users-~-x/c'],
  ])('%s', async (before, after) => {
    const row = await clean(before);
    expect(row.target).toBe(after);
    expect(row.payloadRedacted).toMatchObject({ input: { command: after, run_in_background: true } });
    expect(JSON.stringify(row)).not.toMatch(/PRIVATE|nimal/);
  });

  it('writes the summary again, without the first cd', async () => {
    expect((await clean('cd /Users/nimal/api && pnpm test')).summary).toBe('bash pnpm test');
    expect((await clean('pnpm test', {}, 'PostToolUseFailure')).summary).toBe('bash pnpm test · failed');
  });

  it('keeps files, rules, radio and decisions, and other tools', async () => {
    const extra = { writes: ['db/1.sql'], rule: { id: 'r1', files: ['db/1.sql'] }, shadow: [{ id: 'r2' }], radio: { target: 'a.ts' }, approval: { status: 'approved' } };
    const row = await clean('sed -i x db/1.sql', { ...extra, error: 'no /Users/nimal/x', input: { command: 'sed -i x db/1.sql', description: 'Edit /Users/nimal/x' } });
    expect(row.payloadRedacted).toEqual({ tool_use_id: 'u1', ...extra, error: 'no ~/x', input: { command: 'sed -i x db/1.sql', description: 'Edit ~/x' } });
    expect(row.decision).toBe('allow');

    const [edit] = await t.db.select().from(schema.events).where(eq(schema.events.id, seed.event.id));
    expect(edit).toEqual(seed.event);
  });
});
