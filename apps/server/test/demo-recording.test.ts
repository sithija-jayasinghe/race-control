import { demoRecordingSchema, type DemoRecording } from '@race-control/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEMO_DOMAIN, DRIVERS } from '../src/simulator/scenario.ts';
import { recordDemo } from './helpers/record-demo.ts';

let recording: DemoRecording;

beforeAll(async () => {
  recording = await recordDemo();
}, 60_000);

/** The outcomes of Amaya's migration and what her agent did next. */
const story = (ending: 'approved' | 'denied') =>
  recording[ending].flatMap(({ message }) =>
    message.type === 'event' ? [`${message.event.type} ${message.event.summary ?? ''} ${message.event.decision}`.replace(/\s+/g, ' ')] : [],
  );

describe('the public demo’s recording', () => {
  // The web app plays the saved file. If this fails after a change to the simulator, the rules or the live
  // messages, record the race again with `pnpm record:demo` and look at /demo.
  it('is up to date', async () => {
    expect(demoRecordingSchema.parse(recording)).toEqual(recording);
    await expect(`${JSON.stringify(recording, null, 1)}\n`).toMatchFileSnapshot('../../web/src/demo/race.json');
  });

  it('has the moments the Pit wall is built to show', () => {
    const messages = recording.race.map((r) => r.message);
    const sessions = messages.flatMap((m) => (m.type === 'session' ? [m.session.userName] : []));

    expect(new Set(sessions)).toEqual(new Set(DRIVERS.map((d) => d.name)));
    expect(messages.some((m) => m.type === 'flag' && m.flag.target === 'src/auth/session.ts')).toBe(true);
    expect(messages.some((m) => m.type === 'radio')).toBe(true);
    expect(messages.some((m) => m.type === 'changed_heard' && m.heard.files[0]!.target === 'src/auth/session.ts')).toBe(true);
    expect(messages.some((m) => m.type === 'event' && m.event.target === '.env' && m.event.decision === 'deny')).toBe(true);
    expect(messages.filter((m) => m.type === 'approval').map((m) => m.approval.status)).toEqual(['pending']);
  });

  it('carries on after a yes, and runs nothing after a no', () => {
    expect(story('approved')).toEqual([
      expect.stringMatching(/^PreToolUse .*0042_users\.sql allow$/),
      expect.stringMatching(/^PostToolUse .*0042_users\.sql none$/),
      expect.stringMatching(/^PreToolUse .*db:migrate none$/),
      expect.stringMatching(/^PostToolUse .*db:migrate none$/),
      expect.stringMatching(/^Stop /),
    ]);
    expect(story('denied')).toEqual([expect.stringMatching(/^PreToolUse .*0042_users\.sql deny$/), expect.stringMatching(/^Stop /)]);
  });

  it('holds nothing private: made-up people only, no keys, file contents or home folders', () => {
    const text = JSON.stringify(recording);
    const emails = text.match(/[\w.+-]+@[\w.-]+/g) ?? [];

    expect(emails.length).toBeGreaterThan(0);
    expect(emails.filter((email) => !email.endsWith(`@${DEMO_DOMAIN}`))).toEqual([]);
    expect(text).not.toMatch(/sk_live_|key=abc|ALTER TABLE|\/Users\/|rc_/);
  });
});
