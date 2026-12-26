import { describe, expect, it } from 'vitest';
import { readShell } from '../src/lib/shell-writes.ts';

const commands = (command: string) => readShell(command, { cwd: '/Users/sam/code/api' }).commands.map((c) => c.text);

describe('the commands a shell command runs', () => {
  it.each<[string, string[]]>([
    ['npm publish', ['npm publish']],
    // Joined, grouped or behind keywords
    ['npm run build & npm publish', ['npm run build', 'npm publish']],
    ['(npm publish)', ['npm publish']],
    ['{ npm publish; }', ['npm publish']],
    ['if npm test; then npm publish; fi', ['npm test', 'npm publish']],
    ['time -p npm publish', ['npm publish']],
    ['case $x in a) npm publish;; esac', ['case $? in a', 'npm publish', 'esac']],
    // Behind another command
    ['sudo -u sam npm publish', ['sudo -u sam npm publish', 'npm publish']],
    ['sudo --user sam npm publish', ['sudo --user sam npm publish', 'npm publish']],
    ['A=1 B=2 npm publish', ['npm publish']],
    ['env A=1 npm publish', ['env A=1 npm publish', 'npm publish']],
    ['nohup nice -n 5 npm publish &', ['nohup nice -n 5 npm publish', 'nice -n 5 npm publish', 'npm publish']],
    ['echo x | xargs npm publish', ['echo x', 'xargs npm publish', 'npm publish']],
    // Inside another command
    ['bash -c "npm test && npm publish"', ['bash -c npm test && npm publish', 'npm test', 'npm publish']],
    ['echo $(npm publish)', ['npm publish', 'echo $?']],
    ['eval "npm publish"', ['eval npm publish', 'npm publish']],
    ['find pkgs -exec npm publish \\;', ['find pkgs -exec npm publish ;', 'npm publish']],
    // Written differently
    ['npm   "publish"', ['npm publish']],
    ['/usr/local/bin/npm publish', ['npm publish']],
    ['c="npm publish"; $c --tag x', ['npm publish --tag x']],
    ['npm publish > log 2>&1', ['npm publish']],
    ['git -C api -c a=b --no-pager push origin main', ['git -C api -c a=b --no-pager push origin main', 'git push origin main']],
    // What can't be known is marked
    ['npm publish $TAG', ['npm publish $?']],
    ['$CMD publish', []],
  ])('%s', (command, expected) => {
    expect(commands(command)).toEqual(expected);
  });

  it('remember how they were typed', () => {
    expect(readShell('cd a && CI=1 "npm" publish 2>&1; (npm  test)').commands).toEqual([
      { text: 'cd a', outer: [] },
      { text: 'npm publish', outer: ['CI=1 "npm" publish 2>&1'] },
      { text: 'npm test', outer: ['npm  test'] },
    ]);
  });

  it('remember what they were wrapped in, but not what they were a script of', () => {
    expect(readShell('sudo env A=1 npm publish').commands.at(-1)).toEqual({ text: 'npm publish', outer: ['sudo env A=1 npm publish', 'env A=1 npm publish'] });
    expect(readShell('bash -c "npm publish"').commands.at(-1)).toEqual({ text: 'npm publish', outer: [] });
  });

  it('are found behind any number of wrappers, quickly', () => {
    const start = performance.now();
    expect(commands(`${'sudo '.repeat(19_000)}npm publish`)).toContain('npm publish');
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("aren't crowded out by the wrappers of earlier commands", () => {
    const command = `${Array.from({ length: 640 }, (_, i) => `sudo true ${i};`).join('')} sudo npm publish`;
    expect(command.length).toBeLessThan(10_000);
    expect(commands(command)).toContain('npm publish');
  });

  it('are limited in number and length', () => {
    const many = commands(Array.from({ length: 5000 }, (_, i) => `echo ${i}`).join(';'));
    expect(many.join('').length).toBeLessThanOrEqual(10_000);
    expect(commands(`echo ${'x'.repeat(50_000)}; npm publish`)).toEqual([`echo ${'x'.repeat(1995)}`, 'npm publish']);
  });
});
