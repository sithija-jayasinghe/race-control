import { posix } from 'node:path';
import { commandParts, EDIT_TOOLS, PATCH_TOOL, type RuleAction, type RuleMode } from '@race-control/shared';
import { ruleParts, SCRIPT_FILE } from '../../lib/command-parts.ts';
import type { ShellCommand } from '../../lib/shell-writes.ts';

// Rule matching (SPEC section 5). Patterns are wildcards, never user-written regular expressions, and
// are matched by a small dynamic-programming loop that takes time proportional to pattern × text, so
// no pattern a lead writes can make the hook endpoint hang.

export type MatchableRule = {
  id: string;
  name: string;
  tool: string;
  pattern: string;
  action: RuleAction;
  mode: RuleMode;
  enabled: boolean;
  createdAt: Date;
};

/**
 * What a tool call is matched on: the repo-relative path for file tools; for a patch, all of its files; for
 * Bash, the raw command, the commands the shell reader found in it and the files it writes to.
 */
export type ToolCall = {
  toolName: string;
  target: string | null;
  command: string | null;
  commands?: ShellCommand[];
  writes?: string[];
  /** It edits files that couldn't all be read, so `writes` may miss some. */
  unreadable?: boolean;
};

/** A patch edits, creates, deletes and moves files, so rules on any of the edit tools cover it. */
const PATCH_TOOLS = [...EDIT_TOOLS, PATCH_TOOL];

type Token =
  | { kind: 'char'; char: string }
  /** `?`: one character (not `/` in a path). */
  | { kind: 'one' }
  /** `*` in a path: any run of characters within one folder. */
  | { kind: 'segment' }
  /** `**`, or `*` in a command: any run of characters. */
  | { kind: 'any' }
  /** `**` then `/` in a path: nothing, or any folders. */
  | { kind: 'dirs' };

function tokenize(pattern: string, path: boolean): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '?') tokens.push({ kind: 'one' });
    else if (char !== '*') tokens.push({ kind: 'char', char });
    else if (!path) {
      // Runs of `*` in a command mean the same as one.
      while (pattern[i + 1] === '*') i++;
      tokens.push({ kind: 'any' });
    } else if (pattern[i + 1] !== '*') tokens.push({ kind: 'segment' });
    else {
      while (pattern[i + 1] === '*') i++;
      if (pattern[i + 1] === '/') {
        i++;
        tokens.push({ kind: 'dirs' });
      } else tokens.push({ kind: 'any' });
    }
  }
  return tokens;
}

/** True if `pattern` matches all of `text`. `path` decides whether `*` and `?` stop at `/`. */
export function wildcardMatch(pattern: string, text: string, path: boolean): boolean {
  // Most commands don't start like the pattern does.
  if (!text.startsWith(/^[^*?]*/.exec(pattern)![0])) return false;
  const n = text.length;
  // reach[j]: the tokens so far can match exactly the first j characters.
  let reach = new Uint8Array(n + 1);
  reach[0] = 1;
  for (const token of tokenize(pattern, path)) {
    const next = new Uint8Array(n + 1);
    let seen = 0;
    for (let j = 0; j <= n; j++) {
      const prev = j > 0 ? text[j - 1]! : '';
      switch (token.kind) {
        case 'char':
          if (j > 0 && reach[j - 1] && prev === token.char) next[j] = 1;
          break;
        case 'one':
          if (j > 0 && reach[j - 1] && (!path || prev !== '/')) next[j] = 1;
          break;
        case 'any':
          seen |= reach[j]!;
          next[j] = seen;
          break;
        case 'segment':
          next[j] = reach[j] || (j > 0 && next[j - 1] && prev !== '/') ? 1 : 0;
          break;
        case 'dirs':
          // Nothing, or anything that ends in `/` after a point the pattern had reached.
          next[j] = reach[j] || (prev === '/' && seen) ? 1 : 0;
          seen |= reach[j]!;
          break;
      }
    }
    reach = next;
  }
  return reach[n] === 1;
}

