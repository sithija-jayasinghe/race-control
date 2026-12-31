import { STARTER_RULES } from '@race-control/shared';
import { describe, expect, it } from 'vitest';
import { commandParts } from '@race-control/shared';
import { readShell } from '../../src/lib/shell-writes.ts';
import { evaluateRules, ruleMatches, wildcardMatch, type MatchableRule } from '../../src/modules/rules/match.ts';

let nextId = 0;
function rule(overrides: Partial<MatchableRule> = {}): MatchableRule {
  nextId++;
  return {
    id: `rule-${nextId}`,
    name: `Rule ${nextId}`,
    tool: '*',
    pattern: '*',
    action: 'block',
    mode: 'enforce',
    enabled: true,
    createdAt: new Date(Date.UTC(2026, 9, 1, 0, 0, nextId)),
    ...overrides,
  };
}

const edit = (target: string, toolName = 'Edit') => ({ toolName, target, command: null });
const bash = (command: string) => ({ toolName: 'Bash', target: command, command });
const starter = (name: string) => rule({ ...STARTER_RULES.find((r) => r.name === name)! });

describe('wildcardMatch for paths', () => {
  it.each([
    ['**/.env*', '.env', true],
    ['**/.env*', '.env.local', true],
    ['**/.env*', 'apps/server/.env', true],
    ['**/.env*', 'src/env.ts', false],
    ['**/migrations/**', 'db/migrations/0042_users.sql', true],
    ['**/migrations/**', 'migrations/0001.sql', true],
    ['**/migrations/**', 'db/migrations.ts', false],
    ['src/*.ts', 'src/app.ts', true],
    ['src/*.ts', 'src/auth/session.ts', false],
    ['src/**/*.ts', 'src/app.ts', true],
    ['src/**/*.ts', 'src/auth/deep/session.ts', true],
    ['src/**', 'src/a/b', true],
    ['src/**', 'lib/src/a', false],
    ['file?.txt', 'file1.txt', true],
    ['file?.txt', 'file/.txt', false],
    ['package.json', 'package.json', true],
    ['package.json', 'apps/web/package.json', false],
    ['*', 'README.md', true],
    ['*', 'docs/README.md', false],
  ])('%s against %s is %s', (pattern, text, expected) => {
    expect(wildcardMatch(pattern, text, true)).toBe(expected);
  });

  it('treats every other character literally, including regex syntax', () => {
    expect(wildcardMatch('a.b', 'axb', true)).toBe(false);
    expect(wildcardMatch('(x)+[y]', '(x)+[y]', true)).toBe(true);
    expect(wildcardMatch('^$', '^$', true)).toBe(true);
  });

  it('stays fast on patterns that make regular expressions backtrack', () => {
    const started = performance.now();
    expect(wildcardMatch('*a*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(10_000), false)).toBe(false);
    expect(wildcardMatch('**/**/**/**/**/x', `${'a/'.repeat(3000)}y`, true)).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('wildcardMatch for commands', () => {
  it('lets * cross slashes and spaces', () => {
    expect(wildcardMatch('git push*-f*main*', 'git push --force origin main', false)).toBe(true);
    expect(wildcardMatch('git push*-f*main*', 'git push -f origin main', false)).toBe(true);
    expect(wildcardMatch('git push*-f*main*', 'git push origin main', false)).toBe(false);
    expect(wildcardMatch('curl */admin*', 'curl https://x.test/admin/users', false)).toBe(true);
  });
});

describe('commandParts', () => {
  it('splits chains, pipes and lines into separate commands', () => {
    expect(commandParts('cd app && npm publish; echo done | tee log\nls || true')).toEqual([
      'cd app',
      'npm publish',
      'echo done',
      'tee log',
      'ls',
      'true',
    ]);
  });
});

describe('ruleMatches', () => {
  it('matches the tool by name, a | list, or *', () => {
    expect(ruleMatches(rule({ tool: 'Edit', pattern: 'a.ts' }), edit('a.ts'))).toBe(true);
    expect(ruleMatches(rule({ tool: 'Edit', pattern: 'a.ts' }), edit('a.ts', 'Write'))).toBe(false);
    expect(ruleMatches(rule({ tool: 'Edit | Write', pattern: 'a.ts' }), edit('a.ts', 'Write'))).toBe(true);
    expect(ruleMatches(rule({ tool: '*', pattern: 'a.ts' }), edit('a.ts', 'Read'))).toBe(true);
    expect(ruleMatches(rule({ tool: 'edit', pattern: 'a.ts' }), edit('a.ts'))).toBe(false);
  });

  it('matches Bash on each command in a chain, as a whole', () => {
    const publish = starter('Publishing needs a lead');
    expect(ruleMatches(publish, bash('npm publish --access public'))).toBe(true);
    expect(ruleMatches(publish, bash('pnpm build && npm publish'))).toBe(true);
    expect(ruleMatches(publish, bash('echo "run npm publish later"'))).toBe(false);
  });

  it('normalises paths, so .. and ./ cannot hide a file', () => {
    const env = starter('Env files need a lead');
    expect(ruleMatches(env, edit('src/../.env'))).toBe(true);
    expect(ruleMatches(env, edit('./config/./.env'))).toBe(true);
  });

  it('never matches when disabled, or without a path or command', () => {
    expect(ruleMatches(rule({ enabled: false }), edit('a.ts'))).toBe(false);
    expect(ruleMatches(rule(), { toolName: 'Edit', target: null, command: null })).toBe(false);
    expect(ruleMatches(rule({ tool: 'Bash' }), { toolName: 'Bash', target: null, command: null })).toBe(false);
  });

  it.each([
    ['git push --force origin main', true],
    ['git push -f origin main', true],
    ['git push origin main --force', true],
    ['git push origin main --force-with-lease', true],
    ['git push origin main -f', true],
    ['git push -u origin main -f', true],
    ['git push origin +main', true],
    ['git push origin +HEAD:main', true],
    ['git push -u origin +refs/heads/main', true],
    ['git push origin +main-fix', false],
    ['git push origin +feature', false],
    ['git push origin main', false],
    ['git push origin main --follow-tags', false],
    ['git push origin main --no-verify', false],
    ['git push origin main-fix', false],
    ['git push origin feature --force', false],
  ])('force pushes to main: %s is caught: %s', (command, caught) => {
    const rules = STARTER_RULES.filter((r) => r.name.startsWith('No force push')).map((r) => rule({ ...r }));
    expect(rules.some((r) => ruleMatches(r, bash(command)))).toBe(caught);
  });

  it.each([
    ['rm -rf /', true],
    ['rm -fr /', true],
    ['rm -r -f /', true],
    ['rm -Rf /', true],
    ['rm --recursive --force /', true],
    ['rm -rf --no-preserve-root /', true],
    ['rm -rf / --no-preserve-root', true],
    ['rm -rf / tmp/x', true],
    ['rm -rf /*', true],
    ['sudo rm -fr /*', true],
    ['rm -rf /tmp/x', false],
    ['rm -rf /tmp/a /tmp/b', false],
    ['rm -rf /tmp/*', false],
    ['rm -rf dist/*', false],
    ['rm -rf ./', false],
    ['rm -f a.txt /tmp/', false],
    ['echo "rm -rf /"', false],
  ])('deleting everything: %s is caught: %s', (command, caught) => {
    const rules = STARTER_RULES.filter((r) => r.pattern.startsWith('rm ')).map((r) => rule({ ...r }));
    expect(rules.some((r) => ruleMatches(r, { ...bash(command), ...readShell(command) }))).toBe(caught);
  });

  it.each([
    ['npm publish --tag beta', true],
    ['pnpm publish', true],
    ['sudo pnpm publish --access public', true],
    ['pnpm run publish-docs', false],
    ['echo "pnpm publish"', false],
  ])('publishing: %s is held: %s', (command, held) => {
    const rules = STARTER_RULES.map((r) => rule({ ...r }));
    expect(evaluateRules(rules, { ...bash(command), ...readShell(command) }).enforced?.action).toBe(held ? 'approve' : undefined);
  });

  it.each([
    ['.env', 'approve'],
    ['apps/api/.env.local', 'approve'],
    ['.env.example/../.env', 'approve'],
    ['.env.example', 'allow'],
    ['apps/web/.env.production.example', 'allow'],
  ])('env files: an edit of %s ends in %s', (file, action) => {
    expect(evaluateRules(STARTER_RULES.map((r) => rule({ ...r })), edit(file)).enforced?.action).toBe(action);
  });

  it.each([
    ['cp .env.example .env', 'approve'],
    ['echo A=1 > .env.example && echo B=2 >> .env', 'approve'],
    ['echo A=1 >> .env.example', 'allow'],
    ['source .env && pnpm dev', undefined],
  ])('env files: %s ends in %s', (command, action) => {
    expect(evaluateRules(STARTER_RULES.map((r) => rule({ ...r })), { ...bash(command), ...readShell(command) }).enforced?.action).toBe(action);
  });

  it('catches what each starter rule is for, and not its near misses', () => {
    expect(ruleMatches(starter('Env files need a lead'), edit('apps/api/.env.production', 'MultiEdit'))).toBe(true);
    expect(ruleMatches(starter('Env files need a lead'), edit('.env', 'Read'))).toBe(false);
    expect(ruleMatches(starter('No rm -rf /'), bash('sudo true; rm -rf /'))).toBe(true);
    expect(ruleMatches(starter('No rm -rf /'), bash('rm -rf /tmp/build'))).toBe(false);
    expect(ruleMatches(starter('No force push to main'), bash('git push --force origin main'))).toBe(true);
    expect(ruleMatches(starter('No force push to main'), bash('git push origin feature'))).toBe(false);
    expect(ruleMatches(starter('Migrations need a lead'), edit('db/migrations/0042.sql', 'Write'))).toBe(true);
  });
});

describe('evaluateRules', () => {
  it('records matching shadow rules and lets the first enforced one decide', () => {
    const shadow = rule({ mode: 'shadow' });
    const older = rule({ action: 'approve' });
    const newer = rule({ action: 'approve' });

    expect(evaluateRules([newer, shadow, older], edit('a.ts'))).toEqual({ shadow: [shadow], enforced: older });
  });

  it('lets a block win over an older approval', () => {
    const approve = rule({ action: 'approve' });
    const block = rule({ action: 'block' });

    expect(evaluateRules([approve, block], edit('a.ts')).enforced).toBe(block);
  });

  it('puts a block first, then an allow over the approval it covers', () => {
    const allow = rule({ action: 'allow' });
    const approve = rule({ action: 'approve' });
    const block = rule({ action: 'block' });

    expect(evaluateRules([allow, approve, block], edit('a.ts')).enforced).toBe(block);
    expect(evaluateRules([approve, allow], edit('a.ts')).enforced).toBe(allow);
    expect(evaluateRules([rule({ action: 'allow', pattern: 'b.ts' }), approve], edit('a.ts')).enforced).toBe(approve);
  });

  it('lets an allow rule pass what an approve rule would hold, file by file and command by command', () => {
    const migrations = rule({ action: 'approve', pattern: '**/migrations/**' });
    const one = rule({ action: 'allow', pattern: 'db/migrations/0042.sql' });
    expect(evaluateRules([migrations, one], edit('db/migrations/0042.sql')).enforced).toBe(one);
    expect(evaluateRules([migrations, one], edit('db/migrations/0043.sql')).enforced).toBe(migrations);

    // Allowing one command in a chain never lets the rest through.
    const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
    const dryRun = rule({ action: 'allow', tool: 'Bash', pattern: 'npm publish --dry-run' });
    expect(evaluateRules([publish, dryRun], bash('npm publish --dry-run')).enforced).toBe(dryRun);
    expect(evaluateRules([publish, dryRun], bash('npm publish --dry-run && npm publish')).enforced).toBe(publish);
    expect(evaluateRules([publish, dryRun], bash('npm test && npm publish --dry-run')).enforced).toBe(dryRun);
  });

  it('never lets a shadow or disabled allow rule pass anything', () => {
    const approve = rule({ action: 'approve' });

    expect(evaluateRules([approve, rule({ action: 'allow', mode: 'shadow' })], edit('a.ts')).enforced).toBe(approve);
    expect(evaluateRules([approve, rule({ action: 'allow', enabled: false })], edit('a.ts')).enforced).toBe(approve);
  });

  it('decides nothing when only shadow rules, or no rules, match', () => {
    expect(evaluateRules([rule({ mode: 'shadow' })], edit('a.ts')).enforced).toBeUndefined();
    expect(evaluateRules([rule({ pattern: 'b.ts' })], edit('a.ts'))).toEqual({ shadow: [], enforced: undefined });
  });
});

describe('commands the shell reader finds', () => {
  const run = (command: string) => ({ ...bash(command), ...readShell(command) });
  const starters = STARTER_RULES.map((r) => rule({ ...r }));

  it.each([
    'sudo npm publish',
    'NPM_TOKEN=x npm publish',
    'env A=1 npm publish',
    'npm run build & npm publish',
    '(npm publish)',
    '{ npm publish; }',
    'if true; then npm publish; fi',
    'time npm publish',
    'nohup npm publish &',
    'command npm publish',
    'bash -c "npm publish"',
    'echo $(npm publish)',
    'eval "npm publish"',
    'npm  publish',
    'npm "publish"',
    '/usr/local/bin/npm publish',
    'git -C api push --force origin main',
    'sudo git push origin main --force',
    'sudo rm -rf /',
    'rm  -rf  /',
    'rm -rf / 2>/dev/null',
  ])('are checked by the starter rules: %s', (command) => {
    expect(evaluateRules(starters, run(command)).enforced).toBeDefined();
  });

  it.each(['echo "npm publish"', 'git commit -m "npm publish"', 'npm test 2>&1', 'grep -r "npm publish" docs', 'git push origin main &', 'sudo rm -rf /tmp/x'])(
    'leave harmless commands alone: %s',
    (command) => {
      expect(evaluateRules(starters, run(command)).enforced).toBeUndefined();
    },
  );

  it('are never let through by allowing another command next to them', () => {
    const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
    const test = rule({ action: 'allow', tool: 'Bash', pattern: 'npm test*' });
    for (const command of ['npm test & npm publish', 'npm test $(npm publish)', 'sudo npm test & sudo npm publish']) {
      expect(evaluateRules([publish, test], run(command)).enforced).toBe(publish);
    }
  });

  it('go through when the command around them is allowed, but not the other way round', () => {
    const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
    const outer = rule({ action: 'allow', tool: 'Bash', pattern: 'sudo npm publish*' });
    expect(evaluateRules([publish, outer], run('cd api & sudo npm publish --dry-run')).enforced).toBe(outer);

    const sudo = rule({ action: 'approve', tool: 'Bash', pattern: 'sudo *' });
    const inner = rule({ action: 'allow', tool: 'Bash', pattern: 'npm test*' });
    expect(evaluateRules([sudo, inner], run('cd api & sudo npm test')).enforced).toBe(sudo);
  });

  it.each([
    ['npm publish --tag "beta" 2>&1', 'cd pkg && npm publish --tag "beta" 2>&1'],
    ['CI=1 npm publish*', 'cd pkg && CI=1 npm publish --tag beta'],
    ['CI=1 npm publish*', 'CI=1 npm publish'],
    ['npm publish $TAG', 'npm test; npm publish $TAG'],
    ['sudo "npm" publish', 'cd pkg && sudo "npm" publish'],
  ])('go through when they are allowed as typed: %s', (pattern, command) => {
    const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
    const allow = rule({ action: 'allow', tool: 'Bash', pattern });
    expect(evaluateRules([publish, allow], run(command)).enforced).toBe(allow);
  });

  it.each([
    ['npm test*', 'npm test "x" & npm publish'],
    ['npm test*', 'npm test "$(npm publish)"'],
    ['CI=1 npm publish*', 'CI=1 npm publish && npm publish'],
    ['bash*', 'bash -c "npm publish"'],
    // The same command twice, only once in the way that's allowed.
    ['CI=1 npm publish*', 'CI=1 npm publish && "npm" publish'],
    ['CI=1 npm publish*', 'CI=1 npm publish; (npm publish)'],
    // Text in quotes that looks like an allowed command.
    ['CI=1 npm publish*', 'echo "a; CI=1 npm publish ; b" & "npm" publish'],
    ['find*', 'find . -exec npm publish \\;'],
  ])('stay held when only the command around them is allowed as typed: %s, %s', (pattern, command) => {
    const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
    expect(evaluateRules([publish, rule({ action: 'allow', tool: 'Bash', pattern })], run(command)).enforced).toBe(publish);
  });

  it("aren't covered by an exact allow rule when an argument is unknown", () => {
    const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
    const exact = rule({ action: 'allow', tool: 'Bash', pattern: 'npm publish' });
    expect(evaluateRules([publish, exact], run('cd api && npm publish')).enforced).toBe(exact);
    expect(evaluateRules([publish, exact], run('cd api & npm publish $ARGS')).enforced).toBe(publish);
  });
});

describe('text that only mentions a command', () => {
  const publish = rule({ action: 'approve', tool: 'Bash', pattern: 'npm publish*' });
  const push = rule({ tool: 'Bash', pattern: 'git push*-f*main*' });
  const call = (command: string) => ({ toolName: 'Bash', target: command, command, commands: readShell(command).commands });

  it("doesn't stop an agent, in a note or a commit message", () => {
    const text = 'Then:\nnpm publish\ngit push -f origin main';
    for (const command of [`cat > notes.md <<'E'\n${text}\nE`, `git commit -m "${text}"`]) {
      expect(evaluateRules([publish, push], call(command)).enforced).toBeUndefined();
    }
  });

  it('is read once, however many rules there are', () => {
    const rules = Array.from({ length: 100 }, () => publish);
    for (const command of ['$(x) '.repeat(20_000), "echo 'a;b' | cat; ".repeat(5000), 'cat <<A\nA\n'.repeat(10_000)]) {
      const typed = { toolName: 'Bash', target: command, command };
      const started = performance.now();
      evaluateRules(rules, typed);
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });

  it('counts when it goes to a script, wherever the command is', () => {
    const command = "cd .git/hooks && cat > pre-push <<'E'\nnpm publish\nE";
    expect(evaluateRules([publish], { ...call(command), writes: readShell(command).writes }).enforced).toBe(publish);
  });

  it('counts when something runs it, or next to a real command', () => {
    expect(evaluateRules([publish], call('ssh host "cd app && npm publish"')).enforced).toBe(publish);
    expect(evaluateRules([push], call("cat > x.sh <<'E'\ngit push -f origin main\nE\nbash x.sh")).enforced).toBe(push);
    expect(evaluateRules([publish], call("cat > notes.md <<'E'\nit's done\nE\nnpm publish")).enforced).toBe(publish);
  });
});

describe('files a shell command writes', () => {
  const shell = (command: string, ...writes: string[]) => ({ ...bash(command), writes });
  const migrations = () => rule({ tool: 'Edit|Write', pattern: '**/migrations/**', action: 'approve' });

  it('are covered by rules on any edit tool', () => {
    const call = shell('echo A=1 > .env', '.env');

    expect(ruleMatches(starter('Env files need a lead'), call)).toBe(true);
    expect(ruleMatches(rule({ tool: 'Write', pattern: '.env' }), call)).toBe(true);
    expect(ruleMatches(rule({ tool: '*', pattern: '**/.env' }), call)).toBe(true);
    expect(ruleMatches(rule({ tool: 'Read', pattern: '.env' }), call)).toBe(false);
    expect(ruleMatches(rule({ tool: 'Bash', pattern: '.env' }), call)).toBe(false);
  });

  it('cover a whole folder when the command acts on it', () => {
    expect(ruleMatches(migrations(), shell('rm -rf db/migrations', 'db/migrations'))).toBe(true);
    expect(ruleMatches(migrations(), shell('rm db/migrations.ts', 'db/migrations.ts'))).toBe(false);
  });

  it('let a block win over an allowed command', () => {
    const block = rule({ tool: 'Edit|Write', pattern: '**/.env*' });
    const allow = rule({ tool: 'Bash', pattern: 'echo A=1 > .env', action: 'allow' });

    expect(evaluateRules([allow, block], shell('echo A=1 > .env', '.env')).enforced).toBe(block);
  });

  it('need a lead even when the command is allowed by a wildcard', () => {
    const approve = migrations();
    const allow = rule({ tool: 'Bash', pattern: 'npm test*', action: 'allow' });

    expect(evaluateRules([approve, allow], shell('npm test > db/migrations/1.sql', 'db/migrations/1.sql')).enforced).toBe(approve);
  });

  it('go through when exactly that command, or that file, is allowed', () => {
    const approve = migrations();
    const call = shell('rm db/migrations/1.sql', 'db/migrations/1.sql');
    const command = rule({ tool: 'Bash', pattern: 'rm db/migrations/1.sql', action: 'allow' });
    const file = rule({ tool: 'Edit|Write', pattern: 'db/migrations/1.sql', action: 'allow' });

    expect(evaluateRules([approve, command], call).enforced).toBe(command);
    expect(evaluateRules([approve, file], call).enforced).toBe(file);
    expect(evaluateRules([approve, file], shell('rm db/migrations/*.sql', 'db/migrations/1.sql', 'db/migrations/2.sql')).enforced).toBe(approve);
  });

  it('are listed when they need a lead', () => {
    const approve = migrations();
    const seeds = rule({ tool: 'Edit|Write', pattern: 'db/seeds/*', action: 'approve' });
    const one = rule({ tool: 'Edit|Write', pattern: 'db/migrations/1.sql', action: 'allow' });
    const call = shell('./reset', 'README.md', 'db/seeds/a.sql', 'db/migrations/1.sql', 'db/migrations/../migrations/2.sql', 'db/migrations/2.sql');

    // The deciding rule's files first, and none that are fine without a lead.
    expect(evaluateRules([approve, seeds, one], call)).toMatchObject({ enforced: approve, files: ['db/migrations/2.sql', 'db/seeds/a.sql'] });
  });

  it("never hide a command that needs a lead too, whichever rule is older", () => {
    const publish = () => rule({ tool: 'Bash', pattern: 'npm publish*', action: 'approve' });
    const file = 'db/migrations/1.sql';

    for (const command of [`npm publish > ${file}`, `npm publish && rm ${file}`]) {
      for (const rules of [[publish(), migrations()], [migrations(), publish()]]) {
        expect(evaluateRules(rules, shell(command, file))).toEqual({ shadow: [], enforced: rules[0] });
      }
    }
  });

  it("aren't listed when the call is stopped or allowed", () => {
    const file = 'db/migrations/1.sql';

    expect(evaluateRules([migrations(), rule({ pattern: '**', tool: '*' })], shell(`rm ${file}`, file)).files).toBeUndefined();
    expect(evaluateRules([migrations(), rule({ tool: 'Write', pattern: file, action: 'allow' })], shell(`rm ${file}`, file)).files).toBeUndefined();
    expect(evaluateRules([rule({ ...migrations(), mode: 'shadow' })], shell(`rm ${file}`, file)).files).toBeUndefined();
  });
});

describe('a patch of several files', () => {
  const patch = (writes: string[], unreadable = false) => ({ toolName: 'apply_patch', target: writes.length === 1 ? writes[0]! : null, command: null, writes, unreadable });
  const files = (overrides: Partial<MatchableRule> = {}) => rule({ tool: 'Edit|Write', ...overrides });

  it.each(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', '*', 'Bash|Write'])('is covered by rules for %s', (tool) => {
    expect(ruleMatches(rule({ tool, pattern: '**/.env*' }), patch(['src/a.ts', '.env']))).toBe(true);
  });

  it.each(['Bash', 'Read', 'mcp__x__edit'])('is not covered by rules for %s', (tool) => {
    expect(ruleMatches(rule({ tool }), patch(['.env']))).toBe(false);
  });

  it('needs every file allowed, not just one', () => {
    const rules = [files({ pattern: '**/.env*', action: 'approve' }), files({ pattern: '.env.example', action: 'allow' })];
    expect(evaluateRules(rules, patch(['.env.example', 'a.ts'])).enforced?.action).not.toBe('approve');
    expect(evaluateRules(rules, patch(['.env.example', '.env']))).toMatchObject({ enforced: rules[0], files: ['.env'] });
  });

  it('is stopped by a live rule on files when it may touch others too', () => {
    const block = files({ pattern: 'secret/**' });
    const approve = files({ pattern: 'db/**', action: 'approve' });
    expect(evaluateRules([block], patch(['a.ts'], true))).toMatchObject({ enforced: block, unreadable: true });
    expect(evaluateRules([approve], patch(['db/1.sql'], true))).toMatchObject({ enforced: approve, unreadable: true });
    for (const off of [{ enabled: false }, { mode: 'shadow' as const }, { action: 'allow' as const }, { tool: 'Bash' }]) {
      expect(evaluateRules([{ ...block, ...off }], patch([], true)).unreadable).toBeUndefined();
    }
  });
});
