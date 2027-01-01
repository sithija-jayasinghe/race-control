import { posix } from 'node:path';
import { patchFiles } from './patch-files.ts';
import { pythonWrites } from './python-writes.ts';
import { toPosixPath } from './windows-paths.ts';

// Which files a shell command writes to, so file rules also cover edits made through Bash, and which commands
// it runs, so command rules see through `sudo`, `sh -c` and the like (SPEC section 5). Also which files it
// prints, so Team Radio knows what an agent that reads through the shell has seen (SPEC section 12).
//
// This reads a command, it never runs one. It understands redirects and the usual file commands, follows
// `cd` and simple variables, and skips anything it can't work out (`> $(…)`, a script that writes files
// itself). One pass over the text with fixed limits, so no command can make the hook endpoint hang.

const MAX_LENGTH = 100_000;
/** `$(…)`, `sh -c '…'` and the like inside each other. */
const MAX_DEPTH = 4;
const MAX_FILES = 50;
const MAX_PATH = 1000;
/** Values one word can stand for, e.g. in `for f in a b c`. */
const MAX_VALUES = 50;
/**
 * Total work, in characters read, values expanded and steps taken. What was found by then still counts.
 * The heaviest of 2,960 real commands needed about 31,000.
 */
const MAX_WORK = 300_000;
/** Commands are matched against every rule, so what's returned is limited, like the typed text is. */
const MAX_COMMAND_TEXT = 2000;
const MAX_COMMANDS_TEXT = 10_000;
/** Layers kept of `sudo env nohup …`, besides the command itself. */
const MAX_FORMS = 8;
/** Stands in for an argument that can't be known, so a rule for exactly `npm publish` isn't one for `npm publish $X`. */
const UNKNOWN = '$?';

/**
 * A command as it runs, with quotes, spacing, variables and folders (`/usr/bin/npm`) worked out. May hold
 * secrets that were in the command: match on it, never store, log or show it.
 */
export type ShellCommand = {
  text: string;
  /**
   * The same command with what was in front of it, outermost first: `sudo npm publish` around `npm publish`.
   * Starts with how it was typed, when that's different: `npm "publish" 2>&1`.
   */
  outer: string[];
};

type Part =
  | { kind: 'text'; text: string }
  /** An unquoted `~` at the start of a word. */
  | { kind: 'home' }
  | { kind: 'var'; name: string; quoted: boolean }
  /** `$(…)`, backticks or `<(…)`: its output is unknown, but it can write files too. */
  | { kind: 'script'; text: string }
  | { kind: 'unknown' };
type Word = Part[];
type Token =
  | { kind: 'word'; word: Word }
  /** Ends a command: `;`, `&&`, `|`, a new line. */
  | { kind: 'end' }
  | { kind: 'open' }
  | { kind: 'close' }
  | { kind: 'write'; toFd: boolean }
  /** `<` and `<<<`: the next word is input, not an argument. */
  | { kind: 'read' }
  | { kind: 'heredoc'; body: string; quoted: boolean };

const SPACE = /\s/;
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;

/** The index just after the bracket that closes the one before `i`, skipping quoted text. */
function closing(src: string, i: number, open: string, close: string): number {
  let depth = 1;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '\\') i++;
    else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      i = end < 0 ? src.length : end;
    } else if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') i += 2;
        else if (src[i] === '$' && src[i + 1] === '(') i = closing(src, i + 2, '(', ')');
        else i++;
      }
    } else if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
    i++;
  }
  return src.length + 1;
}

