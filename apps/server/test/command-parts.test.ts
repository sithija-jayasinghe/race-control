import { commandParts } from '@race-control/shared';
import { describe, expect, it } from 'vitest';
import { ruleParts } from '../src/lib/command-parts.ts';

const P = 'npm publish';
const hasPublish = (command: string) => ruleParts(command).some((part) => part.startsWith(P));

describe('ruleParts', () => {
  it('splits chains, pipes and lines like before', () => {
    for (const command of ['cd app && npm publish; echo done | tee log\nls || true', 'a & b', 'x "a;b"', '', 'echo "open', "echo 'a' > f; b"]) {
      expect(ruleParts(command)).toEqual(commandParts(command));
    }
  });

  it('keeps quoted text whole and leaves heredoc text out', () => {
    expect(ruleParts('git commit -m "docs; steps && more" && ls')).toEqual(['git commit -m "docs; steps && more"', 'ls']);
    expect(ruleParts("cat > a.md <<'E' && ls\none\ntwo\nE\npwd")).toEqual(["cat > a.md <<'E'", 'ls', 'E', 'pwd']);
  });

  it('keeps quotes inside quotes in one piece', () => {
    expect(ruleParts(`git commit -m "$(echo 'a;b')" && ls`)).toEqual([`git commit -m "$(echo 'a;b')"`, 'ls']);
  });

  it.each([
    ['a note', `cd docs && cat > n.md <<'E'\n${P}\nE\npnpm test`],
    ['a note with an odd quote', `cat > n.md <<'E'\nit's\n${P}\nE\nls`],
    ['an added note', `tee -a n.md <<E >/dev/null\n${P}\nE`],
    ['a commit message', `git commit -m "docs\n${P}\nmore"`],
    ['a commit message with ;', `git -C api commit -m "docs; ${P} steps"`],
    ['a commit message from a heredoc', `git commit -m "$(cat <<'EOF'\nit's (a) note :)\n${P}\nEOF\n)" && git push`],
    ['a pull request', `gh pr create --body "Steps:\n${P}"`],
    ['a search', `grep -rn "a\\|${P}" docs | head -5`],
    ['Python', `python3 - <<'E'\ns = """\n${P}\n"""\nE`],
    ['an echo', `echo "first; ${P}" > n.md`],
  ])('leaves out %s', (_, command) => {
    expect(hasPublish(command)).toBe(false);
  });

  it.each([
    ['another machine', `ssh host "cd app && ${P}"`],
    ['another machine, by heredoc', `ssh host <<E\n${P}\nE`],
    ['a container', `docker exec -i app sh <<E\n${P}\nE`],
    ['a shell', `bash <<E\n${P}\nE`],
    ['a shell after a pipe', `cat <<E | bash\n${P}\nE`],
    ['a shell after two pipes', `cat <<E | tee x | sudo sh\n${P}\nE`],
    ['a shell in >(…)', `cat > >(bash) <<E\n${P}\nE`],
    ['a loop', `cat <<E | while read -r c; do $c; done\n${P}\nE`],
    ['a loop after a file', `cat > l <<E\n${P}\nE\nwhile read -r c; do $c; done < l`],
    ['xargs', `echo "a\n${P}" | xargs -I{} sh -c {}`],
    ['a saved script', `cat > x.sh <<E\n${P}\nE\nbash x.sh`],
    ['a saved script, run by name', `cat > x <<E\n${P}\nE\n./x`],
    ['a saved script, run by path', `cat > /tmp/x <<E\n${P}\nE\n/tmp/x`],
    ['a saved script, by a variable', `cat > $D/x <<E\n${P}\nE\nnohup $D/x`],
    ['a saved script, sourced', `cat > x <<E\n${P}\nE\n. x`],
    ['a saved script inside $(…)', `cat > x <<E\n${P}\nE\necho "$(bash x)"`],
    ['a Makefile', `cat > Makefile <<E\nall:\n\t${P}\nE\nmake`],
    ['a variable', `C="a; ${P}"; eval "$C"`],
    ['a group', `(cat <<E\n${P}\nE\n) | bash`],
    ['git rebase', `git rebase --exec "a; ${P}" main`],
    ['a git alias', `git -c alias.x="!a; ${P}" x`],
    ['a gh alias', `gh alias set x "!a; ${P}"`],
    ['$(…) in a heredoc', `cat <<E\n$(\n${P}\n)\nE`],
    ['a shell on the next line', `cat <<E \\\n| bash\n${P}\nE`],
    ['a script for later', `cat > deploy.sh <<'E'\n${P}\nE`],
    ['a script for later, in quotes', `echo "a; ${P}" > "bin/deploy"`],
    ['a script that says what runs it', `cat > deploy <<'E'\n#!/bin/sh\n${P}\nE`],
    ['a git hook', `cat > .git/hooks/pre-push <<'E'\n${P}\nE\ngit push`],
    ['shell settings', `cat >> ~/.zshrc <<'E'\n${P}\nE`],
    ['$(…) in ${…}', `echo "\${X:-$(a; ${P})}"`],
    ['$(…) in a sum', `echo "$((1 + $(a; ${P})))"`],
    ['$(…) in a list', `x=("$(a\n${P}\n)")`],
    ['a git editor', `GIT_EDITOR="a; ${P}" git commit`],
    ['a git editor that runs a saved file', `cat > n <<'E'\n${P}\nE\nGIT_EDITOR="sh n" git commit`],
    ['a search option that runs a saved file', `cat > n <<'E'\n${P}\nE\nrg --pre "sh n" x`],
    ['backticks in quotes', `git commit -m "x \`true; ${P}\`"`],
    ['a script in quotes', `echo '#!/bin/sh\n${P}' > run`],
    ['a git option', `git fetch --upload-pack "a; ${P}" origin`],
    ['a search option', `rg --pre "a; ${P}" x`],
    ['PowerShell', `cat x <<E | pwsh\n${P}\nE`],
    ['an unknown program', `run-it "a; ${P}"`],
  ])('still checks text for %s', (_, command) => {
    expect(hasPublish(command)).toBe(true);
  });

  it.each([
    ['a heredoc', `cat > n.md <<'E'\nit's "odd\nE\n${P}`],
    ['a heredoc in quotes with an odd quote', `git commit -m "$(cat <<'E'\nit's\nE\n)" && ${P}`],
    ['a heredoc in quotes with an odd bracket', `git commit -m "$(cat <<'E'\na) "b\nE\n)" && ${P}`],
    ['a comment with a quote in $(…)', `echo "$(date # don't\n)" && ${P} && echo 'x'`],
    ['a case in $(…)', `echo "$(case a in a) echo "x";; esac)" && ${P} && echo "y"`],
    ['an escaped quote', `echo $'it\\'s' && ${P} && echo 'x'`],
    ['a << in quotes', `echo "<<E"\n${P}\nE`],
    ['a << in a comment', `ls # <<E\n${P}\nE`],
    ['a shift', `echo $((1<<E))\n${P}\nE`],
    ['a heredoc without an end', `cat <<E\ntext\n E\n${P}`],
    ['two heredocs', `cat <<A - <<B\na\nA\nb\nB\n${P}`],
    ['an open quote', `echo 'x\n${P}`],
  ])('never loses a real command after %s', (_, command) => {
    expect(hasPublish(command)).toBe(true);
  });

  it('finds a command after a very long note, and stays fast', () => {
    expect(hasPublish(`cat > n.md <<'E'\n${'text\n'.repeat(5000)}E\n${P}`)).toBe(true);
    const slow = ['$(x) '.repeat(20_000), "echo 'a;b' | cat; ".repeat(5000), 'cat <<A\nA\n'.repeat(10_000), `echo ${'"$('.repeat(30_000)}`, 'cat <<A\n'.repeat(12_000), '('.repeat(99_000)];
    for (const command of slow) {
      const started = performance.now();
      const parts = ruleParts(command);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(parts.join('').length).toBeLessThanOrEqual(10_000);
    }
  });
});
