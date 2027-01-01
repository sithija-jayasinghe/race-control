import type { DemoRecording, LiveMessage } from '@race-control/shared';
import type { QueryClient } from '@tanstack/react-query';
import { approvalsKey } from '@/lib/approvals';
import { flagsKey } from '@/lib/flags';
import { applyLiveMessage, eventsKey } from '@/lib/live';
import { changedHeardKey, radioKey } from '@/lib/radio';
import { sessionsKey } from '@/lib/sessions';

export type Ending = 'approved' | 'denied';

/** A made-up team: the demo never asks the server for anything. */
export const DEMO_TEAM_ID = '00000000-0000-4000-8000-000000000000';
/** How long the migration waits for the visitor before the made-up lead approves it. */
export const ANSWER_AFTER_MS = 20_000;
/** A pause at the end of the race before it starts again. */
export const PAUSE_MS = 5000;

const KEYS = [sessionsKey, eventsKey, flagsKey, radioKey, changedHeardKey, approvalsKey];
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

/** Moves every time in a message, however deep. */
function moveTimes(message: LiveMessage, move: (time: number) => number): LiveMessage {
  return JSON.parse(JSON.stringify(message), (_key, value: unknown) =>
    typeof value === 'string' && ISO_TIME.test(value) ? new Date(move(Date.parse(value))).toISOString() : value,
  ) as LiveMessage;
}

/**
 * Plays the recorded race into a query cache as if it were arriving live, over and over. The migration
 * waits for `answer`, and only that agent's next steps depend on it.
 */
export class DemoRace {
  private startedAt = 0;
  private answered: { ending: Ending; at: number } | undefined;
  private played = { race: 0, after: 0 };
  private readonly recording: DemoRecording;
  private readonly queryClient: QueryClient;
  private readonly heldAt: number;

  constructor(recording: DemoRecording, queryClient: QueryClient) {
    this.recording = recording;
    this.queryClient = queryClient;
    this.heldAt = recording.race.find((r) => r.message.type === 'approval')?.at ?? Infinity;
  }

  /** Clears the track and starts a new race. */
  start() {
    this.startedAt = Date.now();
    this.answered = undefined;
    this.played = { race: 0, after: 0 };
    for (const key of KEYS) this.queryClient.setQueryData(key(DEMO_TEAM_ID), []);
    this.tick();
  }

  /** The visitor's answer. Ignored if nothing is waiting. */
  answer(ending: Ending) {
    this.tick();
    const elapsed = Date.now() - this.startedAt;
    if (this.answered || elapsed < this.heldAt) return;
    this.answered = { ending, at: elapsed };
    this.tick();
  }

  /** Plays everything that's due. Late calls, as from a background tab, catch up. */
  tick() {
    const { race } = this.recording;
    const elapsed = Date.now() - this.startedAt;
    if (!this.answered && elapsed >= this.heldAt + ANSWER_AFTER_MS) {
      this.answered = { ending: 'approved', at: this.heldAt + ANSWER_AFTER_MS };
    }
    const { answered } = this;
    const after = answered ? this.recording[answered.ending] : [];
    if (answered && elapsed >= Math.max(race.at(-1)!.at, answered.at + after.at(-1)!.at) + PAUSE_MS) {
      this.start();
      return;
    }

    const recordedStart = Date.parse(this.recording.startedAt);
    const recordedAnswer = Date.parse(this.recording.decidedAt);
    const toNow = (time: number) => time - recordedStart + this.startedAt;
    while (this.played.race < race.length && race[this.played.race]!.at <= elapsed) {
      this.play(moveTimes(race[this.played.race++]!.message, toNow));
    }
    if (!answered) return;
    // What the agent did before asking keeps its time; everything since follows the answer.
    const afterAnswer = (time: number) =>
      time < recordedAnswer ? toNow(time) : time - recordedAnswer + this.startedAt + answered.at;
    while (this.played.after < after.length && answered.at + after[this.played.after]!.at <= elapsed) {
      this.play(moveTimes(after[this.played.after++]!.message, afterAnswer));
    }
  }

  private play(message: LiveMessage) {
    applyLiveMessage(this.queryClient, DEMO_TEAM_ID, message);
  }
}
