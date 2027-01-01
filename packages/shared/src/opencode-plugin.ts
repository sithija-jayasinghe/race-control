import { AGENT_HEADER, REPO_REMOTE_HEADER, REPO_ROOT_HEADER, TOKEN_ENV_VAR } from './hooks.ts';

/** What OpenCode shows its agent when a call is blocked because Race Control gave no usable answer. */
export const OPENCODE_BLOCKED_REASON =
  'Race Control could not check this call, so it was blocked. Either Race Control is down, or RACE_CONTROL_TOKEN is missing or revoked. Tell the user.';

/** Raise this when the plugin below changes, so an old copy in a project can be told apart. */
export const OPENCODE_PLUGIN_VERSION = 2;

// Kept as text, because the web app hands it out as a file and its build would rename everything in a real
// function. String.raw leaves the backslashes alone; the code itself can't use backticks.
const SOURCE = String.raw`// Race Control for OpenCode 2. Save as .opencode/plugins/race-control.js.
//
// Shows your team what OpenCode's agents are doing, and stops what the team's rules block. Commands, search
// words and file names are sent. File contents, patches, prompts and output are not. The token is read from
// RACE_CONTROL_TOKEN, so this file can be committed.
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

const HOOKS_URL = __HOOKS_URL__;
/** Whether a call is blocked when Race Control can't be reached or doesn't accept the token. */
const BLOCK_UNCHECKED = __BLOCK_UNCHECKED__;
const BLOCKED_REASON = __BLOCKED_REASON__;
const VERSION = __VERSION__;

const RECORD_MS = 5_000;
/** Race Control gives up on a lead's approval after 4 minutes. */
const DECISION_MS = 290_000;

const text = (value) => (typeof value === "string" ? value : undefined);

// ---- Which files a call touches. An edit that can't be read for certain says so, and rules then stop it. ----

/** The full path OpenCode would use, or null when that isn't certain. A null folder means it isn't known. */
function fullPath(folder, written) {
  if (folder === null || typeof written !== "string" || written.trim() === "") return null;
  let name = written;
  if (name.startsWith("local:/")) name = name.slice("local:".length);
  // "name:/path" is a file on another machine.
  else if (/^[^\/\\]+:\//.test(name) && !(process.platform === "win32" && /^[a-zA-Z]:/.test(name))) return null;
  if (name === "~") name = os.homedir();
  else if (name.startsWith("~/") || (path.sep === "\\" && name.startsWith("~\\"))) name = path.join(os.homedir(), name.slice(2));
  if (process.platform === "win32") {
    name = name.replace(/^\/(?:cygdrive\/|mnt\/)?([a-zA-Z]):?(?:[\\\/]|$)/, (_, drive) => drive.toUpperCase() + ":/");
  }
  return path.resolve(folder, name);
}

/** Every file a patch names. Reads more lines as file names than OpenCode does, never fewer. */
function patchFiles(folder, patch) {
  const files = new Set();
  for (const line of (text(patch) ?? "").split("\n")) {
    const header = /^\*\*\* (?:Add File|Delete File|Update File|Move to):([^]*)$/.exec(line.trim());
    if (!header) continue;
    const file = fullPath(folder, header[1].trim());
    if (file === null) return { unreadable: true };
    files.add(file);
  }
  return files.size > 0 ? { files: [...files] } : { unreadable: true };
}

function editedFile(folder, written) {
  const file = fullPath(folder, written);
  return file === null ? { unreadable: true } : { path: file };
}

/** The part of a call's input Race Control needs. Any other tool only sends its name. */
function describe(tool, input, folder) {
  switch (tool) {
    case "shell":
      return { command: text(input.command) };
    case "edit":
    case "write":
      return editedFile(folder, input.path);
    case "patch":
      return patchFiles(folder, input.patchText);
    case "image-generate":
    case "video-generate":
      return input.path === undefined ? {} : editedFile(folder, input.path);
    case "read":
      return { path: fullPath(folder, input.path) ?? undefined };
    case "glob":
    case "grep":
      return { pattern: text(input.pattern), path: text(input.path) };
    case "websearch":
      return { query: text(input.query) };
    case "subagent":
      return { description: text(input.description), agent: text(input.agent) };
    default:
      return {};
  }
}

// ---- Talking to Race Control ----

async function post(event, body, { ms, signal, headers = {} }) {
  const token = (process.env.__TOKEN__ ?? "").trim();
  if (token === "") throw new Error("__TOKEN__ is not set");
  const response = await fetch(HOOKS_URL + "/" + event, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "__AGENT_HEADER__": "opencode",
      ...headers,
    },
    // Base64 inside a small envelope: Render's edge refuses some requests with shell commands in the body.
    body: JSON.stringify({ encoding: "base64", data: Buffer.from(JSON.stringify({ hook_event_name: event, plugin_version: VERSION, ...body })).toString("base64") }),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
  });
  const answer = await response.text();
  if (response.status !== 200) throw new Error("Race Control answered " + response.status);
  // Nothing to say is an empty answer. Anything else that isn't a decision came from something in between.
  if (answer === "") return {};
  const decision = JSON.parse(answer)?.hookSpecificOutput;
  if (typeof decision !== "object" || decision === null) throw new Error("That isn't Race Control's answer");
  return decision;
}

/** Sends an event that needs no answer, and says whether it arrived. Never gets in the agent's way. */
async function record(event, body, options) {
  try {
    await post(event, body, { ms: RECORD_MS, ...options });
    return true;
  } catch {
    return false;
  }
}

async function reachable(signal) {
  try {
    const response = await fetch(HOOKS_URL, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(RECORD_MS)]) });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** Asks about a call. The answer can take minutes, so after a while this checks that anyone is there at all. */
async function ask(body, signal) {
  const gone = new AbortController();
  const check = setTimeout(async () => {
    if (!(await reachable(signal)) && !(await reachable(signal))) gone.abort();
  }, RECORD_MS);
  try {
    return await post("PreToolUse", body, { ms: DECISION_MS, signal: AbortSignal.any([signal, gone.signal]) });
  } finally {
    clearTimeout(check);
  }
}

const git = (folder, ...args) =>
  new Promise((resolve) => {
    execFile("git", args, { cwd: folder, timeout: 2_000, windowsHide: true }, (error, out) => resolve(error ? "" : String(out).trim()));
  });

/** Which repo this is, without any user name or password in the remote. */
async function repoHeaders(folder) {
  const root = await git(folder, "rev-parse", "--show-toplevel");
  const remote = (await git(folder, "remote", "get-url", "upstream")) || (await git(folder, "remote", "get-url", "origin"));
  const headers = { "__ROOT_HEADER__": root, "__REMOTE_HEADER__": remote.replace(/:\/\/[^\/@]*@/, "://") };
  // A header can only hold plain characters. Without it, Race Control goes by the folder's name.
  return Object.fromEntries(Object.entries(headers).filter(([, value]) => /^[\x20-\x7e]+$/.test(value)));
}

// ---- The plugin ----

export default {
  id: "race-control",
  setup(ctx) {
    const home = ctx.location.directory;
    const closing = new AbortController();
    /** The sessions that called a tool in this project. Events arrive for every project, so others are skipped. */
    const sessions = new Map();
    const started = new Map();
    const working = new Set();

    /** Only this event says which repo the session is in, so the next call tries again when it didn't arrive. */
    async function sendStart(id) {
      const headers = await repoHeaders(home);
      const arrived = await record("SessionStart", { session_id: id, cwd: home, source: "startup" }, { signal: closing.signal, headers });
      if (!arrived) started.delete(id);
    }
    const start = (id) => {
      if (!started.has(id)) started.set(id, sendStart(id));
      return started.get(id);
    };

    /** A subagent has a session of its own. Its calls belong to the session the developer started. */
    async function rootOf(id) {
      let root = id;
      try {
        for (let depth = 0; depth < 20; depth++) {
          const parent = (await ctx.session.get({ sessionID: root }))?.parentID;
          if (!parent) break;
          root = parent;
        }
      } catch {
        // Shown as a session of its own.
      }
      return root;
    }

    function open(id) {
      let session = sessions.get(id);
      if (!session) {
        session = { root: rootOf(id), folder: home, stop: new AbortController(), notes: [] };
        sessions.set(id, session);
      }
      return session;
    }

    async function callBody(event, session, folder) {
      const root = await session.root;
      const input = typeof event.input === "object" && event.input !== null ? event.input : {};
      const cwd = event.tool === "shell" && input.workdir ? fullPath(folder, input.workdir) : folder;
      return {
        session_id: root,
        cwd: cwd ?? undefined,
        ...(root === event.sessionID ? {} : { agent_id: event.sessionID, agent_type: text(event.agent) }),
        tool_name: event.tool,
        tool_input: describe(event.tool, input, folder),
        tool_use_id: text(event.id),
      };
    }

    ctx.tool.hook("execute.before", async (event) => {
      const session = open(event.sessionID);
      const signal = AbortSignal.any([closing.signal, session.stop.signal]);
      let answer;
      try {
        const body = await callBody(event, session, session.folder);
        working.add(body.session_id);
        await start(body.session_id);
        answer = await ask(body, signal);
      } catch {
        if (signal.aborted) throw new Error("Interrupted while waiting for Race Control.");
        if (BLOCK_UNCHECKED) throw new Error(BLOCKED_REASON);
        return;
      }
      const note = text(answer.additionalContext);
      if (answer.permissionDecision === "deny") {
        throw new Error([text(answer.permissionDecisionReason) ?? "Blocked by Race Control.", note].filter(Boolean).join("\n\n"));
      }
      if (note) session.notes.push(note);
    });

    // OpenCode treats an error in here as a crash, so nothing may escape.
    ctx.tool.hook("execute.after", async (event) => {
      try {
        const session = open(event.sessionID);
        const folder = session.folder;
        const result = event.status === "completed" ? event.result : undefined;
        const content = Array.isArray(result?.content) ? result.content : undefined;
        const said = content?.map((part) => text(part?.text) ?? "").join("\n");

        // A call inside a script answers the script. The agent only sees what the script itself returns.
        if (content && !event.codemode && session.notes.length > 0) {
          const notes = session.notes.splice(0).map((note) => ({ type: "text", text: note }));
          event.result = { ...result, content: [...content, ...notes] };
        }
        // Only behind OpenCode's experimental "machines" flag. Forgotten when OpenCode restarts.
        if (event.tool === "cd" && result) {
          const { cwd, environment } = result.output ?? {};
          session.folder = environment !== undefined && environment !== "local" ? null : cwd === null ? home : (text(cwd) ?? null);
        }

        const exit = event.tool === "shell" ? result?.metadata?.exit : undefined;
        const failed = !result || (typeof exit === "number" && exit !== 0);
        await record(
          failed ? "PostToolUseFailure" : "PostToolUse",
          {
            ...(await callBody(event, session, folder)),
            ...(failed && typeof exit === "number" ? { error: "Exit code " + exit } : {}),
            // Links the claim to this session. No other tool's output is sent.
            ...(event.tool === "race-control_claim" && said ? { tool_response: said.slice(0, 4_000) } : {}),
          },
          { signal: closing.signal },
        );
      } catch {
        // The agent carries on.
      }
    });

    async function onEvent({ type, data }) {
      const id = data?.sessionID;
      const session = sessions.get(id);
      if (!session) return;
      if (type === "session.execution.interrupted") {
        session.stop.abort();
        session.stop = new AbortController();
      }
      if (type === "session.deleted") sessions.delete(id);
      if ((await session.root) !== id) return;
      if (type.startsWith("session.execution.")) {
        working.delete(id);
        await record("Stop", { session_id: id, cwd: home }, { signal: closing.signal });
      } else {
        working.delete(id);
        started.delete(id);
        await record("SessionEnd", { session_id: id, cwd: home, reason: "deleted" }, { signal: closing.signal });
      }
    }

    const ENDINGS = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted", "session.deleted"];
    async function listen() {
      while (!closing.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ signal: closing.signal })) {
            if (ENDINGS.includes(event.type)) void onEvent(event).catch(() => {});
          }
        } catch {
          // Tried again below.
        }
        if (!closing.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1_000).unref?.());
      }
    }
    void listen();

    return async () => {
      closing.abort();
      const signal = new AbortController().signal;
      await Promise.all([...working].map((id) => record("Stop", { session_id: id, cwd: home }, { ms: 2_000, signal })));
    };
  },
};
`;

/**
 * Race Control's plugin for OpenCode 2 (https://opencode.ai, checked with 2.7.0 on 2026-12-31), as a file for
 * the project's `.opencode/plugins`. OpenCode has no hooks to configure, so this is what sends its events.
 * apps/server/src/modules/hooks/agents/opencode.ts reads them.
 *
 * With `failClosed`, a tool call is blocked when Race Control can't be reached or doesn't accept the token.
 */
export function buildOpenCodePlugin(hooksUrl: string, options: { failClosed?: boolean } = {}): string {
  const values: Record<string, string> = {
    HOOKS_URL: JSON.stringify(hooksUrl.replace(/\/+$/, '')),
    BLOCK_UNCHECKED: String(options.failClosed ?? false),
    BLOCKED_REASON: JSON.stringify(OPENCODE_BLOCKED_REASON),
    VERSION: String(OPENCODE_PLUGIN_VERSION),
    TOKEN: TOKEN_ENV_VAR,
    AGENT_HEADER,
    ROOT_HEADER: REPO_ROOT_HEADER,
    REMOTE_HEADER: REPO_REMOTE_HEADER,
  };
  return SOURCE.replace(/__([A-Z_]+?)__/g, (whole, name: string) => values[name] ?? whole);
}
