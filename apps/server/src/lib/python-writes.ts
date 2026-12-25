// Which files an inline Python script writes to: `python3 - <<EOF` and `python3 -c` (SPEC section 5).
//
// This reads the script, it never runs one. It looks for calls that write files and works out their paths
// from literals, variables, loops over lists, simple joins and arguments to the script's own functions.
// Anything else is skipped rather than guessed. Not a full parser: apart from a function's parameters, a
// variable stands for every value it's given anywhere in the script.

/** Values one expression can stand for. */
const MAX_VALUES = 50;
/** Places one variable is given a value. */
const MAX_BINDINGS = 200;
/** Expressions inside each other. */
const MAX_DEPTH = 12;
const MAX_FSTRING_DEPTH = 2;
/** Steps taken backwards to find what a method is called on. */
const MAX_CHAIN = 50;

type Token =
  | { kind: 'name' | 'op' | 'number'; text: string }
  /** A string: its text, and the expressions in an f-string. */
  | { kind: 'string'; parts: Array<string | Token[]> }
  /** The end of a statement, and how far the next line is indented. */
  | { kind: 'newline'; indent: number };

/** Part of a script: tokens from `start` up to, not including, `end`. */
type Range = { script: Script; start: number; end: number };
/** One turn of a loop. For `dict.items()`, `pair` is the colon between the key and the value. */
type Item = Range & { pair?: number };