/** Reads the `$…` or backtick at `i`. */
function readExpansion(src: string, i: number, quoted: boolean): { part: Part; next: number } {
  if (src[i] === '`') {
    let end = i + 1;
    while (end < src.length && src[end] !== '`') end += src[end] === '\\' ? 2 : 1;
    return { part: { kind: 'script', text: src.slice(i + 1, end) }, next: end + 1 };
  }
  if (src.startsWith('$((', i)) return { part: { kind: 'unknown' }, next: closing(src, i + 2, '(', ')') };
  if (src[i + 1] === '(') {
    const next = closing(src, i + 2, '(', ')');
    return { part: { kind: 'script', text: src.slice(i + 2, next - 1) }, next };
  }
  if (src[i + 1] === '{') {
    const next = closing(src, i + 2, '{', '}');
    const name = src.slice(i + 2, next - 1);
    return { part: /^[A-Za-z_]\w*$/.test(name) ? { kind: 'var', name, quoted } : { kind: 'unknown' }, next };
  }
  NAME.lastIndex = i + 1;
  const name = NAME.exec(src)?.[0];
  if (name) return { part: { kind: 'var', name, quoted }, next: i + 1 + name.length };
  // `$1`, `$?`, `$@`, or a plain dollar sign.
  if (/[0-9?@*#$!-]/.test(src[i + 1] ?? '')) return { part: { kind: 'unknown' }, next: i + 2 };
  return { part: { kind: 'text', text: '$' }, next: i + 1 };
}

/** Where a stretch of text starts, and the index just after it. */
export type Span = { from: number; to: number };
/** Parts of the text the tokens leave out, for `shortenCommand`. */
export type ShellNotes = { quotes: Span[]; scripts: Span[]; skipped: Span[] };

/** Splits a command into tokens. `at` and `end` say where each one is in `src`. */
export function tokenize(src: string, notes?: ShellNotes): Array<Token & { at: number; end: number }> {
  const tokens: Array<Token & { at: number; end: number }> = [];
  const note = (kind: keyof ShellNotes, from: number, to: number) => notes?.[kind].push({ from, to: Math.min(to, src.length) });
  const noteScript = (part: Part, from: number, next: number) => {
    if (part.kind === 'script') note('scripts', from + (src[from] === '`' ? 1 : 2), next - 1);
    else if (part.kind === 'unknown') note('skipped', from, next);
  };
  /** Where the token being read starts. */
  let at = 0;
  const push = (token: Token) => tokens.push(Object.assign(token, { at, end: Math.min(i, src.length) }));
  /** Heredocs announced on this line; their bodies start on the next. */
  let heredocs: Array<{ token: Extract<Token, { kind: 'heredoc' }>; tag: string; tabs: boolean }> = [];
  let i = 0;
  let commandStart = true;

  const readWord = (): Word => {
    const word: Word = [];
    let text = '';
    const flush = () => {
      if (text) word.push({ kind: 'text', text });
      text = '';
    };
    const start = i;
    while (i < src.length) {
      const c = src[i]!;
      if (c === '\\') {
        if (src[i + 1] !== '\n') text += src[i + 1] ?? '';
        i += 2;
      } else if (c === "'" || (c === '$' && src[i + 1] === "'")) {
        const from = c === '$' ? i + 2 : i + 1;
        const end = src.indexOf("'", from);
        text += src.slice(from, end < 0 ? src.length : end);
        note('quotes', from, end < 0 ? src.length : end);
        i = end < 0 ? src.length : end + 1;
      } else if (c === '"') {
        const from = ++i;
        while (i < src.length && src[i] !== '"') {
          if (src[i] === '\\' && /[$`"\\\n]/.test(src[i + 1] ?? '')) {
            if (src[i + 1] !== '\n') text += src[i + 1];
            i += 2;
          } else if (src[i] === '$' || src[i] === '`') {
            flush();
            const { part, next } = readExpansion(src, i, true);
            word.push(part);
            noteScript(part, i, next);
            i = next;
          } else text += src[i++];
        }
        note('quotes', from, i);
        i++;
      } else if (c === '$' || c === '`') {
        flush();
        const { part, next } = readExpansion(src, i, false);
        word.push(part);
        noteScript(part, i, next);
        i = next;
      } else if (c === '~' && i === start && /^(?:\/|\s|$|[;&|)])/.test(src.slice(i + 1, i + 2))) {
        word.push({ kind: 'home' });
        i++;
      } else if (c === '(' && text.endsWith('=') && word.length === 0) {
        // An array: `files=(a b)`.
        flush();
        word.push({ kind: 'unknown' });
        const from = i + 1;
        i = closing(src, from, '(', ')');
        note('skipped', from, i - 1);
      } else if (SPACE.test(c) || ';&|<>()'.includes(c)) break;
      else {
        text += c;
        i++;
      }
    }
    flush();
    return word;
  };

  while (i < src.length) {
    const c = src[i]!;
    at = i;
    if (c === '\n') {
      i++;
      for (const { token, tag, tabs } of heredocs) {
        const from = i;
        let end = src.length;
        while (i < src.length) {
          const eol = src.indexOf('\n', i);
          const line = src.slice(i, eol < 0 ? src.length : eol);
          const lineStart = i;
          i = eol < 0 ? src.length : eol + 1;
          if ((tabs ? line.replace(/^\t+/, '') : line) === tag) {
            end = lineStart;
            break;
          }
        }
        token.body = src.slice(from, end);
      }
      heredocs = [];
      push({ kind: 'end' });
      commandStart = true;
    } else if (c === '\\' && src[i + 1] === '\n') i += 2;
    else if (SPACE.test(c)) i++;
    else if (c === '#') {
      const eol = src.indexOf('\n', i);
      i = eol < 0 ? src.length : eol;
      note('skipped', at + 1, i);
    } else if (c === '(' && src[i + 1] === '(' && commandStart) {
      // Arithmetic, where `>` compares.
      i = closing(src, i + 1, '(', ')');
      note('skipped', at, i);
    } else if (c === '(' || c === ')') {
      push({ kind: c === '(' ? 'open' : 'close' });
      commandStart = true;
      i++;
    } else if (c === '>' || c === '<' || (c === '&' && src[i + 1] === '>')) {
      if (src[i + 1] === '(') {
        const next = closing(src, i + 2, '(', ')');
        note('scripts', i + 2, next - 1);
        const text = src.slice(i + 2, next - 1);
        i = next;
        push({ kind: 'word', word: [{ kind: 'script', text }] });
        continue;
      }
      const op = /^(?:&>>?|>>|>\||>&|>|<<<|<<-?|<>|<&|<)/.exec(src.slice(i, i + 3))![0];
      i += op.length;
      if (op === '<<' || op === '<<-') {
        while (src[i] === ' ' || src[i] === '\t') i++;
        const tagStart = i;
        const tag = readWord();
        // `<<'EOF'` takes the body as it is; `<<EOF` fills in variables.
        const token: Token = { kind: 'heredoc', body: '', quoted: /['"\\]/.test(src.slice(tagStart, i)) };
        push(token);
        heredocs.push({ token, tag: tag.map((p) => (p.kind === 'text' ? p.text : '')).join(''), tabs: op === '<<-' });
      } else if (op === '<' || op === '<<<' || op === '<&') push({ kind: 'read' });
      else push({ kind: 'write', toFd: op === '>&' });
    } else if (';&|'.includes(c)) {
      push({ kind: 'end' });
      commandStart = true;
      i++;
    } else {
      const start = i;
      const word = readWord();
      // `2>file`: the number is a file descriptor, not an argument.
      if ((src[i] === '>' || src[i] === '<') && /^\d+$/.test(src.slice(start, i))) continue;
      push({ kind: 'word', word });
      commandStart = false;
    }
  }
  return tokens;
}

/** What a word can stand for, or null when it can't be known without running the command. */
type Values = string[] | null;

type State = {
  /** Null after a `cd` to somewhere unknown. */
  cwd: string | null;
  previous: string | null;
  vars: Map<string, Values>;
};

type Context = {
  files: Set<string>;
  /** Files it prints. */
  reads: Set<string>;
  commands: Map<string, ShellCommand>;
  /** Characters of command text that can still be returned. */
  room: { inner: number; outer: number };
  home: string;
  root: string | undefined;
  work: number;
  /** A patch in it changes files that couldn't all be named. */
  unreadable: boolean;
};

class TooMuchWork extends Error {}

function spend(ctx: Context, amount: number) {
  ctx.work += amount;
  if (ctx.work > MAX_WORK) throw new TooMuchWork();
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
/** Before a command: `if npm publish`, `{ npm publish`. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'fi', 'done']);
/** Commands that run the command after them, and their options that take a value. */
const WRAPPERS: Record<string, string> = {
  sudo: 'ughpCrt',
  env: 'uCS',
  command: '',
  builtin: '',
  exec: 'a',
  doas: 'uC',
  setsid: '',
  stdbuf: 'ioe',
  nohup: '',
  nice: 'n',
  timeout: 'ks',
  xargs: 'IinLPsdaE',
};
/** The wrappers' long options that take the next argument as their value. */
const WRAPPER_LONG = /^--(?:user|group|host|prompt|chdir|chroot|role|type|command-timeout|close-from|unset|adjustment|signal|kill-after|input|output|error|max-args|max-procs|max-lines|max-chars|delimiter|arg-file)$/;
/** git's own options, before its command, that take the next argument as their value. */
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);
const DECLARE = new Set(['export', 'local', 'declare', 'readonly', 'typeset']);
/** Never expanded: the value would end up in a stored file path, where nothing marks it as a secret. */
const SECRET_NAME = /pass|pwd|secret|token|key|auth|cred/i;
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;

/**
 * Splits arguments into options and the rest. `valued` lists the short options that take a value and
 * `valuedLong` the long ones; their values are returned under the option's name.
 */
function parseArgs(args: string[], valued = '', valuedLong: string[] = []) {
  const options = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const [name = '', value] = arg.slice(2).split(/=(.*)/s);
      options.set(name, value ?? (valuedLong.includes(name) ? (args[++i] ?? '') : ''));
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j]!;
        if (valued.includes(flag)) {
          options.set(flag, arg.slice(j + 1) || (args[++i] ?? ''));
          break;
        }
        options.set(flag, '');
      }
    } else rest.push(arg);
  }
  return { options, rest };
}

