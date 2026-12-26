import { demoRecordingSchema, type AgentSession, type Approval, type LiveEvent, type TeamRadio, type YellowFlag } from '@race-control/shared';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_AFTER_MS, DEMO_TEAM_ID, DemoRace, PAUSE_MS } from '@/demo/race';
import json from '@/demo/race.json';
import { approvalsKey } from '@/lib/approvals';
import { flagsKey } from '@/lib/flags';
import { eventsKey } from '@/lib/live';
import { radioKey } from '@/lib/radio';
import { sessionsKey } from '@/lib/sessions';
import { buildTrackModel } from '@/lib/track-model';

const recording = demoRecordingSchema.parse(json);
const HELD_AT = recording.race.find((r) => r.message.type === 'approval')!.at;
const RACE_ENDS = recording.race.at(-1)!.at;

// Long after the race was recorded.
const START = Date.parse('2031-05-04T12:00:00.000Z');

let queryClient: QueryClient;
let race: DemoRace;

const read = <T,>(key: (teamId: string) => readonly unknown[]) => queryClient.getQueryData<T[]>(key(DEMO_TEAM_ID))!;
const sessions = () => read<AgentSession>(sessionsKey);
const events = () => read<LiveEvent>(eventsKey);
const approval = () => read<Approval>(approvalsKey)[0];
const drivers = () => buildTrackModel(sessions(), events()).drivers;
const amaya = () => {
  const session = sessions().find((s) => s.userName === 'Amaya')!;
  return events().filter((e) => e.sessionId === session.id && Date.parse(e.createdAt) >= START + HELD_AT);
};

/** Jumps to `ms` after the race started. */
const at = (ms: number) => {
  vi.setSystemTime(START + ms);
  race.tick();
};

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] });
  queryClient = new QueryClient();
  race = new DemoRace(recording, queryClient);
  race.start();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('DemoRace', () => {
  it('plays messages when they’re due, timed from now rather than from the recording', () => {
    expect(sessions().map((s) => s.userName)).toEqual(['Nimal']);

    at(HELD_AT);

    expect(drivers()).toHaveLength(5);
    expect(events().at(-1)!.createdAt).toBe(new Date(START + HELD_AT).toISOString());
    const [flag] = read<YellowFlag>(flagsKey);
    expect(Date.parse(flag!.expiresAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(flag!.drivers[0]!.lastAt)).toBeLessThanOrEqual(Date.now());
    const [radio] = read<TeamRadio>(radioKey);
    expect(Date.parse(radio!.about[0]!.lastAt)).toBeGreaterThan(START);
    expect(approval()).toMatchObject({ status: 'pending', requestedAt: new Date(START + HELD_AT).toISOString() });
    expect(Date.parse(approval()!.expiresAt) - Date.now()).toBe(240_000);
  });

  it('carries on from the moment the visitor approves', () => {
    at(HELD_AT + 5000);
    race.answer('approved');

    expect(approval()).toMatchObject({
      status: 'approved',
      requestedAt: new Date(START + HELD_AT).toISOString(),
      decidedAt: new Date(START + HELD_AT + 5000).toISOString(),
    });
    expect(amaya().map((e) => [e.type, e.decision])).toEqual([['PreToolUse', 'allow']]);

    at(HELD_AT + 5000 + 11_000);
    expect(amaya().map((e) => e.summary)).toContain('bash pnpm db:migrate');
  });

  it('stops that agent, and nobody else, when the visitor denies', () => {
    at(HELD_AT + 1000);
    race.answer('denied');

    expect(approval()!.status).toBe('denied');
    expect(drivers().find((d) => d.name === 'Amaya')!.status).toBe('blocked');

    at(RACE_ENDS);
    expect(amaya().map((e) => e.type)).toEqual(['PreToolUse', 'Stop']);
    expect(events().some((e) => e.summary === 'edit src/auth/refresh.ts')).toBe(true);
  });

  it('approves by itself when nobody answers, and counts one answer only', () => {
    race.answer('denied');
    at(HELD_AT + ANSWER_AFTER_MS - 1);
    expect(approval()!.status).toBe('pending');

    at(HELD_AT + ANSWER_AFTER_MS);
    expect(approval()!.status).toBe('approved');

    race.answer('denied');
    expect(approval()!.status).toBe('approved');
  });

  it('starts again on a clear track, also after the computer slept', () => {
    at(HELD_AT);
    race.answer('denied');
    at(RACE_ENDS + PAUSE_MS - 1);
    expect(drivers().length).toBeGreaterThan(1);

    at(RACE_ENDS + PAUSE_MS);
    expect(sessions().map((s) => s.userName)).toEqual(['Nimal']);
    expect(approval()).toBeUndefined();

    at(8 * 60 * 60 * 1000);
    expect(sessions().map((s) => s.userName)).toEqual(['Nimal']);
    expect(sessions()[0]!.startedAt).toBe(new Date().toISOString());
  });
});
