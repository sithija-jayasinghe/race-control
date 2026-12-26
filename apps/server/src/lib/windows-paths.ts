// Race Control works with `/` paths everywhere: rules, flags and the map all match on them. Claude Code on
// Windows sends `C:\Users\nimal\code\api`, git answers `C:/Users/nimal/code/api`, and Git Bash writes
// `/c/Users/nimal/code/api`. All three become the last one, so the same file is always the same path.

const DRIVE = /^([A-Za-z]):(?=[\\/]|$)/;

/** Whether a path is written the Windows way. `\` is a legal character in file names everywhere else. */
export const isWindowsPath = (path: string) => DRIVE.test(path) || path.startsWith('\\\\');

/** `C:\Users\nimal` as `/c/Users/nimal`. Other paths are returned as they are. */
export function toPosixPath(path: string): string {
  if (!isWindowsPath(path)) return path;
  return path.replace(DRIVE, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll('\\', '/');
}

/** Like `toPosixPath`, and for an agent on Windows also relative paths: `src\app.ts`. */
export function agentPath(path: string, onWindows: boolean): string {
  return onWindows ? toPosixPath(path).replaceAll('\\', '/') : toPosixPath(path);
}