/** The files `cp`, `mv` and friends end up writing. */
function copyTargets(args: string[], valued: string, valuedLong: string[]): { sources: string[]; written: string[] } {
  const { options, rest } = parseArgs(args, `${valued}t`, [...valuedLong, 'target-directory']);
  const folder = options.get('t') ?? options.get('target-directory');
  const sources = folder === undefined ? rest.slice(0, -1) : rest;
  const to = folder ?? rest.at(-1);
  if (to === undefined || sources.length === 0) return { sources: [], written: [] };
  const intoFolder = folder !== undefined || sources.length > 1 || /(?:^|\/)\.{0,2}$/.test(to);
  return { sources, written: intoFolder ? sources.map((s) => `${to}/${posix.basename(s)}`) : [to] };
}

/** The files `sed` and `perl` work on: edited in place with `-i`, or only printed from with `sed -n`. */
function scriptTargets(command: string, args: string[]): { edited: string[]; printed: string[] } {
  let inPlace = false;
  let quiet = false;
  let script = false;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      if (/^--in-place(?:=|$)/.test(arg)) inPlace = true;
      if (arg === '--quiet' || arg === '--silent') quiet = true;
      if (/^--(?:expression|file)(?:=|$)/.test(arg)) {
        script = true;
        if (!arg.includes('=')) i++;
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j]!;
        if (flag === 'n') quiet = true;
        if (flag === 'i') {
          inPlace = true;
          // macOS sed takes the backup suffix as its own argument: `sed -i '' …`, `sed -i .bak …`.
          const next = args[i + 1];
          if (command === 'sed' && j === arg.length - 1 && next !== undefined && /^(?:\.\w+)?$/.test(next)) i++;
          break;
        }
        if (flag === 'e' || flag === 'E' || (flag === 'f' && command === 'sed')) {
          // For sed, `-E` only picks the regex style.
          if (flag === 'E' && command === 'sed') continue;
          script = true;
          if (j === arg.length - 1) i++;
          break;
        }
      }
    } else rest.push(arg);
  }
  const files = script ? rest : rest.slice(1);
  return { edited: inPlace ? files : [], printed: quiet && !inPlace ? files : [] };
}