function toolMatches(ruleTool: string, toolName: string): boolean {
  return ruleTool.split('|').some((tool) => {
    const name = tool.trim();
    return name === '*' || name === toolName;
  });
}

/** One thing a call does: runs a command in a Bash chain, or touches a file. */
type Subject = {
  text: string;
  path: boolean;
  tools: readonly string[];
  /** One of the files a call writes, listed when it needs a lead. The path of a file tool is the call itself. */
  written?: boolean;
  /** May be a whole folder (`rm -rf db/migrations`), so rules on what's inside cover it too. */
  folder?: boolean;
  /** For a command inside another (`sudo npm publish`): the outer forms. Allowing one allows this too. */
  outer?: string[];
};

function subjects(call: ToolCall): Subject[] {
  if (call.toolName === PATCH_TOOL) {
    // With one file, the call is that file, as for the other edit tools.
    const written = call.target === null;
    return (call.writes ?? []).map((text) => ({ text: posix.normalize(text), path: true, tools: PATCH_TOOLS, written }));
  }
  if (call.toolName !== 'Bash') {
    // `src/../.env` is still `.env`.
    return call.target === null ? [] : [{ text: posix.normalize(call.target), path: true, tools: [call.toolName] }];
  }
  // As typed, without text that nothing runs, and as the reader understood it.
  // A script it writes can be run later (`cd .git/hooks && cat > pre-push`), so then all text counts.
  const split = call.writes?.some((path) => SCRIPT_FILE.test(path)) ? commandParts : ruleParts;
  const typed = call.command === null ? [] : split(call.command);
  const read = (call.commands ?? []).filter(({ text, outer }) => outer.length > 0 || !typed.includes(text));
  return [
    ...typed.map((text) => ({ text, path: false, tools: ['Bash'] })),
    ...read.map(({ text, outer }) => ({ text, outer, path: false, tools: ['Bash'] })),
    // Writing a file from the shell is an edit, so rules on any of the edit tools cover it.
    ...(call.writes ?? []).map((text) => ({ text: posix.normalize(text), path: true, tools: EDIT_TOOLS, written: true, folder: true })),
  ];
}

function covers(rule: MatchableRule, subject: Subject): boolean {
  if (!subject.tools.some((tool) => toolMatches(rule.tool, tool))) return false;
  if (wildcardMatch(rule.pattern, subject.text, subject.path)) return true;
  // `rm -rf db/migrations` touches everything `db/migrations/**` covers. Only a shell command acts on a folder.
  return subject.folder === true && wildcardMatch(rule.pattern, `${subject.text}/`, true);
}

/** Whether an allow rule lets this through: it covers it, or the whole command it's part of (`sudo npm publish`). */
function allowed(rule: MatchableRule, subject: Subject): boolean {
  return covers(rule, subject) || (subject.outer ?? []).some((text) => covers(rule, { ...subject, text }));
}

const matches = (rule: MatchableRule, touched: Subject[]) => rule.enabled && touched.some((subject) => covers(rule, subject));

export function ruleMatches(rule: MatchableRule, call: ToolCall): boolean {
  return matches(rule, subjects(call));
}

export type Evaluation<R extends MatchableRule = MatchableRule> = {
  /** Shadow rules that matched: recorded, never acted on. */
  shadow: R[];
  /** The enforced rule that decides, if any. */
  enforced?: R;
  /** When a call needs a lead only because of files it writes: those files. */
  files?: string[];
  /** `enforced` is a rule on files, and the call may edit files nobody can see. It must be stopped, whatever the rule's action. */
  unreadable?: boolean;
};

const oldestFirst = (a: MatchableRule, b: MatchableRule) => a.createdAt.getTime() - b.createdAt.getTime();

