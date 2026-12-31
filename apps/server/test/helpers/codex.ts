// What Codex 0.180 really sent to its hooks (2026-12-31), with the folder and ids replaced.

export const CODEX_CWD = '/Users/someone/code/api';

const common = { session_id: 'codex-1', transcript_path: null, cwd: CODEX_CWD, model: 'gpt-6.2-sol', permission_mode: 'default' };
const turn = { ...common, turn_id: 'turn-1' };

/** A patch that changes, adds, deletes and moves a file. */
export const REAL_PATCH = `*** Begin Patch
*** Update File: src/a.txt
@@
-two
+three
*** Add File: src/new.txt
+hi
*** Delete File: src/c.txt
*** Update File: src/b.txt
*** Move to: src/d.txt
@@
-old
+new
*** End Patch`;

export const codexEvents = {
  SessionStart: { ...common, hook_event_name: 'SessionStart', source: 'startup' },
  PreToolUse: { ...turn, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat src/a.txt' }, tool_use_id: 'exec-1' },
  PostToolUse: {
    ...turn,
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'cat src/a.txt' },
    tool_response: 'one\ntwo\n',
    tool_use_id: 'exec-1',
  },
  Stop: { ...turn, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'All done.' },
  SessionEnd: { ...common, hook_event_name: 'SessionEnd', reason: 'other' },
};

export const patchCall = (command: unknown) => ({
  ...turn,
  hook_event_name: 'PreToolUse',
  tool_name: 'apply_patch',
  tool_input: { command },
  tool_use_id: 'exec-2',
  tool_target_is_remote: false,
});

export const patchDone = (command: unknown) => ({
  ...patchCall(command),
  hook_event_name: 'PostToolUse',
  tool_response:
    'Exit code: 0\nWall time: 0.1 seconds\nOutput:\nSuccess. Updated the following files:\nA src/new.txt\nM src/a.txt\nM src/d.txt\nD src/c.txt\n',
});

/** A patch that adds these files, each holding `content`. */
export const addFiles = (files: string[], content = 'x') =>
  ['*** Begin Patch', ...files.flatMap((file) => [`*** Add File: ${file}`, `+${content}`]), '*** End Patch'].join('\n');