function gitTargets(args: string[]): { folder?: string; files: string[] } {
  let folder: string | undefined;
  let i = 0;
  for (; args[i]?.startsWith('-'); i++) {
    if (args[i] === '-C') folder = args[++i];
    else if (args[i] === '-c') i++;
  }
  const command = args[i];
  const after = args.slice(i + 1);
  if (command === 'mv') {
    const { sources, written } = copyTargets(after, '', []);
    return { folder, files: [...sources, ...written] };
  }
  if (command === 'rm') {
    const { options, rest } = parseArgs(after);
    return { folder, files: options.has('cached') ? [] : rest };
  }
  if (command === 'restore') {
    const { options, rest } = parseArgs(after, 's', ['source']);
    const stagedOnly = (options.has('staged') || options.has('S')) && !options.has('worktree') && !options.has('W');
    return { folder, files: stagedOnly ? [] : rest };
  }
  if (command === 'checkout' && after.includes('--')) return { folder, files: after.slice(after.indexOf('--') + 1) };
  return { folder, files: [] };
}

function addFile(ctx: Context, state: State, named: string, to = ctx.files) {
  const path = toPosixPath(named);
  if (!path || path.startsWith('/dev/') || path.length > MAX_PATH || to.size >= MAX_FILES) return;
  const absolute = path.startsWith('/') || path === '~' || path.startsWith('~/');
  if (!absolute && state.cwd === null) return;
  const full = posix.normalize(absolute ? path : posix.join(state.cwd!, path)).replace(/(.)\/$/, '$1');
  if (full !== '.' && full.length <= MAX_PATH) to.add(full);
}

