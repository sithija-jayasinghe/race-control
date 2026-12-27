import { tokenize, type ShellNotes, type Span } from './shell-writes.ts';

// Shortens a shell command to what the team needs to see, before it's stored (SPEC section 6). Text written
// inside a command (a script, a note, a file's contents) is content, not metadata, so it's replaced with
// `[6 lines hidden]`. Rules never use this: they match the command as it was sent.
//
// When in doubt it hides more. The result still reads as a shell command, so rule previews can use it.

const MAX_LENGTH = 100_000;
/** Quoted text up to this long stays, so short commit messages and search patterns are still readable. */
const MAX_QUOTE = 120;
/** `$(…)` inside each other. */
const MAX_DEPTH = 6;
const TEXT_HIDDEN = '[text hidden]';

type Edit = Span & { text: string };

const hidden = (text: string) => {
  const lines = text.replace(/\n$/, '').split('\n').length;
  return lines > 1 ? `[${lines} lines hidden]` : TEXT_HIDDEN;
};
const isLong = (text: string) => text.length > MAX_QUOTE || text.includes('\n');

/** Where a heredoc starts, with its tag. */
export const HEREDOC = /(?<!<)<<(-?)(?!<)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"\\`]+))/g;

/**
 * Hides heredoc bodies. Works on lines rather than tokens, because a body can hold any quote or bracket and
 * would throw off everything read after it. A body whose end can't be found is hidden to the end.
 */
function hideHeredocs(src: string): string {
  const lines = src.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    out.push(line);
    for (const [, dash, single, double, bare] of line.matchAll(HEREDOC)) {
      const tag = single ?? double ?? bare ?? '';
      const start = i + 1;
      let end = start;
      while (end < lines.length && (dash ? lines[end]!.replace(/^\t+/, '') : lines[end]) !== tag) end++;
      const count = end - start;
      if (count > 0) out.push(`[${count} ${count === 1 ? 'line' : 'lines'} hidden]`);
      if (end < lines.length) out.push(lines[end]!);
      i = end;
    }
  }
  return out.join('\n');
}

/** Words that can come before a command on the same line. */
const BEFORE = /^(?:[A-Za-z_]\w*=.*|sudo|command|builtin|time|then|else|do|!|\{)$/s;
const PRINTS = /^(?:\/(?:usr\/)?bin\/)?(?:echo|printf)$/;
/** Ends a group, whose output can go to a file or another command. */
const GROUP_END = /^(?:\}|done|fi|esac)$/;
/** `2>&1`, `>&-` and `>/dev/null` don't write text anywhere. */
const NOT_A_FILE = /^(?:\d+|-|\/dev\/(?:null|stderr|stdout|tty))$/;

/** The text `echo` and `printf` put in a file or hand to another command, and here-strings (`<<< text`). */
function writtenText(src: string, tokens: ReturnType<typeof tokenize>): Edit[] {
  const edits: Edit[] = [];
  /** What each `echo` prints, and whether it goes anywhere. */
  const prints: Array<{ args: Span[]; sent: boolean }> = [];
  let words: Span[] = [];
  let sent = false;
  let afterGroup = false;
  let groupSent = false;
  let redirect: 'write' | 'read' | 'text' | null = null;
  const raw = ({ from, to }: Span) => src.slice(from, to);

  const finish = (piped: boolean) => {
    if (afterGroup || words.some((word) => GROUP_END.test(raw(word)))) groupSent ||= sent || piped;
    const command = words.findIndex((word) => !BEFORE.test(raw(word)));
    if (command >= 0 && PRINTS.test(raw(words[command]!))) {
      const args = words.slice(command + 1);
      while (args[0] && /^-[neE]+$/.test(raw(args[0]))) args.shift();
      prints.push({ args, sent: sent || piped });
    }
    words = [];
    sent = false;
    redirect = null;
  };

  for (const token of tokens) {
    const span = { from: token.at, to: token.end };
    if (token.kind === 'word') {
      if (redirect === 'write') sent ||= !NOT_A_FILE.test(raw(span));
      else if (redirect === 'text') edits.push({ ...span, text: `"${hidden(raw(span))}"` });
      else if (redirect === null) words.push(span);
      redirect = null;
    } else if (token.kind === 'write') redirect = 'write';
    else if (token.kind === 'read') redirect = src.startsWith('<<<', token.at) ? 'text' : 'read';
    else if (token.kind !== 'heredoc') {
      finish(src[token.at] === '|' && src[token.at + 1] !== '|' && src[token.at - 1] !== '|');
      afterGroup = token.kind === 'close';
    }
  }
  finish(false);

  for (const { args, sent } of prints) {
    if (!sent && !groupSent) continue;
    args.forEach((arg, i) => edits.push({ ...arg, text: i === 0 ? hidden(src.slice(arg.from, args.at(-1)!.to)) : '' }));
  }
  return edits;
}

function hideText(src: string, depth: number): string {
  if (depth > MAX_DEPTH) return hidden(src);
  const notes: ShellNotes = { quotes: [], scripts: [], skipped: [] };
  const tokens = tokenize(src, notes);
  const text = ({ from, to }: Span) => src.slice(from, to);

  const edits = writtenText(src, tokens);
  const long = [...notes.quotes, ...notes.skipped].filter((span) => isLong(text(span)));
  for (const span of long) edits.push({ ...span, text: hidden(text(span)) });
  for (const span of notes.scripts) edits.push({ ...span, text: hideText(text(span), depth + 1) });
  // Long text put together from short pieces: `'one '"two "three\ four`.
  const others = [...long, ...notes.scripts];
  for (const { kind, at, end } of tokens) {
    if (kind !== 'word' || end - at <= MAX_QUOTE || !/\s/.test(src.slice(at, end))) continue;
    if (!others.some(({ from, to }) => from >= at && to <= end)) edits.push({ from: at, to: end, text: hidden(src.slice(at, end)) });
  }

  let out = '';
  let done = 0;
  // Of edits inside each other, the outer one counts.
  for (const edit of edits.sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (edit.from < done) continue;
    out += src.slice(done, edit.from) + edit.text;
    done = edit.to;
  }
  return (out + src.slice(done)).replace(/(\[(?:text|\d+ lines?) hidden\]) {2,}/g, '$1 ');
}

/** `$'it\'s'`: the shell reader doesn't follow the escaped quote, so what comes after can't be trusted. */
export const ESCAPED_QUOTE = /\$'(?:[^'\\]|\\[^'])*\\'/;

/** A command without the text written inside it. Never throws, and never falls back to the full command. */
export function shortenCommand(command: string): string {
  const src = command.slice(0, MAX_LENGTH);
  try {
    if (!ESCAPED_QUOTE.test(src)) return hideText(hideHeredocs(src), 0);
  } catch {
    // Nested too deeply to read.
  }
  const program = /^\s*([\w./-]{1,100})(?=\s)/.exec(src)?.[1];
  return program ? `${program} ${TEXT_HIDDEN}` : TEXT_HIDDEN;
}

/** A shortened command without the `cd` it starts with, which says little and takes up the whole line. */
export function withoutCd(command: string): string {
  return command.replace(/^\s*cd\s+(?:"[^"\n]*"|'[^'\n]*'|(?:\\.|[^\s;&|"'\\])+)\s*(?:&&|;|\n)\s*(?=\S)/, '');
}
