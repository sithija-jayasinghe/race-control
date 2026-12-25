import { describe, expect, it } from 'vitest';
import { shellWrites } from '../src/lib/shell-writes.ts';

const cwd = '/Users/sam/code/api';
const run = (command: string) =>
  shellWrites(command, { cwd }).map((path) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path));
/** The files a script writes, run the way Claude does it. */
const writes = (script: string) => run(`python3 - <<'EOF'\n${script}\nEOF`);

describe('inline Python scripts', () => {
  it.each<[string, string[]]>([
    // Opening for writing
    ["open('a.sql', 'w').write('x')", ['a.sql']],
    ['open("a.sql", mode="a")', ['a.sql']],
    ["with open('a.sql', 'r+') as f:\n    f.write('x')", ['a.sql']],
    ["import io\nio.open('a.sql', 'w', encoding='utf-8')", ['a.sql']],
    ["import json\njson.dump({'a': [1, 2]}, open('a.json', 'w'), indent=2)", ['a.json']],
    ["open(\n    'a.sql',  # the file\n    'w',\n)", ['a.sql']],
    // pathlib
    ["from pathlib import Path\nPath('a.sql').write_text('x')", ['a.sql']],
    ["p = pathlib.Path('db') / 'migrations' / '1.sql'\np.write_text(p.read_text().replace('a', 'b'))", ['db/migrations/1.sql']],
    ["root = Path('db')\n(root / '1.sql').unlink()", ['db/1.sql']],
    ["Path('db', '1.sql').resolve().touch()", ['db/1.sql']],
    ["Path('a.sql').open('w')", ['a.sql']],
    ["Path('a.sql').rename('b.sql')", ['a.sql', 'b.sql']],
    // os and shutil
    ["import os\nos.remove('.env')", ['.env']],
    ["os.replace('tmp', '.env')", ['tmp', '.env']],
    ["from os import remove\nremove('.env')", ['.env']],
    ["shutil.copy('x', '.env')", ['.env']],
    ["shutil.move('.env', 'y')", ['.env', 'y']],
    ["shutil.rmtree('db/migrations')", ['db/migrations']],
    ["open(os.path.join('db', 'migrations', '1.sql'), 'w')", ['db/migrations/1.sql']],
    ["os.chdir('db')\nopen('1.sql', 'w')", ['db/1.sql']],
    // Variables
    ["p = 'a.sql'; s = open(p).read()\ns = s.replace('a', 'b')\nopen(p, 'w').write(s)", ['a.sql']],
    ["p: str = 'a.sql'\nopen(p, 'w')", ['a.sql']],
    ["a, b = 'a.sql', 'b.sql'\nopen(b, 'w')", ['b.sql']],
    ["a = b = 'a.sql'\nopen(a, 'w')", ['a.sql']],
    ["d = 'db/'\nopen(d + '1.sql', 'w')", ['db/1.sql']],
    ["d = 'db'\nopen(f'{d}/1.sql', 'w')", ['db/1.sql']],
    ["open('db/'\n     '1.sql', 'w')", ['db/1.sql']],
    ["mode = 'w'\nopen('a.sql', mode)", ['a.sql']],
    // Loops
    ["for p in ['a.sql', 'b.sql']:\n    open(p, 'w')", ['a.sql', 'b.sql']],
    ["files = ('a.sql', 'b.sql')\nfor p in files: Path(p).touch()", ['a.sql', 'b.sql']],
    ["for p, old, new in [('a.sql', 'x', 'y'), ('b.sql', 'x', 'y')]:\n    open(p, 'w')", ['a.sql', 'b.sql']],
    ["edits = {'a.sql': [('x', 'y')], 'b.sql': []}\nfor p, pairs in edits.items():\n    open(p, 'w')", ['a.sql', 'b.sql']],
    ["for k, p in {'x': 'a.sql', 'y': 'b.sql'}.items():\n    open(p, 'w')", ['a.sql', 'b.sql']],
    ["for p in {'a.sql': 1}:\n    open(p, 'w')", ['a.sql']],
    ["[Path(p).unlink() for p in ['a.sql', 'b.sql']]", ['a.sql', 'b.sql']],
    ["import glob\nfor p in sorted(glob.glob('db/migrations/*.sql')):\n    open(p, 'w')", ['db/migrations/*.sql']],
    ["for p in Path('db/migrations').glob('*.sql'):\n    p.write_text('')", ['db/migrations/*.sql']],
    // Its own functions
    ["def sub(p, *pairs):\n    s = open(p).read()\n    open(p, 'w').write(s)\nsub('a.sql', ('x', 'y'))\nsub('b.sql')", ['a.sql', 'b.sql']],
    ["def save(text, path='a.sql'):\n    open(path, 'w')\nsave('x', path='b.sql')", ['a.sql', 'b.sql']],
    // A parameter isn't the variable with the same name
    ["def r(o, n):\n    global s\n\n# note\n    s = s.replace(o, n)\nr('some text', 'other text')\nn = 'a.sql'\nopen(n, 'w')", ['a.sql']],
    ["def save(p):\n    q = Path(p)\n    open(f'{q}.bak', 'w')\np = 'other'\nsave('a.sql')", ['a.sql.bak']],
    ["def one(p): open(p, 'w')\np = 'x.sql'\none('a.sql')", ['a.sql']],
  ])('%s', (script, expected) => {
    expect(writes(script)).toEqual(expected);
  });

  it.each([
    "print(open('.env').read())",
    "open('.env', 'rb')",
    "text = Path('.env').read_text().replace('a', 'b')",
    "s = 'open(\".env\", \"w\")'\nprint(s)",
    "# open('.env', 'w')\nprint(1)",
    '"""\nopen(".env", "w")\n"""',
    "s = r'''\nos.remove(\".env\")\n'''",
    "shutil.copy('.env', 'x/' + name)",
    "import sys\nopen(sys.argv[1], 'w')",
    "open(input(), 'w')",
    "p = '.env' if x else 'y'\nopen(p, 'w')",
    "p = p + 'x'\nopen(p, 'w')",
    "a = b\nb = a\nopen(a, 'w')",
    "os.chdir(where)\nopen('.env', 'w')",
    "api_token = 'abc123'\nopen(f'out-{api_token}.txt', 'w')",
    "def remove(x): pass\nremove('.env')",
    "items.remove('.env')",
  ])('finds nothing in: %s', (script) => {
    const files = writes(script).filter((file) => file !== 'x');
    expect(files).toEqual([]);
  });

  it.each<[string, string[]]>([
    [`python3 -c "open('.env', 'w')"`, ['.env']],
    [`python -uc 'open(".env", "w")'`, ['.env']],
    [`F=.env; python3 -c "open('$F', 'w')"`, ['.env']],
    [`/usr/bin/python3.12 -c "open('.env', 'w')"`, ['.env']],
    ["cd db && python3 <<'EOF'\nopen('1.sql', 'w')\nEOF", ['db/1.sql']],
    ["F=.env\npython3 - <<EOF\nopen('$F', 'w')\nopen('${F}.local', 'w')\nEOF", ['.env', '.env.local']],
    ["python3 - .env x <<'EOF'\nimport sys\nopen(sys.argv[1], 'w')\nEOF", ['.env']],
    ["python3 - <<'EOF' && rm b\nopen('a', 'w')\nEOF", ['a', 'b']],
    [`python3 -c "open(os.path.join(), 'w')"; echo x > .env`, ['.env']],
    // Not filled in, not known, or not the script.
    ["F=.env\npython3 - <<'EOF'\nopen('$F', 'w')\nEOF", ['$F']],
    ["python3 - <<EOF\nopen('$UNKNOWN/.env', 'w')\nEOF", []],
    ["TOKEN=abc123\npython3 - <<EOF\nopen('$TOKEN', 'w')\nEOF", []],
    ["python3 fix.py <<'EOF'\nopen('.env', 'w')\nEOF", []],
    ["python3 -m json.tool <<'EOF'\nopen('.env', 'w')\nEOF", []],
    ["cat <<'EOF'\nopen('.env', 'w')\nEOF", []],
  ])('%s', (command, expected) => {
    expect(run(command)).toEqual(expected);
  });

  it.each([
    ['nested calls', 'open('.repeat(20_000)],
    ['nested brackets', `p = ${'('.repeat(30_000)}\nopen(p, 'w')`],
    ['annotations', `${'a:'.repeat(30_000)}\n`],
    ['long chains', `x${'.touch()'.repeat(10_000)}`],
    ['doubling values', `p = 'aaaaaaaaaa'\n${"p = p + p\n".repeat(5000)}open(p, 'w')`],
    ['variables in a row', `v0 = 'a'\n${Array.from({ length: 5000 }, (_, i) => `v${i + 1} = v${i} + v${i}\n`).join('')}open(v5000, 'w')`],
    ['many loops', `${"for p in x:\n x = [p, p, p]\n".repeat(3000)}open(p, 'w')`],
    ['nested f-strings', `open(${"f'{".repeat(20_000)}`],
    ['many commas', `f(${'a,'.repeat(40_000)})`],
    ['many functions', `def f(a): open(a, 'w')\n${"f(f(f('x')))\n".repeat(5000)}`],
    ['functions in functions', Array.from({ length: 1500 }, (_, i) => `${' '.repeat(i % 60)}def f${i}(a${i}):\n`).join('') + `${' '.repeat(60)}open(x, 'w')\n`.repeat(5000)],
    ['many equals', `${'a=b='.repeat(20_000)}1`],
  ])('stays quick on %s', (_, script) => {
    const start = performance.now();
    expect(writes(script).length).toBeLessThanOrEqual(50);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

it('keeps what it found when a script is too much to read', () => {
  expect(writes(`open('.env', 'w')\n${"open(f('x'), 'w')\n".repeat(15_000)}`)).toEqual(['.env']);
});