/** Notes a command and the ones inside it. `forms` go from the outermost to the innermost. */
function addCommand(ctx: Context, forms: string[][], typed: string | null) {
  const texts = forms
    .map((form) => form.join(' ').slice(0, MAX_COMMAND_TEXT).trim())
    .filter((text, i, all) => text && text !== all[i - 1]);
  texts.forEach((text, i) => {
    const outer = texts.slice(0, i);
    if (typed && typed !== texts[0]) outer.unshift(typed);
    const key = [...outer, text].join('\0');
    // The command itself has its own room, so what's around commands never crowds one out.
    const room = i === texts.length - 1 ? 'inner' : 'outer';
    if (ctx.commands.has(key) || ctx.room[room] < text.length) return;
    ctx.room[room] -= text.length;
    ctx.commands.set(key, { text, outer });
  });
}

/** `git -C api push` is `git push`: without git's own options. */
function plainGit(args: string[]): string[] {
  let i = 0;
  while (args[i]?.startsWith('-')) i += GIT_VALUED.has(args[i]!) ? 2 : 1;
  return ['git', ...args.slice(i)];
}

function changeFolder(ctx: Context, state: State, folder: string | undefined | null) {
  const to = folder && toPosixPath(folder);
  const from = state.cwd;
  if (to === null) state.cwd = null;
  else if (to === undefined) state.cwd = ctx.home;
  else if (to === '-') state.cwd = state.previous;
  else if (to.startsWith('/') || to.startsWith('~')) state.cwd = posix.normalize(to);
  else state.cwd = from === null ? null : posix.join(from, to);
  state.previous = from;
}

/** What a word expands to. Scripts inside it (`$(…)`) are read for writes along the way. */
function expand(ctx: Context, state: State, word: Word, depth: number): Values {
  let values: Values = [''];
  for (const part of word) {
    let next: Values;
    if (part.kind === 'text') next = [part.text];
    else if (part.kind === 'home') next = [ctx.home];
    else if (part.kind === 'var') {
      if (state.vars.has(part.name)) next = state.vars.get(part.name)!;
      else next = part.name === 'HOME' ? [ctx.home] : part.name === 'PWD' && state.cwd !== null ? [state.cwd] : null;
      // Unquoted, a list in a variable becomes several words.
      if (next && !part.quoted && word.length === 1) next = next.flatMap((v) => v.split(/\s+/).filter(Boolean));
    } else if (part.kind === 'script') {
      const isRoot = ctx.root !== undefined && /^\s*git rev-parse --show-toplevel(?:\s+2>\s*\/dev\/null)?\s*$/.test(part.text);
      next = isRoot ? [ctx.root!] : null;
      runScript(ctx, copyState(ctx, state), part.text, depth + 1);
    } else next = null;

    if (next === null || values === null) {
      // Keep going: a later part may still hold a script.
      values = null;
      continue;
    }
    if (values.length * next.length > MAX_VALUES) values = null;
    else {
      const joined: string[] = [];
      for (const a of values) for (const b of next) joined.push(a + b);
      spend(ctx, joined.reduce((sum, v) => sum + v.length + 1, 0));
      values = joined;
    }
  }
  return values;
}

function copyState(ctx: Context, state: State): State {
  spend(ctx, state.vars.size + 1);
  return { ...state, vars: new Map(state.vars) };
}

/** Sets `name=value` if that's what the word is. */
function assign(ctx: Context, state: State, word: Word, depth: number): boolean {
  const [first, ...others] = word;
  const match = first?.kind === 'text' ? ASSIGNMENT.exec(first.text) : null;
  if (!match || first?.kind !== 'text') return false;
  const value = expand(ctx, state, [{ kind: 'text', text: first.text.slice(match[0].length) }, ...others], depth);
  state.vars.set(match[1]!, match[0].includes('+') || SECRET_NAME.test(match[1]!) ? null : value);
  return true;
}

type Command = {
  words: Word[];
  writes: Array<{ word: Word; toFd: boolean }>;
  heredoc: Heredoc | null;
  /** This command alone, exactly as it was typed. */
  typed: string;
};
type Heredoc = { body: string; quoted: boolean };

