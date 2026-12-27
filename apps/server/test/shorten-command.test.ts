import { describe, expect, it } from 'vitest';
import { shortenCommand, withoutCd } from '../src/lib/shorten-command.ts';
import { readShell } from '../src/lib/shell-writes.ts';

const NOTE = 'PRIVATE';

describe('shortenCommand', () => {
  it('leaves ordinary commands as they are', () => {
    for (const command of [
      'pnpm test --run',
      'git commit -m "fix: hide text"',
      `python3 -c "open('db/0100.sql', 'w').write('select 1;')"`,
      "sed -i '' 's/0.6/0.5/' src/pit-stop.js && git diff | head -5",
      'echo done',
      'echo "== tests"; pnpm test 2>&1 | tail -5',
      'echo failed >&2',
      'echo quiet >/dev/null',
      'for f in a b; do cat "$f"; done > all.txt',
      'cat < in.txt > out.txt',
      '',
    ]) {
      expect(shortenCommand(command)).toBe(command);
    }
  });

  it('hides heredoc bodies and keeps what is around them', () => {
    expect(shortenCommand(`cat > a.md <<'EOF' && ls\n${NOTE}\nit's "odd) \`$(\nEOF\ngit status`)).toBe(
      "cat > a.md <<'EOF' && ls\n[2 lines hidden]\nEOF\ngit status",
    );
    expect(shortenCommand(`cat <<-X\n\t${NOTE}\n\tX\nls`)).toBe('cat <<-X\n[1 line hidden]\n\tX\nls');
    expect(shortenCommand(`cat <<A <<"B C"\n${NOTE}\nA\n${NOTE}\nB C\nls`)).toBe('cat <<A <<"B C"\n[1 line hidden]\nA\n[1 line hidden]\nB C\nls');
  });

  it('hides the rest when a heredoc or quote never ends', () => {
    expect(shortenCommand(`cat <<EOF\n${NOTE}\n EOF\n${NOTE}`)).toBe('cat <<EOF\n[3 lines hidden]');
    expect(shortenCommand(`git commit -m "one\n${NOTE}`)).toBe('git commit -m "[2 lines hidden]');
  });

  it.each([
    ['a multi-line quote', `git commit -m "feat: x\n\n${NOTE}"`],
    ['a long quote', `gh pr create --body '${NOTE} ${'x'.repeat(130)}'`],
    ['a heredoc in $(…) with an odd bracket', `git commit -m "$(cat <<'EOF'\nfeat: :) "a" it's\n${NOTE}\nEOF\n)" && git push`],
    ['a heredoc in sh -c', `bash -c "cat > f <<X\n${NOTE}\nX"`],
    ['echo to a file', `echo ${NOTE} more > note.md`],
    ['echo -n to a file', `echo -n "${NOTE}" >> note.md`],
    ['echo with the redirect first', `> note.md echo ${NOTE}`],
    ['printf into a command', `printf '%s' "${NOTE}" | tee note.md`],
    ['echo inside a group', `{ echo a; echo ${NOTE}; } > note.md`],
    ['echo inside a subshell', `(echo ${NOTE}; ls) | tee note.md`],
    ['echo inside a loop', `for i in 1; do echo ${NOTE}; done > note.md`],
    ['echo inside $(…)', `x=$(echo ${NOTE} | base64)`],
    ['echo after an assignment', `A=1 echo ${NOTE} > f`],
    ['a here-string', `cat <<< "${NOTE}"`],
    ['a long comment', `ls # ${NOTE} ${'x '.repeat(80)}`],
    ['a list in brackets', `items=(a\n${NOTE})`],
    ['text pasted together from short quotes', `note 'a ${'x'.repeat(100)}'"${NOTE} b ${'y'.repeat(40)}"`],
    ['a quote the reader can not follow', `note $'it\\'s' ${NOTE}`],
  ])('hides %s', (_, command) => {
    const short = shortenCommand(command);
    expect(short).not.toContain(NOTE);
    expect(short).toContain('hidden]');
  });

  it('keeps commands around hidden text readable for rule previews', () => {
    const short = shortenCommand(`python3 - <<'E'\nit's\nE\necho "a" > n.md && npm publish`);
    expect(short).toBe("python3 - <<'E'\n[1 line hidden]\nE\necho [text hidden] > n.md && npm publish");
    expect(readShell(short).commands.map((c) => c.text)).toContain('npm publish');
  });

  it('copes with deep nesting and huge commands', () => {
    expect(shortenCommand(`run ${'"$('.repeat(30_000)}${NOTE}`)).not.toContain(NOTE);
    for (const command of ["echo 'a' | b; ".repeat(8000), '$(x) '.repeat(20_000), '`x` '.repeat(25_000), 'a <<A\n'.repeat(16_000)]) {
      const started = performance.now();
      shortenCommand(command);
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });
});

describe('withoutCd', () => {
  it('drops only a cd that something follows', () => {
    expect(withoutCd('cd "/a b" && pnpm test')).toBe('pnpm test');
    expect(withoutCd('cd ~/api; ls')).toBe('ls');
    expect(withoutCd('cd api\nls')).toBe('ls');
    expect(withoutCd('cd api')).toBe('cd api');
    expect(withoutCd('cd api || exit 1')).toBe('cd api || exit 1');
  });
});