const WORD = /[\p{L}_][\p{L}\p{N}_]*/uy;
const NUMBER = /\d[\w.]*/y;
const OPERATOR = /\*\*=?|\/\/=?|<<=?|>>=?|->|:=|[-+*/%@&|^=!<>]=|\.\.\.|./suy;
const STRING_START = /([A-Za-z]{0,2})('''|"""|'|")/y;
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '\n': '' };

function matchAt(pattern: RegExp, src: string, i: number): RegExpExecArray | null {
  pattern.lastIndex = i;
  return pattern.exec(src);
}

function tokenize(src: string, spend: (amount: number) => void, fDepth = 0): Token[] {
  spend(src.length);
  const tokens: Token[] = [];
  let depth = 0;
  let i = 0;

  const readString = (prefix: string, quote: string): Token => {
    const raw = /r/i.test(prefix);
    const format = /f/i.test(prefix);
    const parts: Array<string | Token[]> = [];
    let text = '';
    while (i < src.length && !src.startsWith(quote, i)) {
      const c = src[i]!;
      // A one-line string that never closes ends with its line.
      if (c === '\n' && quote.length === 1) break;
      if (c === '\\') {
        const next = src[i + 1] ?? '';
        text += raw ? c + next : (ESCAPES[next] ?? c + next);
        i += 2;
      } else if (format && c === '{' && src[i + 1] !== '{') {
        const from = ++i;
        let open = 0;
        // `{name!r:>10}`: the expression ends at `!`, `:` or `}`.
        while (i < src.length && !(open === 0 && /[}!:]/.test(src[i]!)) && !src.startsWith(quote, i)) {
          if ('([{'.includes(src[i]!)) open++;
          else if (')]}'.includes(src[i]!)) open--;
          i++;
        }
        parts.push(text, fDepth < MAX_FSTRING_DEPTH ? tokenize(src.slice(from, i), spend, fDepth + 1) : []);
        text = '';
        while (i < src.length && src[i] !== '}' && !src.startsWith(quote, i)) i++;
        if (src[i] === '}') i++;
      } else {
        // `{{` is one bracket.
        if (format && (c === '{' || c === '}') && src[i + 1] === c) i++;
        text += c;
        i++;
      }
    }
    i += quote.length;
    parts.push(text);
    return { kind: 'string', parts };
  };

  while (i < src.length) {
    const c = src[i]!;
    if (c === '\n') {
      i++;
      if (depth === 0) {
        let indent = 0;
        while (src[i + indent] === ' ' || src[i + indent] === '\t') indent++;
        i += indent;
        // Blank lines and comments don't end a block.
        if (src[i] !== '\n' && src[i] !== '#') tokens.push({ kind: 'newline', indent });
      }
    } else if (/\s/.test(c)) i++;
    else if (c === '\\' && src[i + 1] === '\n') i += 2;
    else if (c === '#') {
      const eol = src.indexOf('\n', i);
      i = eol < 0 ? src.length : eol;
    } else {
      const string = matchAt(STRING_START, src, i);
      if (string && /^(?:[rbfu]|br|rb|fr|rf)?$/i.test(string[1]!)) {
        i += string[0].length;
        tokens.push(readString(string[1]!, string[2]!));
        continue;
      }
      const word = matchAt(WORD, src, i);
      const number = word ? null : matchAt(NUMBER, src, i);
      const text = (word ?? number ?? matchAt(OPERATOR, src, i))![0];
      tokens.push({ kind: word ? 'name' : number ? 'number' : 'op', text });
      if ('([{'.includes(text)) depth++;
      else if (')]}'.includes(text)) depth = Math.max(0, depth - 1);
      i += text.length;
    }
  }
  return tokens;
}

/** Tokens, with each bracket's partner. */
class Script {
  readonly tokens: Token[];
  /** Opening bracket to closing one, and back. An unclosed one closes at the end. */
  readonly partner = new Map<number, number>();
  /** For an expression in an f-string: where that string is in the whole script. */
  readonly at: number | undefined;

  constructor(tokens: Token[], at?: number) {
    this.tokens = tokens;
    this.at = at;
    const open: number[] = [];
    tokens.forEach((token, i) => {
      if (token.kind !== 'op') return;
      if ('([{'.includes(token.text)) open.push(i);
      else if (')]}'.includes(token.text)) {
        const from = open.pop();
        if (from === undefined) return;
        this.partner.set(from, i);
        this.partner.set(i, from);
      }
    });
    for (const i of open) this.partner.set(i, tokens.length);
  }

  /** The token's text, or undefined for strings, line ends and anything outside the script. */
  text(i: number): string | undefined {
    const token = this.tokens[i];
    return token && token.kind !== 'string' && token.kind !== 'newline' ? token.text : undefined;
  }

  name(i: number): string | undefined {
    const token = this.tokens[i];
    return token?.kind === 'name' ? token.text : undefined;
  }

  /** The next token at the same level: past the whole group if this one opens a bracket. */
  next(i: number): number {
    const text = this.text(i);
    return text !== undefined && '([{'.includes(text) ? (this.partner.get(i) ?? i) + 1 : i + 1;
  }
}

/** One of the script's functions. Its parameters are its own, whatever else has their names. */
type Func = { params: string[]; id: number; parent: Func | undefined };

const SECRET_NAME = /pass|pwd|secret|token|key|auth|cred/i;
/** Functions that write, by module: which arguments are the files. */
const MODULE_WRITES: Record<string, Record<string, number[]>> = {
  os: { remove: [0], unlink: [0], rmdir: [0], removedirs: [0], truncate: [0], rename: [0, 1], renames: [0, 1], replace: [0, 1] },
  shutil: { copy: [1], copy2: [1], copyfile: [1], copytree: [1], move: [0, 1], rmtree: [0] },
};
/** `Path` methods that write the path they're called on. */
const PATH_WRITES = new Set(['write_text', 'write_bytes', 'unlink', 'touch', 'rmdir']);
/** Calls that hand back the path they're given. */
const SAME_PATH = new Set(['Path', 'PurePath', 'PosixPath', 'str', 'expanduser', 'abspath', 'realpath', 'normpath', 'fspath', 'glob', 'iglob', 'sorted']);
const SAME_PATH_METHODS = new Set(['resolve', 'absolute', 'expanduser', 'as_posix']);

class Reader {
  private readonly bindings = new Map<string, Range[]>();
  private readonly functions = new Map<string, Func>();
  /** The function each token is in. */
  private readonly scopes: Array<Func | undefined> = [];
  /** `from os import remove`: the name to its module. */
  private readonly imported = new Map<string, string>();
  private readonly known = new Map<string, string[]>();

  private readonly script: Script;
  private readonly argv: string[];
  private readonly spend: (amount: number) => void;

  constructor(script: Script, argv: string[], spend: (amount: number) => void) {
    this.script = script;
    this.argv = argv;
    this.spend = spend;
  }

  private bind(name: string, range: Range, key = this.key(name, range)) {
    this.spend(1);
    if (SECRET_NAME.test(name)) return;
    const ranges = this.bindings.get(key) ?? [];
    // Real scripts stay far below this.
    if (ranges.length >= MAX_BINDINGS) return;
    ranges.push(range);
    this.bindings.set(key, ranges);
  }

  /** What a name means at a place in the script: a parameter there, or a variable. */
  private key(name: string, { script, start }: Pick<Range, 'script' | 'start'>): string {
    let func = this.scopes[script.at ?? start];
    for (; func; func = func.parent) {
      this.spend(1);
      if (func.params.includes(name)) return `${func.id}:${name}`;
    }
    return name;
  }

  /** Marks which function each token is in, by indentation. */
  private findFunctions() {
    const { script } = this;
    const { tokens } = script;
    const open: Array<{ func: Func; indent: number }> = [];
    let indent = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.kind === 'newline') {
        indent = token.indent;
        while (open.length > 0 && indent <= open.at(-1)!.indent) open.pop();
      }
      this.scopes[i] = open.at(-1)?.func;
      if (script.name(i) !== 'def' || !script.name(i + 1) || script.text(i + 2) !== '(') continue;
      const params = this.split(this.inside(script, i + 2));
      const func = { params: params.map((param) => script.name(param.start) ?? ''), id: i, parent: open.at(-1)?.func };
      this.functions.set(script.name(i + 1)!, func);
      open.push({ func, indent });
      for (const param of params) {
        const name = script.name(param.start);
        const equals = this.find(script, param.start, param.end, (text) => text === '=');
        if (equals < param.end && name) this.bind(name, { ...param, start: equals + 1 }, `${i}:${name}`);
      }
    }
  }

  /** The first token at this level that `stop` accepts, or `end`. */
  private find(script: Script, start: number, end: number, stop: (text: string | undefined, i: number) => boolean): number {
    let i = start;
    while (i < end) {
      this.spend(1);
      if (stop(script.text(i), i)) return i;
      i = script.next(i);
    }
    return end;
  }

  private split(range: Range, separator = ','): Range[] {
    const parts: Range[] = [];
    let start = range.start;
    while (start < range.end) {
      const end = this.find(range.script, start, range.end, (text) => text === separator);
      if (end > start) parts.push({ ...range, start, end });
      start = end + 1;
    }
    return parts;
  }

  /** What's inside the bracket at `i`. */
  private inside(script: Script, i: number): Range {
    return { script, start: i + 1, end: script.partner.get(i) ?? script.tokens.length };
  }

  private args(script: Script, open: number): { positional: Range[]; named: Map<string, Range> } {
    const positional: Range[] = [];
    const named = new Map<string, Range>();
    for (const part of this.split(this.inside(script, open))) {
      const name = script.name(part.start);
      if (name && script.text(part.start + 1) === '=') named.set(name, { ...part, start: part.start + 2 });
      else positional.push(part);
    }
    return { positional, named };
  }

  /** Gives `a, b` the values of a tuple, or `a` a whole value. */
  private assign(targets: Range[], value: Range) {
    const { script } = value;
    if (targets.length === 1) {
      const name = targets[0]!.end === targets[0]!.start + 1 ? targets[0]!.script.name(targets[0]!.start) : undefined;
      if (name) this.bind(name, value, this.key(name, targets[0]!));
      return;
    }
    const first = script.text(value.start);
    const bracketed = (first === '(' || first === '[') && script.next(value.start) >= value.end;
    const values = this.split(bracketed ? this.inside(script, value.start) : value);
    targets.forEach((target, i) => {
      const name = target.end === target.start + 1 ? target.script.name(target.start) : undefined;
      if (name && values[i]) this.bind(name, values[i], this.key(name, target));
    });
  }

  /** What a `for` loop goes over, one range per turn. */
  private items(range: Range, depth = 0): Item[] {
    const { script, start } = range;
    this.spend(1);
    if (depth > MAX_DEPTH) return [];
    const text = script.text(start);
    const after = script.next(start);
    if (text === '[' || text === '(' || text === '{') {
      const items = this.split(this.inside(script, start));
      if (text !== '{') return after >= range.end ? items : [];
      // A dict: its keys, or key and value with `.items()`.
      const pairs = script.text(after) === '.' && script.text(after + 1) === 'items';
      return items.map((item) => {
        const colon = this.find(script, item.start, item.end, (t) => t === ':');
        return pairs ? { ...item, pair: colon } : { ...item, end: colon };
      });
    }
    const name = script.name(start);
    if (name === 'sorted' && script.text(start + 1) === '(') return this.items(this.inside(script, start + 1), depth + 1);
    if (name && (after >= range.end || (script.text(after) === '.' && /^(?:items|keys)$/.test(script.text(after + 1) ?? '')))) {
      const pairs = script.text(after + 1) === 'items' && after < range.end;
      return (this.bindings.get(this.key(name, range)) ?? []).flatMap((value) =>
        this.items(value, depth + 1).map((item) => {
          if (script.text(value.start) !== '{' || !pairs) return item;
          // Bound to a dict: the item is only its key so far, so take the value too.
          const end = this.find(script, item.end, value.end, (t) => t === ',' || t === '}');
          return { ...item, pair: item.end, end };
        }),
      );
    }
    // Files found by a pattern stand for the pattern: `for p in Path("db").glob("*.sql")`.
    const glob = this.find(script, start, range.end, (t) => t === 'glob' || t === 'iglob' || t === 'rglob');
    return glob < range.end ? [range] : [];
  }

  /** Collects functions and imports, then everything a name is given. */
  private collect() {
    const { script } = this;
    const { tokens } = script;
    this.findFunctions();
    for (let i = 0; i < tokens.length; i++) {
      if (script.name(i) === 'from' && Object.hasOwn(MODULE_WRITES, script.name(i + 1) ?? '') && script.name(i + 2) === 'import') {
        for (let j = i + 3; script.name(j) || script.text(j) === ',' || script.text(j) === '('; j++) {
          this.spend(1);
          if (script.name(j)) this.imported.set(script.name(j)!, script.name(i + 1)!);
        }
      }
    }

    const loops: Array<{ targets: Range[]; over: Range }> = [];
    let statement = true;
    for (let i = 0; i < tokens.length; i++) {
      const name = script.name(i);
      if (name === 'for') {
        const to = this.find(script, i + 1, tokens.length, (text, j) => text === 'in' || tokens[j]!.kind === 'newline');
        const end = this.find(script, to + 1, tokens.length, (text, j) => {
          return text === ':' || text === 'if' || text === 'for' || text === ')' || text === ']' || text === '}' || tokens[j]!.kind === 'newline';
        });
        if (script.text(to) === 'in') loops.push({ targets: this.split({ script, start: i + 1, end: to }), over: { script, start: to + 1, end } });
      } else if (name && this.functions.has(name) && script.text(i + 1) === '(' && script.text(i - 1) !== 'def' && script.text(i - 1) !== '.') {
        const { positional, named } = this.args(script, i + 1);
        const { params, id } = this.functions.get(name)!;
        positional.forEach((value, at) => params[at] && this.bind(params[at], value, `${id}:${params[at]}`));
        for (const [param, value] of named) this.bind(param, value, `${id}:${param}`);
      } else if (statement && name) {
        const end = this.find(script, i, tokens.length, (text, j) => text === ';' || tokens[j]!.kind === 'newline');
        const parts = this.split({ script, start: i, end }, '=');
        const value = parts.at(-1)!;
        for (const target of parts.slice(0, -1)) {
          // `path: str = …`
          const colon = this.find(script, target.start, target.end, (text) => text === ':');
          this.assign(this.split({ ...target, end: colon }), value);
        }
      }
      statement = tokens[i]!.kind === 'newline' || script.text(i) === ';' || script.text(i) === ':';
    }

    for (const { targets, over } of loops) {
      for (const item of this.items(over)) {
        const { pair } = item;
        if (pair === undefined) this.assign(targets, item);
        else {
          if (targets[0]) this.assign([targets[0]], { script, start: item.start, end: pair });
          if (targets[1]) this.assign([targets[1]], { script, start: pair + 1, end: item.end });
        }
      }
    }
  }

  /** The strings a name can stand for. */
  private lookup(plainName: string, place: Pick<Range, 'script' | 'start'>, depth: number): string[] {
    const name = this.key(plainName, place);
    const known = this.known.get(name);
    if (known) return known;
    // Also ends `path = path + "x"`.
    this.known.set(name, []);
    const values = new Set<string>();
    for (const range of this.bindings.get(name) ?? []) {
      for (const value of this.evaluate(range, depth + 1)) if (values.size < MAX_VALUES) values.add(value);
    }
    this.known.set(name, [...values]);
    return [...values];
  }

  private combine(left: string[], right: string[], separator = ''): string[] {
    const out: string[] = [];
    for (const a of left) {
      for (const b of right) {
        if (out.length >= MAX_VALUES) return out;
        // Joining onto an absolute path starts again from it.
        const value = separator && b.startsWith('/') ? b : a + separator + b;
        this.spend(value.length + 1);
        out.push(value);
      }
    }
    return out;
  }

  /** The strings an expression can stand for: none when that isn't known. */
  private evaluate(range: Range, depth = 0): string[] {
    this.spend(1);
    if (depth > MAX_DEPTH) return [];
    const { script, end } = range;
    let i = range.start;
    let values: string[] | null = null;
    let operator = '';
    while (i < end) {
      const term = this.term(script, i, end, depth);
      if (term.values.length === 0) return [];
      values = values === null ? term.values : this.combine(values, term.values, operator === '/' ? '/' : '');
      i = term.next;
      if (i >= end) break;
      operator = script.text(i) ?? '';
      if (operator !== '+' && operator !== '/') return [];
      i++;
    }
    return values ?? [];
  }

  private term(script: Script, start: number, end: number, depth: number): { values: string[]; next: number } {
    const unknown = { values: [], next: end };
    const token = script.tokens[start];
    let values: string[];
    let i = start;
    if (token?.kind === 'string') {
      values = [''];
      // Strings side by side are one string.
      for (; i < end && script.tokens[i]!.kind === 'string'; i++) {
        for (const part of (script.tokens[i] as Extract<Token, { kind: 'string' }>).parts) {
          if (typeof part === 'string') values = this.combine(values, [part]);
          else {
            const inner = new Script(part, script.at ?? i);
            values = this.combine(values, this.evaluate({ script: inner, start: 0, end: part.length }, depth + 1));
          }
        }
      }
    } else if (script.text(start) === '(') {
      values = this.evaluate(this.inside(script, start), depth + 1);
      i = script.next(start);
    } else if (token?.kind === 'name') {
      // `os.path.join(…)`, `Path(…)`, `sys.argv[1]` or a plain name.
      let last = start;
      while (script.text(last + 1) === '.' && script.name(last + 2) && last + 2 < end) last += 2;
      const name = script.name(last)!;
      if (script.text(last + 1) === '(' && last + 1 < end) {
        const { positional } = this.args(script, last + 1);
        if (last > start && (SAME_PATH_METHODS.has(name) || /^r?glob$/.test(name)) && !(script.name(start) === 'glob' || script.name(start) === 'os')) {
          // A method on a variable: `path.resolve()`, `root.glob("*.sql")`.
          if (last !== start + 2) return unknown;
          values = this.lookup(script.name(start)!, { script, start }, depth);
          i = start + 1;
        } else {
          if (name === 'join' && last > start) {
            values = positional.map((arg) => this.evaluate(arg, depth + 1)).reduce((all, next) => this.combine(all, next, '/'));
          } else if (SAME_PATH.has(name) && positional[0]) {
            values = positional.map((arg) => this.evaluate(arg, depth + 1)).reduce((all, next) => this.combine(all, next, '/'));
          } else return unknown;
          i = script.next(last + 1);
        }
      } else if (script.name(start) === 'sys' && name === 'argv' && script.text(last + 1) === '[') {
        const value = this.argv[Number(script.text(last + 2))];
        values = value ? [value] : [];
        i = script.next(last + 1);
      } else if (last === start) {
        values = this.lookup(name, { script, start }, depth);
        i = start + 1;
      } else return unknown;
    } else return unknown;

    // `.resolve()` and `.glob("*.sql")` on any of the above.
    while (i < end && script.text(i) === '.' && script.text(i + 2) === '(') {
      const method = script.name(i + 1) ?? '';
      if (/^r?glob$/.test(method)) {
        const [pattern] = this.args(script, i + 2).positional;
        values = pattern ? this.combine(values, this.evaluate(pattern, depth + 1), '/') : [];
      } else if (!SAME_PATH_METHODS.has(method)) return unknown;
      i = script.next(i + 2);
    }
    return { values, next: i };
  }

  /** What the method at `dot` is called on: `Path("x")` in `Path("x").touch()`. */
  private receiver(dot: number): Range {
    const { script } = this;
    let start = dot;
    for (let steps = 0; start > 0 && steps < MAX_CHAIN; steps++) {
      const before = script.text(start - 1);
      if (before === ')' || before === ']') start = script.partner.get(start - 1) ?? start - 1;
      else if (script.tokens[start - 1]!.kind === 'string' || before === '.') start--;
      else if (script.name(start - 1) && script.text(start) !== undefined && /^[.([]$/.test(script.text(start)!)) start--;
      else break;
    }
    return { script, start, end: dot };
  }

  private writes(mode: Range | undefined): boolean {
    return !!mode && this.evaluate(mode).some((value) => /^[rwaxbtU+]+$/.test(value) && /[wax+]/.test(value));
  }

  read(add: (path: string) => void) {
    const { script } = this;
    this.collect();
    let folders: string[] | undefined;
    const found: string[] = [];
    const addAll = (range: Range | undefined) => {
      if (range) found.push(...this.evaluate(range));
    };

    try {
      for (let i = 0; i < script.tokens.length; i++) {
        const name = script.name(i);
        if (!name || script.text(i + 1) !== '(' || script.text(i - 1) === 'def') continue;
        const method = script.text(i - 1) === '.';
        const module = method ? (script.text(i - 3) === '.' ? undefined : script.name(i - 2)) : this.imported.get(name);

        if (name === 'open' && (!method || module === 'io' || module === 'codecs')) {
          const { positional, named } = this.args(script, i + 1);
          if (this.writes(named.get('mode') ?? positional[1])) addAll(named.get('file') ?? positional[0]);
        } else if (module === 'os' && name === 'chdir') {
          folders = [...(folders ?? []), ...this.evaluate(this.inside(script, i + 1))];
        } else if (module && Object.hasOwn(MODULE_WRITES, module) && Object.hasOwn(MODULE_WRITES[module]!, name)) {
          const { positional } = this.args(script, i + 1);
          for (const at of MODULE_WRITES[module]![name]!) addAll(positional[at]);
        } else if (method) {
          if (PATH_WRITES.has(name)) addAll(this.receiver(i - 1));
          else if (name === 'open') {
            const { positional, named } = this.args(script, i + 1);
            if (this.writes(named.get('mode') ?? positional[0])) addAll(this.receiver(i - 1));
          } else if (name === 'rename' || name === 'replace') {
            // `text.replace(a, b)` is on a string; a `Path`'s takes one argument.
            const { positional } = this.args(script, i + 1);
            if (positional.length !== 1) continue;
            addAll(this.receiver(i - 1));
            addAll(positional[0]);
          }
        }
      }
    } finally {
      // Also when `spend` stops it part way.
      for (const path of found) {
        // A line of text, or a value that wasn't filled in.
        if (!path || /[\n\0]/.test(path)) continue;
        if (folders === undefined || /^[/~]/.test(path)) add(path);
        // After an `os.chdir`: from there, or nothing when it isn't known.
        else for (const folder of folders) add(`${folder}/${path}`);
      }
    }
  }
}

/**
 * Calls `add` with each file a Python script would write, change or delete. `argv` is what `sys.argv` holds.
 * `spend` is told how much work is done and may throw to stop it.
 */
export function pythonWrites(source: string, options: { argv: string[]; spend: (amount: number) => void; add: (path: string) => void }) {
  new Reader(new Script(tokenize(source, options.spend)), options.argv, options.spend).read(options.add);
}
