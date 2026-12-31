import { posix } from 'node:path';
import { agentPath, isWindowsPath } from './windows-paths.ts';

// Codex edits files with one `apply_patch` call that may add, change, delete and move several at once. Only
// the names are read here; the text of the patch is never kept.
//
// This follows Codex's own parser line by line, because a file missed here is a file no rule is checked for.
// Whatever Codex might read differently makes the whole patch unreadable instead of being guessed at or cut.

/** `unreadable`: some files may be missing from the list, so it must not be trusted. */
export type PatchFiles = { files: string[]; unreadable: boolean };

const UNREADABLE: PatchFiles = { files: [], unreadable: true };

const MAX_FILES = 200;
const MAX_PATH = 1000;

const BEGIN = '*** Begin Patch';
const END = '*** End Patch';
const ENVIRONMENT = '*** Environment ID: ';
const MOVE = '*** Move to: ';
const HEADERS = [
  ['add', '*** Add File: '],
  ['delete', '*** Delete File: '],
  ['update', '*** Update File: '],
] as const;

/** What Codex (Rust) counts as a space. JavaScript leaves out U+0085 and adds U+FEFF. */
const SPACE = /[\t-\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;

// Loops, because `/\s+$/` takes quadratic time on a line with many spaces in the middle.
function trimEnd(text: string): string {
  let end = text.length;
  while (end > 0 && SPACE.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}
function trim(text: string): string {
  let start = 0;
  while (start < text.length && SPACE.test(text[start]!)) start++;
  return trimEnd(text.slice(start));
}

/** Characters no real file name has, and that the two languages or the database treat differently. */
const ODD_PATH = /[\p{Cc}\p{Cs}\uFEFF]/u;

/** The lines from `*** Begin Patch` on, without the `<<'EOF' … EOF` Codex also accepts around a patch. */
function patchLines(text: string): string[] {
  const lines = trim(text).split('\n');
  if (/^<<(EOF|'EOF'|"EOF")$/.test(trim(lines[0]!)) && trim(lines.at(-1)!).endsWith('EOF')) {
    return trim(lines.slice(1, -1).join('\n')).split('\n');
  }
  return lines;
}

/** The paths as the patch writes them, or null when it can't be read for certain. */
function readPaths(text: string): string[] | null {
  const [first, ...lines] = patchLines(text);
  if (trim(first!) !== BEGIN) return null;

  const paths: string[] = [];
  let mode: 'start' | 'add' | 'delete' | 'update' | 'end' = 'start';
  for (const line of lines) {
    if (mode === 'end') {
      if (trim(line) !== '') return null;
      continue;
    }
    // In a changed file a line starting with a space is text of that file, even if it looks like a header.
    const header: string = mode === 'update' ? trimEnd(line) : trim(line);
    if (header === END) {
      mode = 'end';
      continue;
    }
    const found = HEADERS.find(([, prefix]) => header.startsWith(prefix));
    if (found) {
      mode = found[0];
      paths.push(header.slice(found[1].length));
    } else if (mode === 'update' && header.startsWith(MOVE)) {
      paths.push(header.slice(MOVE.length));
    } else if (mode === 'update') {
      if (header !== '' && !/^([ +-]|@@)/.test(line) && header !== '*** End of File') return null;
    } else if (mode === 'add') {
      if (!line.startsWith('+')) return null;
    } else if (mode !== 'start' || !header.startsWith(ENVIRONMENT)) {
      return null;
    }
  }
  return mode === 'end' && paths.length > 0 ? paths : null;
}

/** The files a patch adds, changes, deletes or moves (both names), as full paths when `cwd` is one. */
export function patchFiles(text: string, cwd: string): PatchFiles {
  const paths = readPaths(text);
  return paths ? fullPaths(paths, cwd) : UNREADABLE;
}

/** The files an edit names, as full paths when `cwd` is one. One that can't be trusted makes the list unreadable. */
export function fullPaths(paths: string[], cwd: string): PatchFiles {
  const onWindows = isWindowsPath(cwd);
  const folder = agentPath(cwd, onWindows);
  const files = new Set<string>();
  for (const path of paths) {
    if (trim(path) === '' || ODD_PATH.test(path)) return UNREADABLE;
    const written = agentPath(path, onWindows);
    const full = written.startsWith('/') ? posix.normalize(written) : posix.join(folder, written);
    if (full.length > MAX_PATH) return UNREADABLE;
    files.add(full);
  }
  return files.size > MAX_FILES ? UNREADABLE : { files: [...files], unreadable: false };
}