/**
 * Checks a tool call against a team's rules. Of the enforced rules that match, a block always wins. Then
 * an approval is needed for any command in a chain, or any file, that an approve rule matches and no allow
 * rule does, so allowing `npm test` never lets `npm test && npm publish` through. Otherwise an allow rule
 * decides. Within each action the oldest rule wins.
 *
 * Allowing a command by wildcard doesn't allow the files it writes (`npm test*` and `npm test > .env`), but
 * a rule for exactly this command does: that's what a lead's "Always allow this" adds.
 *
 * An edit that can't be read is stopped as soon as the team has a live rule on files it might be breaking.
 *
 * A call held for files lists every file that needs a lead, the deciding rule's first: approving lets them all through.
 */
export function evaluateRules<R extends MatchableRule>(rules: R[], call: ToolCall): Evaluation<R> {
  // Read once: a team can have 100 rules.
  const touched = subjects(call);
  const matched = rules.filter((rule) => matches(rule, touched)).sort(oldestFirst);
  const shadow = matched.filter((rule) => rule.mode === 'shadow');
  const enforced = matched.filter((rule) => rule.mode === 'enforce');

  const block = enforced.find((rule) => rule.action === 'block');
  if (block) return { shadow, enforced: block };

  const allows = enforced.filter((rule) => rule.action === 'allow');
  const command = call.command?.trim();
  const wholeCallAllowed =
    call.toolName === 'Bash' && allows.some((rule) => toolMatches(rule.tool, 'Bash') && !/[*?]/.test(rule.pattern) && rule.pattern === command);
  if (call.unreadable) {
    const onFiles = (rule: R) => rule.enabled && rule.mode === 'enforce' && PATCH_TOOLS.some((tool) => toolMatches(rule.tool, tool));
    const guard = [...rules].sort(oldestFirst).find((rule) => onFiles(rule) && (rule.action === 'block' || (rule.action === 'approve' && !wholeCallAllowed)));
    if (guard) return { shadow, enforced: guard, unreadable: true };
  }
  const uncovered = wholeCallAllowed ? [] : touched.filter((subject) => !allows.some((rule) => allowed(rule, subject)));
  const approves = enforced.filter((rule) => rule.action === 'approve' && uncovered.some((subject) => covers(rule, subject)));
  const approve = approves[0];
  if (!approve) return { shadow, enforced: allows[0] };

  const written = uncovered.filter((subject) => subject.written);
  // A command in the chain needs a lead too, whichever rule is older: the files alone would hide it.
  const needsCommand = uncovered.some((subject) => !written.includes(subject) && approves.some((rule) => covers(rule, subject)));
  if (written.length === 0 || needsCommand) return { shadow, enforced: approve };
  const files = approves.flatMap((rule) => written.filter((subject) => covers(rule, subject)).map((subject) => subject.text));
  return { shadow, enforced: approve, files: [...new Set(files)] };
}

/**
 * The block and approve rules on files a finished shell command changed, with the first file each covers.
 * `expected` are the files the rules were already checked on before it ran.
 */
export function rulesOnChanges<R extends MatchableRule>(rules: R[], changed: string[], expected: string[]): Array<{ rule: R; file: string }> {
  const known = expected.map((path) => posix.normalize(path));
  const files = changed
    .map((path) => posix.normalize(path))
    .filter((path) => !known.some((k) => k === path || path.startsWith(`${k}/`) || wildcardMatch(k, path, true)))
    .map((text) => ({ text, path: true, tools: EDIT_TOOLS, folder: true }));
  const live = rules.filter((rule) => rule.enabled);
  const allows = live.filter((rule) => rule.action === 'allow' && rule.mode === 'enforce');
  return live
    .filter((rule) => rule.action !== 'allow')
    .sort(oldestFirst)
    .flatMap((rule) => {
      const file = files.find((f) => covers(rule, f) && !(rule.action === 'approve' && allows.some((allow) => covers(allow, f))));
      return file ? [{ rule, file: file.text }] : [];
    });
}
