import { describe, expect, it } from 'vitest';
import { patchFiles } from '../src/lib/patch-files.ts';

const cwd = '/Users/sam/code/api';
const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
/** The files a patch changes, relative to the repo when they're inside it. */
const files = (text: string, folder = cwd) => {
  const result = patchFiles(text, folder);
  expect(result.unreadable).toBe(false);
  return result.files.map((path) => (path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path));
};

describe('patchFiles', () => {
  it('names every file a real Codex patch touches, with both ends of a move', () => {
    const text = patch(
      '*** Update File: src/a.txt',
      '@@',
      '-two',
      '+three',
      '*** Add File: src/new.txt',
      '+hi',
      '*** Delete File: src/c.txt',
      '*** Update File: src/b.txt',
      '*** Move to: src/d.txt',
      '@@',
      '-old',
      '+new',
    );

    expect(files(text)).toEqual(['src/a.txt', 'src/new.txt', 'src/c.txt', 'src/b.txt', 'src/d.txt']);
  });

  it.each<[string, string, string[]]>([
    ['a path with spaces', patch('*** Add File: my docs/read me.md', '+x'), ['my docs/read me.md']],
    ['a path that climbs', patch('*** Add File: src/../config/x', '+x'), ['config/x']],
    ['a path outside the folder', patch('*** Delete File: ../web/.env'), ['/Users/sam/code/web/.env']],
    ['a full path', patch('*** Delete File: /etc/hosts'), ['/etc/hosts']],
    ['a literal ~', patch('*** Add File: ~/x', '+x'), ['~/x']],
    ['the same file twice', patch('*** Delete File: a', '*** Add File: ./a', '+x'), ['a']],
    ['an empty new file', patch('*** Add File: a'), ['a']],
    ['Windows line endings', patch('*** Add File: a', '+x', '*** Delete File: b').replaceAll('\n', '\r\n'), ['a', 'b']],
    ['blank space around it', `\n  ${patch('*** Delete File: a')}  \n\n`, ['a']],
    ['trailing spaces after a name', patch('*** Delete File: a  \t'), ['a']],
    ['a space only Rust trims', patch('*** Delete File: a\u0085'), ['a']],
    ['an indented header after an added file', patch('*** Add File: a', '+x', '  *** Delete File: .env'), ['a', '.env']],
    ['an indented header after a deleted file', patch('*** Delete File: a', ' *** Add File: .env'), ['a', '.env']],
    ['an indented end', '*** Begin Patch\n*** Delete File: a\n  *** End Patch', ['a']],
    ['an environment', patch('*** Environment ID: env-1', '*** Delete File: a'), ['a']],
    ['a heredoc around it', `<<'EOF'\n${patch('*** Delete File: a')}\nEOF`, ['a']],
    ['an unquoted heredoc around it', `<<EOF\n${patch('*** Delete File: a')}\nEOF`, ['a']],
    ['the end-of-file mark', patch('*** Update File: a', '@@ class A', ' x', '', '+y', '*** End of File'), ['a']],
  ])('reads %s', (_, text, expected) => {
    expect(files(text)).toEqual(expected);
  });

  it('takes headers inside the text of a file as text', () => {
    const text = patch(
      '*** Add File: docs/patches.md',
      '+*** Delete File: .env',
      '*** Update File: docs/other.md',
      '@@',
      ' *** Delete File: .env',
      '-*** Add File: .env',
      '+*** Update File: .env',
      '+*** End Patch',
    );

    expect(files(text)).toEqual(['docs/patches.md', 'docs/other.md']);
  });

  it('reads Windows paths the way the rest of Race Control writes them', () => {
    const text = patch('*** Update File: src\\app.ts', '@@', '-a', '+b', '*** Delete File: D:\\x\\y.txt');

    expect(patchFiles(text, 'C:\\Users\\sam\\api')).toEqual({
      files: ['/c/Users/sam/api/src/app.ts', '/d/x/y.txt'],
      unreadable: false,
    });
  });

  it('keeps \\ in a name that is not on Windows', () => {
    expect(files(patch('*** Delete File: a\\b'))).toEqual(['a\\b']);
  });

  it.each<[string, string]>([
    ['nothing', ''],
    ['no start', '*** Delete File: a\n*** End Patch'],
    ['no end', '*** Begin Patch\n*** Delete File: a'],
    ['no files', patch()],
    ['an unknown header', patch('*** Delete File: a', '*** Rename File: b')],
    ['a header without a space', patch('*** Delete File:a')],
    ['a header without a name', patch('*** Add File: ', '+x')],
    ['a line in a new file without its +', patch('*** Add File: a', 'x')],
    ['text under a deleted file', patch('*** Delete File: a', '-x')],
    ['a stray line in a changed file', patch('*** Update File: a', '@@', '\t*** Delete File: .env')],
    ['a move that belongs to no file', patch('*** Move to: a')],
    ['more after the end', `${patch('*** Delete File: a')}\n*** Delete File: .env`],
    ['a second patch', `${patch('*** Delete File: a')}\n${patch('*** Delete File: .env')}`],
    ['a NUL in a name', patch('*** Delete File: .env\0')],
    ['a line end inside a name', patch('*** Delete File: a\rb')],
    ['half an emoji in a name', patch('*** Delete File: a\uD83D')],
    ['a byte order mark in a name', patch('*** Delete File: \uFEFFa')],
    ['a very long name', patch(`*** Delete File: ${'a'.repeat(1001)}`)],
    ['a shell command', 'rm -rf .'],
  ])('says so when it finds %s', (_, text) => {
    expect(patchFiles(text, cwd)).toEqual({ files: [], unreadable: true });
  });

  it('never shortens a long list', () => {
    const many = (count: number) => patch(...Array.from({ length: count }, (_, i) => `*** Delete File: f${i}`));

    expect(files(many(200))).toHaveLength(200);
    expect(patchFiles(many(201), cwd)).toEqual({ files: [], unreadable: true });
  });

  it('is quick with a huge patch', () => {
    const text = patch('*** Add File: a', `+${' '.repeat(20)}x\n`.repeat(200_000) + '+x', `+${' '.repeat(200_000)}x`);
    const start = performance.now();

    expect(files(text)).toEqual(['a']);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
