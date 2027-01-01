import { describe, expect, it } from 'vitest';
import { readShell, shellWrites } from '../src/lib/shell-writes.ts';

const cwd = '/Users/sam/code/api';
/** The files a command writes, relative to the repo when they're inside it. */
const writes = (command: string, root?: string) =>
  shellWrites(command, { cwd, root }).map((path) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path));

describe('shellWrites', () => {
  it("follows the command that slipped past a team's migration rule", () => {
    const command = [
      `f=db/migrations/0001_test.sql; printf '%s\\n' '-- Test migration: no schema changes' | cat - $f > "/private/tmp/scratch/m.sql"`,
      `&& cat "/private/tmp/scratch/m.sql" > $f; cat $f`,
    ].join(' ');

    expect(writes(command)).toEqual(['/private/tmp/scratch/m.sql', 'db/migrations/0001_test.sql']);
  });

  it.each<[string, string[]]>([
    // Redirects
    ['echo A=1 > .env', ['.env']],
    ['echo A=1 >> .env', ['.env']],
    ['echo A=1>.env', ['.env']],
    ['echo A=1 >| .env', ['.env']],
    ['> .env', ['.env']],
    ['make &> build.log', ['build.log']],
    ['make >& build.log', ['build.log']],
    ['make 2>err.log 1>out.log', ['err.log', 'out.log']],
    ["cat > 'my file.sql' <<'EOF'\nselect 1;\nEOF", ['my file.sql']],
    ['cat <<EOF > a.sql\nselect 1 > 0;\nEOF\necho done > b.sql', ['a.sql', 'b.sql']],
    ['{ echo a; echo b; } > a.txt', ['a.txt']],
    ['(cd db && echo x > a.sql); echo y > b.sql', ['db/a.sql', 'b.sql']],
    // File commands
    ['echo A=1 | tee -a .env other', ['.env', 'other']],
    ["sed -i 's/a/b/' .env", ['.env']],
    ["sed -i '' 's/a/b/' .env", ['.env']],
    ["sed -i.bak -e 's/a/b/' x y", ['x', 'y']],
    ["sed -i .bak 's/a/b/' x", ['x']],
    ["sed -Ei 's/a/b/' x", ['x']],
    ["perl -pi -e 's/a/b/' x", ['x']],
    ["perl -i -pe 's/a/b/' x", ['x']],
    ["perl -0pi -e 's/a/b/' x", ['x']],
    ['cp .env.example .env', ['.env']],
    ['cp a.sql b.sql db/migrations', ['db/migrations/a.sql', 'db/migrations/b.sql']],
    ['cp /tmp/a.sql db/migrations/', ['db/migrations/a.sql']],
    ['cp ../other/.env .', ['.env']],
    ['cp -t db/migrations /tmp/a.sql', ['db/migrations/a.sql']],
    ['mv .env /tmp/x', ['.env', '/tmp/x']],
    ['rm -rf db/migrations', ['db/migrations']],
    ['rm -- -odd', ['-odd']],
    ['touch -t 202601010000 a', ['a']],
    ['truncate -s 0 .env', ['.env']],
    ['dd if=/dev/zero of=.env bs=1', ['.env']],
    ['curl -sSo .env https://example.com', ['.env']],
    ['git rm db/migrations/1.sql', ['db/migrations/1.sql']],
    ['git -C db mv a.sql b.sql', ['db/a.sql', 'db/b.sql']],
    ['git checkout -- .env', ['.env']],
    ['git restore .env', ['.env']],
    ['find db/migrations -name "*.sql" -delete', ['db/migrations']],
    ['find db/migrations -exec rm {} \\;', ['db/migrations']],
    // Looking through other commands
    ['sudo -u root rm .env', ['.env']],
    ['A=1 env B=2 rm .env', ['.env']],
    ['timeout 5 rm .env', ['.env']],
    ["bash -c 'echo x > .env'", ['.env']],
    ["bash -lc 'cd db && rm a'", ['db/a']],
    ["bash <<'EOF'\nrm .env\nEOF", ['.env']],
    ['echo $(rm .env)', ['.env']],
    ['x=`rm .env`', ['.env']],
    ['if true; then rm .env; fi', ['.env']],
    ['test -f a && rm .env || echo no', ['.env']],
    // Folders and variables
    ['cd db/migrations && rm 1.sql', ['db/migrations/1.sql']],
    ['cd db && cd - && rm a', ['a']],
    ['F=.env; rm "$F" "${F}.local"', ['.env', '.env.local']],
    ['export F=.env; rm $F', ['.env']],
    ['FILES="a b"; rm $FILES', ['a', 'b']],
    ['for f in db/migrations/*.sql; do sed -i "" "s/a/b/" "$f"; done', ['db/migrations/*.sql']],
    ['for f in a b; do rm "x/$f"; done', ['x/a', 'x/b']],
    ['rm src/../.env', ['.env']],
    ['rm ~/x /Users/sam/code/api/.env', ['/Users/sam/x', '.env']],
    ['rm $HOME/x $PWD/y', ['/Users/sam/x', 'y']],
    ['cd "$(git rev-parse --show-toplevel)" && rm .env', ['.env']],
    ['echo a \\\n  > .env', ['.env']],
  ])('%s', (command, expected) => {
    expect(writes(command)).toEqual(expected);
  });

  it.each([
    'echo "a > .env"',
    "echo 'rm .env'",
    'echo a \\> .env',
    'npm test 2>&1',
    'npm test > /dev/null 2>&1',
    'npm test >&2',
    'cat .env',
    'grep -rn "x => .env" src',
    'cat < .env',
    'cat <<< "> .env"',
    'node -e "a = () => 1"',
    "python3 - <<'E'\nx = {'a': 1}\nif 2 > 1: print('rm .env')\nE",
    '[[ a > .env ]]',
    '(( a > 3 ))',
    'echo $(( 4 > 3 ))',
    "sed -n 's/a/b/p' .env",
    "sed 's/i/b/' .env",
    "perl -ne 'print' .env",
    'cp a',
    'git rm --cached .env',
    'git restore --staged .env',
    'git checkout main',
    'find . -name .env',
    '# rm .env',
    'rm $UNKNOWN/.env',
    'echo x > $(mktemp)',
    'cd $SOMEWHERE && rm .env',
    'API_TOKEN=abc123; echo x > out-$API_TOKEN.txt',
    'export DB_PASSWORD=hunter2; touch "$DB_PASSWORD"',
    'for key in abc123; do touch $key; done',
    '',
  ])('finds nothing in: %s', (command) => {
    expect(writes(command)).toEqual([]);
  });

  it('starts from the repo root when a command goes there', () => {
    expect(
      shellWrites('cd $(git rev-parse --show-toplevel) && rm .env', { cwd: '/Users/sam/code/api/src', root: '~/code/api' }),
    ).toEqual(['/Users/sam/code/api/.env']);
  });

  it('gives relative paths without a folder', () => {
    expect(shellWrites('cd db && rm ./a.sql')).toEqual(['db/a.sql']);
  });

  it.each([
    ['unclosed quotes', `echo ${'"$('.repeat(20_000)}`],
    ['nested subshells', '('.repeat(50_000)],
    ['doubling variables', `a=xxxxxxxxxx;${'a=$a$a;'.repeat(10_000)}rm $a`],
    ['many heredocs', `cat ${'<<A '.repeat(20_000)}\nx`],
    ['copied variables', `${Array.from({ length: 8000 }, (_, i) => `v${i}=1;`).join('')}${'(:);'.repeat(8000)}`],
    ['loops in loops', `${'for f in $f $f $f; do rm $f;'.repeat(3000)}`],
    ['many files', `rm ${Array.from({ length: 20_000 }, (_, i) => `f${i}`).join(' ')}`],
    ['find in find', `find ${'a '.repeat(2000)} ${'-exec find {} {} '.repeat(2000)}`],
  ])('stays quick on %s', (_, command) => {
    const start = performance.now();
    expect(shellWrites(command, { cwd }).length).toBeLessThanOrEqual(50);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('patches applied from the shell', () => {
  const moved = '*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n@@\n-x\n+y\n*** Delete File: db/c.sql\n*** End Patch';
  const add = (name: string) => `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch`;
  const read = (command: string) => {
    const { unreadable } = readShell(command, { cwd });
    return { files: writes(command), unreadable };
  };

  it.each<[string, string, string[]]>([
    ['a heredoc', `apply_patch <<'EOF'\n${moved}\nEOF\n`, ['a.ts', 'b.ts', 'db/c.sql']],
    ['its other name', `applypatch <<'EOF'\n${moved}\nEOF\n`, ['a.ts', 'b.ts', 'db/c.sql']],
    ['a quoted argument', `apply_patch '${moved}'`, ['a.ts', 'b.ts', 'db/c.sql']],
    ['another folder', `cd web && apply_patch <<'EOF'\n${add('x.ts')}\nEOF`, ['web/x.ts']],
    ['a longer command', `echo hi; apply_patch <<'EOF' && rm d.ts\n${add('x.ts')}\nEOF`, ['x.ts', 'd.ts']],
    ['a shell in a shell', `bash -lc "apply_patch <<'EOF'\n${add('x.ts')}\nEOF"`, ['x.ts']],
    ['a known variable', `f=x.ts; apply_patch <<EOF\n${add('$f')}\nEOF`, ['x.ts']],
    ['a name that starts with ~', `apply_patch '${add('~/x.ts')}'`, ['~/x.ts']],
  ])('finds the files in %s', (_, command, files) => {
    expect(read(command)).toEqual({ files, unreadable: false });
  });

  it.each<[string, string]>([
    ['a broken patch', `apply_patch <<'EOF'\n${moved.replace('+y', 'y')}\nEOF`],
    ['an unknown variable', `apply_patch <<EOF\n${add('$f')}\nEOF`],
    ['an unknown folder', `cd $X && apply_patch '${add('x.ts')}'`],
    ['a patch from a file', 'apply_patch < fix.patch'],
    ['a patch from another command', 'cat fix.patch | apply_patch'],
    ['a patch made by a command', 'apply_patch "$(cat fix.patch)"'],
    ['more files than are kept', `rm ${Array.from({ length: 50 }, (_, i) => `f${i}`).join(' ')}; apply_patch '${add('x.ts')}'`],
    ['a name with a Windows separator', `apply_patch '${add('db\\x.ts')}'`],
    ['a command too long to read', `echo ${'x'.repeat(100_000)}; apply_patch '${add('x.ts')}'`],
    ['a command that takes too much work', `a=xxxxxxxxxx;${'a=$a$a;'.repeat(10_000)}rm $a; apply_patch '${add('x.ts')}'`],
  ])("says so when it can't read %s", (_, command) => {
    expect(readShell(command, { cwd }).unreadable).toBe(true);
  });

  it('only counts a patch that is applied', () => {
    for (const command of ['grep -rn apply_patch src', 'echo apply_patch', "cat > notes.md <<'EOF'\napply_patch\nEOF", 'npm test']) {
      expect(readShell(command, { cwd }).unreadable).toBe(false);
    }
  });
});

describe('readShell reads', () => {
  const reads = (command: string) =>
    readShell(command, { cwd }).reads.map((path) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path));

  it.each<[string, string[]]>([
    ['cat src/a.ts src/b.ts', ['src/a.ts', 'src/b.ts']],
    ['cat -n src/a.ts | grep x', ['src/a.ts']],
    ['cd src && cat a.ts; cat ../b.ts', ['src/a.ts', 'b.ts']],
    ['head src/a.ts', ['src/a.ts']],
    ['head -20 src/a.ts', ['src/a.ts']],
    ['head -n 20 src/a.ts', ['src/a.ts']],
    ['head --lines 20 src/a.ts', ['src/a.ts']],
    ['tail -n +40 src/a.ts | head -50', ['src/a.ts']],
    ['tail -c 100 src/a.ts', ['src/a.ts']],
    ['nl -ba src/a.ts', ['src/a.ts']],
    ['nl -b a -w 3 src/a.ts', ['src/a.ts']],
    ["sed -n '1,80p' src/a.ts", ['src/a.ts']],
    ["sed -n -e '1,5p' -e '9p' src/a.ts", ['src/a.ts']],
    ["sed -ne '1,5p' src/a.ts", ['src/a.ts']],
    ["gsed --quiet '1,5p' src/a.ts", ['src/a.ts']],
    ["nl -ba src/a.ts | sed -n '1,80p'", ['src/a.ts']],
    ['for f in a b; do cat $f.ts; done', ['a.ts', 'b.ts']],
    ['bash -lc "cat src/a.ts"', ['src/a.ts']],
    // Nothing is read, or it isn't known what
    ["cat > src/a.ts <<'EOF'\nx\nEOF", []],
    ['echo x | cat -', []],
    ['cat $(git ls-files)', []],
    ['cat /dev/null', []],
    ['grep -rn x src', []],
    ["sed -i '' 's/a/b/' src/a.ts", []],
    ["sed -n -i 's/a/b/p' src/a.ts", []],
  ])('%s', (command, files) => {
    expect(reads(command)).toEqual(files);
  });

  it('keeps reads and writes apart', () => {
    const { reads: read, writes: written } = readShell('cat a.ts > b.ts', { cwd });
    expect([read, written]).toEqual([[`${cwd}/a.ts`], [`${cwd}/b.ts`]]);
  });

  it('names a limited number of files', () => {
    expect(reads(`cat ${Array.from({ length: 200 }, (_, i) => `f${i}.ts`).join(' ')}`)).toHaveLength(50);
  });
});