function runCommand(ctx: Context, state: State, command: Command, depth: number) {
  const words = [...command.words];
  const plain = (word: Word | undefined) => (word?.length === 1 && word[0]!.kind === 'text' ? word[0]!.text : null);

  let skipped = 0;
  while (skipped < words.length && KEYWORDS.has(plain(words[skipped]) ?? '')) {
    const timed = plain(words[skipped++]) === 'time';
    if (timed && plain(words[skipped]) === '-p') skipped++;
  }
  words.splice(0, skipped);
  const name = plain(words[0]);
  // `[[ a > b ]]` compares.
  if (name === '[[') return;

  if (name === 'for' && plain(words[2]) === 'in') {
    const variable = plain(words[1]);
    const values = words.slice(3).map((word) => expand(ctx, state, word, depth));
    const all = values.some((v) => v === null) ? null : values.flat().map((v) => v!);
    if (variable) state.vars.set(variable, all && all.length <= MAX_VALUES && !SECRET_NAME.test(variable) ? all : null);
    return;
  }

  let assigned = 0;
  while (assigned < words.length && assign(ctx, state, words[assigned]!, depth)) assigned++;

  for (const { word, toFd } of command.writes) {
    for (const path of expand(ctx, state, word, depth) ?? []) {
      // `2>&1` and `>&-` aim at a file descriptor.
      if (!(toFd && /^(?:\d+-?|-)$/.test(path))) addFile(ctx, state, path);
    }
  }

  if (assigned === words.length) return;
  if (DECLARE.has(plain(words[assigned]) ?? '')) {
    for (const word of words.slice(assigned + 1)) assign(ctx, state, word, depth);
    return;
  }

  const expanded = words.slice(assigned).map((word) => expand(ctx, state, word, depth));
  if (!expanded[0]) return;
  // An argument that can't be known still holds its place, as an empty one that names no file.
  const shown = expanded.flatMap((v) => v ?? [UNKNOWN]);
  runArgs(ctx, state, expanded.flatMap((v) => v ?? ['']), { folder: expanded[1] === null, heredoc: command.heredoc, depth, shown, typed: command.typed });
}

/** An inline Python script: `python3 -c '…'`, or `python3 -` with a heredoc. */
function runPython(ctx: Context, state: State, args: string[], heredoc: Heredoc | null) {
  let i = 0;
  // Options before the script. `-W` and `-X` take a value.
  while (/^-[A-Za-z]+$/.test(args[i] ?? '') && !/^-[A-Za-z]*[cm]$/.test(args[i]!)) i += /^-[A-Za-z]*[WX]$/.test(args[i]!) ? 2 : 1;
  const inline = /^-[A-Za-z]*c$/.test(args[i] ?? '');
  // Anything but `-` here is a script file or a module, which can't be read.
  if (!inline && (heredoc === null || (args[i] !== undefined && args[i] !== '-'))) return;
  const source = inline ? (args[i + 1] ?? '') : heredoc!.quoted ? heredoc!.body : fillIn(ctx, state, heredoc!.body);
  const argv = inline ? ['-c', ...args.slice(i + 2)] : ['-', ...args.slice(i + 1)];
  try {
    pythonWrites(source, { argv, spend: (amount) => spend(ctx, amount), add: (path) => addFile(ctx, state, path) });
  } catch (error) {
    // A script this can't follow mustn't hide what the rest of the command writes.
    if (error instanceof TooMuchWork) throw error;
  }
}

const PATCHES = /apply_?patch/;

/** Codex's own edit command, with the patch as a heredoc or as its only argument. */
function runPatch(ctx: Context, state: State, args: string[], heredoc: Heredoc | null) {
  const inHeredoc = args.length === 0 && heredoc !== null;
  const text = inHeredoc ? (heredoc.quoted ? heredoc.body : fillIn(ctx, state, heredoc.body)) : args.length === 1 ? args[0]! : '';
  spend(ctx, text.length);
  const { files, unreadable } = state.cwd === null ? { files: [], unreadable: true } : patchFiles(text, state.cwd);
  for (const path of files) if (ctx.files.size < MAX_FILES) ctx.files.add(path);
  // `\` may separate folders here: whether this is Windows isn't known.
  if (unreadable || files.some((path) => !ctx.files.has(path) || path.includes('\\'))) ctx.unreadable = true;
}

