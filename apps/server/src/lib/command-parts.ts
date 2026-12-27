import { commandParts } from '@race-control/shared';
import { posix } from 'node:path';
import { tokenize, type ShellNotes, type Span } from './shell-writes.ts';
import { ESCAPED_QUOTE, HEREDOC } from './shorten-command.ts';

// Splits a command as typed into the parts command rules are checked against (SPEC section 5).
//
// `commandParts` cuts at every `;` and new line, also inside quotes and heredocs. That catches commands the
// shell reader can't see (`ssh host "cd app && npm publish"`), but a note that mentions `npm publish` looks
// like one too. Here, text stays out only when it's certain that nothing in the command runs it: it goes to
// a program that only reads or prints it, and nothing else could pick it up. In any doubt, it's cut as before.

const MAX_LENGTH = 100_000;
/** Text checked against the rules, like `commandParts`. */
const MAX_TEXT = 10_000;
/** `$(…)` inside each other. */
const MAX_DEPTH = 6;

/** Programs that read, print or save text, or run it as something other than a shell command. */
const READS_TEXT = /^(?:cd|ls|pwd|date|test|\[|basename|dirname|cut|tr|cat|tee|echo|printf|e?grep|fgrep|rg|head|tail|wc|sort|uniq|jq|true|:|python[\d.]*|node)$/;
/** `git` and `gh` can run commands too (`git rebase --exec`, `gh alias set`), so only these. */
const GIT_READS_TEXT = /^(?:commit|tag|log|show|diff|grep|notes|merge|add|status|push|fetch|pull|switch|checkout|branch|stash|rev-parse)$/;
const GH_READS_TEXT = /^(?:pr|issue|release|api|run|repo|search)$/;
/** What can come before a command. */
const BEFORE = /^(?:[A-Za-z_]\w*=.*|sudo|command|builtin|time|then|else|elif|do|if|while|until|!|\{)$/s;
/** Programs that could run text saved, piped or passed earlier in the same command. */
const RUNS_TEXT = /^(?:(?:ba|z|da|k|c|tc|fi)?sh|pwsh|powershell|cmd|eval|exec|ssh|su|doas|xargs|parallel|docker|podman|kubectl|crontab|chmod|make|just|expect|osascript)$/;
const RUNS_TEXT_FIRST = /^(?:\.|source|at|batch|trap|alias)$/;
/** `$cmd`, or a program outside the usual folders, which may have been written a moment ago. */
const UNKNOWN_PROGRAM = /^(?:\$|`|~|\/(?!(?:usr\/|opt\/homebrew\/)?(?:local\/)?s?bin\/))/;
const WRAPPER = /^(?:env|nohup|timeout|nice|setsid|stdbuf|caffeinate)$/;

/** Files that get run later, maybe by the next command: scripts, makefiles, git hooks and shell settings. */
export const SCRIPT_FILE = /\.(?:(?:ba|z|k|fi)?sh|command|ps1|bat|cmd|mk)$|(?:^|\/)(?:GNU)?[Mm]akefile$|(?:^|\/)[Jj]ustfile$|(?:^|\/)(?:hooks|\.husky|bin)\/|(?:^|\/)\.(?:\w*rc|\w*profile|zshenv|envrc|bash_\w+)$/;
/** Options and settings that make a program that reads text run some. */
const RUN_OPTION = /^(?:--(?:pre|exec|upload-pack|receive-pack|open-files-in-pager|ext-diff|compress-program)(?:=|$)|-O)/;
const RUN_SETTING = /^(?:GIT_\w+|\w*EDITOR|\w*PAGER)=/;

class NotSure extends Error {}

type Body = {
  text: string;
  /** Where it goes in the text without bodies. */
  at: number;
  /** Whether `$(…)` in it runs, or it's a script that says what runs it. */
  runs: boolean;
};

/** Takes heredoc bodies out, line by line: a body can hold any quote, and would throw off what's read after it. */
function takeBodies(src: string): { rest: string; bodies: Body[] } {
  const lines = src.split('\n');
  const bodies: Body[] = [];
  const out: string[] = [];
  let length = 0;
  const keep = (line: string) => {
    out.push(line);
    length += line.length + 1;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    keep(line);
    // `cat <<E \` goes on after the line, so the body starts later.
    if (/(?:^|[^\\])(?:\\\\)*\\$/.test(line) && line.search(HEREDOC) >= 0) throw new NotSure();
    for (const [start, dash, single, double, bare] of line.matchAll(HEREDOC)) {
      const tag = single ?? double ?? bare ?? '';
      const from = i + 1;
      let to = from;
      while (to < lines.length && (dash ? lines[to]!.replace(/^\t+/, '') : lines[to]) !== tag) to++;
      if (to === lines.length) throw new NotSure();
      const text = lines.slice(from, to).join('\n');
      bodies.push({ text, at: length, runs: text.startsWith('#!') || (!/['"\\]/.test(start) && /\$\(|`/.test(text)) });
      keep(lines[to]!);
      i = to;
    }
  }
  return { rest: out.join('\n'), bodies };
}