/** The variables in an unquoted heredoc. One that isn't known becomes `\0`, which no path can hold. */
function fillIn(ctx: Context, state: State, body: string): string {
  spend(ctx, body.length);
  return body.replace(/\\([$`\\])|\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})|\$\{|\$\(|`/g, (_, escaped?: string, name?: string, braced?: string) => {
    if (escaped) return escaped;
    const variable = name ?? braced;
    const values = variable ? expand(ctx, state, [{ kind: 'var', name: variable, quoted: true }], 0) : null;
    return values?.length === 1 ? values[0]! : '\0';
  });
}

function runArgs(
  ctx: Context,
  state: State,
  argv: string[],
  /** `shown` is `argv` with unknown arguments marked, for command rules. */
  options: { folder: boolean; heredoc: Heredoc | null; depth: number; shown: string[]; typed: string | null },
): void {
  // Where the command starts, past the wrappers. An index, since copying what's left at each step is slow for long chains.
  let start = 0;
  let name = posix.basename(argv[0] ?? '');
  const form = () => (start < argv.length ? [name, ...options.shown.slice(start + 1)] : []);
  const forms = [form()];
  while (Object.hasOwn(WRAPPERS, name)) {
    let i = start + 1;
    for (; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg.startsWith('-') && arg.length > 1) {
        if ((arg.length === 2 && WRAPPERS[name]!.includes(arg[1]!)) || WRAPPER_LONG.test(arg)) i++;
      } else if (!(name === 'env' && ASSIGNMENT.test(arg)) && !(name === 'timeout' && /^[\d.]+[smhd]?$/.test(arg))) break;
    }
    start = i;
    name = posix.basename(argv[start] ?? '');
    if (forms.length < MAX_FORMS) forms.push(form());
  }
  // The command itself always counts, however much is in front of it.
  forms.push(form());
  const args = argv.slice(start + 1);
  if (name === 'git') forms.push(plainGit(forms.at(-1)!.slice(1)));
  spend(ctx, argv.length);
  addCommand(ctx, forms, options.typed);
  const add = (paths: string[], from = state) => paths.forEach((path) => addFile(ctx, from, path));
  // `-` is what's piped in.
  const addRead = (paths: string[]) => paths.filter((path) => path !== '-').forEach((path) => addFile(ctx, state, path, ctx.reads));

  if (SHELLS.has(name)) {
    const at = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    if (at >= 0) runScript(ctx, copyState(ctx, state), args[at + 1] ?? '', options.depth + 1);
    else if (options.heredoc && args.every((arg) => arg.startsWith('-'))) runScript(ctx, copyState(ctx, state), options.heredoc.body, options.depth + 1);
    return;
  }

  if (/^python[\d.]*$/.test(name)) {
    runPython(ctx, state, args, options.heredoc);
    return;
  }

  switch (name) {
    case 'apply_patch':
    case 'applypatch':
      runPatch(ctx, state, args, options.heredoc);
      return;
    case 'cd':
    case 'pushd':
      changeFolder(ctx, state, options.folder ? null : args.find((arg) => arg === '-' || !arg.startsWith('-')));
      return;
    case 'popd':
      changeFolder(ctx, state, '-');
      return;
    case 'eval':
      runScript(ctx, state, args.join(' '), options.depth + 1);
      return;
    case 'tee':
    case 'rm':
    case 'rmdir':
    case 'unlink':
    case 'shred':
      add(parseArgs(args).rest);
      return;
    case 'touch':
      add(parseArgs(args, 'dtr', ['date', 'reference']).rest);
      return;
    case 'truncate':
      add(parseArgs(args, 'sr', ['size', 'reference']).rest);
      return;
    case 'dd':
      add(args.filter((arg) => arg.startsWith('of=')).map((arg) => arg.slice(3)));
      return;
    case 'sed':
    case 'gsed': {
      const { edited, printed } = scriptTargets('sed', args);
      add(edited);
      addRead(printed);
      return;
    }
    case 'cat':
      addRead(parseArgs(args).rest);
      return;
    case 'nl':
      addRead(parseArgs(args, 'bdfhilnsvw').rest);
      return;
    case 'head':
    case 'tail':
      addRead(parseArgs(args, 'nc', ['lines', 'bytes']).rest);
      return;
    case 'perl':
    case 'ruby':
      add(scriptTargets(name, args).edited);
      return;
    case 'cp':
    case 'gcp':
    case 'ln':
      add(copyTargets(args, 'S', ['suffix']).written);
      return;
    case 'install':
      add(copyTargets(args, 'mogS', ['mode', 'owner', 'group', 'suffix']).written);
      return;
    case 'mv': {
      const { sources, written } = copyTargets(args, 'S', ['suffix']);
      add([...sources, ...written]);
      return;
    }
    case 'rsync':
    case 'scp':
      // `host:path` is on another machine.
      add(copyTargets(args, 'eFiloPcS', ['exclude', 'include', 'rsh']).written.filter((path) => !/^[^/]*:/.test(path)));
      return;
    case 'curl': {
      const at = args.findIndex((arg) => /^(?:-[a-zA-Z]*o|--output)$/.test(arg));
      add([...(at >= 0 ? [args[at + 1] ?? ''] : []), ...args.filter((arg) => arg.startsWith('--output=')).map((arg) => arg.slice(9))]);
      return;
    }
    case 'wget': {
      const at = args.findIndex((arg) => /^(?:-[a-zA-Z]*O|--output-document)$/.test(arg));
      if (at >= 0 && args[at + 1] !== '-') add([args[at + 1] ?? '']);
      return;
    }
    case 'git': {
      const { folder, files } = gitTargets(args);
      const from = { ...state };
      if (folder !== undefined) changeFolder(ctx, from, folder || null);
      add(files, from);
      return;
    }
    case 'find': {
      const first = args.findIndex((arg) => arg.startsWith('-') || arg === '!' || arg === '(');
      const folders = first < 0 ? args : args.slice(0, first);
      if (args.includes('-delete')) add(folders);
      const exec = args.findIndex((arg) => arg === '-exec' || arg === '-execdir');
      if (exec < 0) return;
      const inner = args.slice(exec + 1).filter((arg) => arg !== ';' && arg !== '+');
      spend(ctx, folders.length * inner.length);
      for (const folder of folders) {
        const command = inner.map((arg) => arg.replaceAll('{}', () => folder));
        runArgs(ctx, state, command, { ...options, folder: false, heredoc: null, shown: command, typed: null });
      }
      return;
    }
  }
}

function runScript(ctx: Context, state: State, script: string, depth: number) {
  if (depth > MAX_DEPTH) return;
  spend(ctx, script.length);
  const saved: State[] = [];
  const empty = (): Command => ({ words: [], writes: [], heredoc: null, typed: '' });
  let command = empty();
  let from: number | null = null;
  let redirect: 'read' | { toFd: boolean } | null = null;
  const finish = (to: number) => {
    command.typed = script.slice(from ?? to, to).trim();
    if (command.words.length > 0 || command.writes.length > 0) runCommand(ctx, state, command, depth);
    command = empty();
    from = null;
    redirect = null;
  };

  for (const token of tokenize(script)) {
    if (token.kind !== 'end' && token.kind !== 'open' && token.kind !== 'close') from ??= token.at;
    if (token.kind === 'word') {
      if (redirect === null) command.words.push(token.word);
      else if (redirect !== 'read') command.writes.push({ word: token.word, toFd: redirect.toFd });
      redirect = null;
    } else if (token.kind === 'write') redirect = { toFd: token.toFd };
    else if (token.kind === 'read') redirect = 'read';
    else if (token.kind === 'heredoc') command.heredoc = token;
    else {
      finish(token.at);
      // A subshell's `cd` and variables end with it.
      if (token.kind === 'open') saved.push(copyState(ctx, state));
      else if (token.kind === 'close') state = saved.pop() ?? state;
    }
  }
  finish(script.length);
}

type ReadOptions = { cwd?: string; root?: string | null };

/**
 * What a shell command would do. `writes`: the files it would write, change or delete, as full paths when
 * `cwd` is known and relative ones otherwise. `reads`: the files it would print with `cat`, `head`, `tail`,
 * `nl` or `sed -n`, the same way. `commands`: every command it would run. `root` is the repo's
 * top folder. `unreadable`: it applies a patch that may change more files than `writes` has. Never throws:
 * on anything unexpected it returns what it has found so far.
 */
export function readShell(command: string, options: ReadOptions = {}): { writes: string[]; reads: string[]; commands: ShellCommand[]; unreadable: boolean } {
  const { cwd } = options;
  const home = /^(?:(?:\/[a-z])?\/Users|\/home)\/[^/]+/i.exec(cwd ?? '')?.[0] ?? '~';
  const root = options.root?.replace(/^~(?=\/|$)/, () => home) ?? cwd;
  const ctx: Context = { files: new Set(), reads: new Set(), commands: new Map(), room: { inner: MAX_COMMANDS_TEXT, outer: MAX_COMMANDS_TEXT }, home, root, work: 0, unreadable: false };
  try {
    runScript(ctx, { cwd: cwd ?? '.', previous: null, vars: new Map() }, command.slice(0, MAX_LENGTH), 0);
  } catch {
    // Too much to read, or a command this can't follow. Rules on the command itself still apply.
    ctx.unreadable ||= PATCHES.test(command);
  }
  const cut = command.length > MAX_LENGTH && PATCHES.test(command);
  return { writes: [...ctx.files], reads: [...ctx.reads], commands: [...ctx.commands.values()], unreadable: ctx.unreadable || cut };
}

/** Just the files: see `readShell`. */
export const shellWrites = (command: string, options?: ReadOptions): string[] => readShell(command, options).writes;