type Read = {
  /** Commands joined by `|`, whether every one of them only reads text, and how many heredocs they have. */
  pipelines: Array<Span & { readsText: boolean; heredocs: number }>;
  quotes: Span[];
  /** Whether anything here could run text. */
  runs: boolean;
};

/** The words of one command, without quotes and what comes before it. */
function commandWords(words: string[]): string[] {
  const start = words.findIndex((word) => !BEFORE.test(word));
  return start < 0 ? [] : words.slice(start).map((word) => word.replace(/["'\\]/g, ''));
}

function readsText([program = ':', ...args]: string[]): boolean {
  const name = posix.basename(program);
  if (name !== 'git' && name !== 'gh') return READS_TEXT.test(name);
  while (args[0]?.startsWith('-')) {
    // `git -c alias.x='!npm publish' x` runs a command.
    if (args[0] !== '-C') return false;
    args.splice(0, 2);
  }
  return (name === 'git' ? GIT_READS_TEXT : GH_READS_TEXT).test(args[0] ?? '');
}

/** Whether a command that does more than read text could run some: a shell, a script file, `$cmd`. */
function runsText(words: string[]): boolean {
  const program = words[0]!;
  if (RUNS_TEXT_FIRST.test(program) || UNKNOWN_PROGRAM.test(program)) return true;
  if (WRAPPER.test(posix.basename(program)) && words.slice(1).some((word) => UNKNOWN_PROGRAM.test(word))) return true;
  return words.some((word) => /^\.{1,2}\/|\.(?:ba|z)?sh$/.test(word) || RUNS_TEXT.test(posix.basename(word)));
}

function read(src: string, depth: number): Read {
  if (depth > MAX_DEPTH) throw new NotSure();
  const notes: ShellNotes = { quotes: [], scripts: [], skipped: [] };
  const tokens = tokenize(src, notes);
  // An open quote or bracket, or one the reader may have closed too late, could swallow a real command.
  if ([...notes.quotes, ...notes.scripts].some(({ to }) => to >= src.length)) throw new NotSure();

  // `${X:-$(…)}`: not read, but it runs.
  if (notes.skipped.some(({ from, to }) => /\$\(|`|[<>]\(/.test(src.slice(from, to).replace(/^\$\(\(/, '')))) throw new NotSure();

  const result: Read = { pipelines: [], quotes: notes.quotes, runs: false };
  let from = 0;
  let words: string[] = [];
  let safe = true;
  let heredocs = 0;
  const endCommand = () => {
    const command = commandWords(words);
    // `GIT_EDITOR="sh notes" git commit` can run a file saved earlier in the command.
    if (words.some((word) => RUN_SETTING.test(word) || RUN_OPTION.test(word))) result.runs = true;
    if (words.some((word) => SCRIPT_FILE.test(word.replace(/["'\\]/g, '')))) safe = false;
    if (command.length > 0 && !readsText(command)) {
      safe = false;
      result.runs ||= runsText(command);
    }
    words = [];
  };
  const endPipeline = (to: number) => {
    endCommand();
    result.pipelines.push({ from, to, readsText: safe, heredocs });
    from = to;
    safe = true;
    heredocs = 0;
  };
  for (const token of tokens) {
    if (token.kind === 'word') words.push(src.slice(token.at, token.end));
    else if (token.kind === 'heredoc') heredocs++;
    else if (token.kind === 'open' || token.kind === 'close') {
      endCommand();
      // What a group prints can go anywhere.
      safe = false;
    } else if (token.kind === 'end') {
      if (src[token.at] === '|' && src[token.at + 1] !== '|' && src[token.at - 1] !== '|') endCommand();
      else endPipeline(token.at);
    }
  }
  endPipeline(src.length);

  let i = 0;
  for (const span of notes.scripts.sort((a, b) => a.from - b.from)) {
    const script = src.slice(span.from, span.to);
    // `#` and `case x)` in brackets: the reader can take the wrong bracket as the last.
    if (/(?:^|\s)#|\bcase\b/.test(script)) throw new NotSure();
    const inner = read(script, depth + 1);
    result.runs ||= inner.runs;
    while (result.pipelines[i]!.to < span.from) i++;
    const pipeline = result.pipelines[i]!;
    for (const { readsText, heredocs } of inner.pipelines) {
      pipeline.readsText &&= readsText;
      pipeline.heredocs += heredocs;
    }
  }
  return result;
}

function split(src: string): string[] {
  const { rest, bodies } = takeBodies(src);
  const { pipelines, quotes, runs } = read(rest, 0);
  if (runs) throw new NotSure();

  // Bodies come in the order they were announced, so each pipeline has the next few.
  const checked: Body[] = [];
  let next = 0;
  for (const pipeline of pipelines) {
    const own = bodies.slice(next, (next += pipeline.heredocs));
    if (own.some((body) => body.runs)) pipeline.readsText = false;
    if (!pipeline.readsText) checked.push(...own);
  }
  // A `<<` that isn't a heredoc, like one in quotes: what was taken out may be commands.
  if (next !== bodies.length) throw new NotSure();

  const parts: string[] = [];
  let part = '';
  let room = MAX_TEXT;
  const finish = () => {
    const text = part.trim().slice(0, Math.max(0, room));
    if (text) {
      parts.push(text);
      room -= text.length + 1;
    }
    part = '';
  };
  const cut = (text: string) => {
    text.split(/&&|\|\||[;|\n]/).forEach((piece, i) => {
      if (i > 0) finish();
      part += piece;
    });
  };

  let p = 0;
  const whole = quotes
    .sort((a, b) => a.from - b.from)
    .filter(({ from }) => {
      while (pipelines[p]!.to < from) p++;
      return pipelines[p]!.readsText;
    })
    .map((span) => ({ ...span, body: null }));
  const extra = checked.map((body) => ({ from: body.at, to: body.at, body }));
  let done = 0;
  for (const { from, to, body } of [...whole, ...extra].sort((a, b) => a.from - b.from)) {
    cut(rest.slice(done, from));
    if (body) cut(`${body.text}\n`);
    else part += rest.slice(from, to);
    done = to;
    if (room <= 0) return parts;
  }
  cut(rest.slice(done));
  finish();
  return parts;
}

/** The parts of a command that rules are checked against, without text that nothing runs. Never throws. */
export function ruleParts(command: string): string[] {
  if (command.length <= MAX_LENGTH && !ESCAPED_QUOTE.test(command)) {
    try {
      return split(command);
    } catch {
      // Not certain, or nested too deeply to read.
    }
  }
  return commandParts(command);
}
