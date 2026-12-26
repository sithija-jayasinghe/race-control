import { z } from 'zod';
import { liveMessageSchema } from './sessions.ts';

/** A live message and when it arrived, in milliseconds. */
const recordedMessageSchema = z.object({ at: z.number().int().nonnegative(), message: liveMessageSchema });
export type RecordedMessage = z.infer<typeof recordedMessageSchema>;

/**
 * The public demo's race: what a dashboard received while the simulator ran, with ids replaced by
 * numbered ones. The server's tests record it and the web app plays it back.
 */
export const demoRecordingSchema = z.object({
  /** The recording's clock when the race started. */
  startedAt: z.iso.datetime(),
  /** The recording's clock when the lead answered. Times from here on move with the visitor's answer. */
  decidedAt: z.iso.datetime(),
  /** Everything that doesn't depend on the lead's answer, timed from the start. */
  race: z.array(recordedMessageSchema),
  /** What follows each answer, timed from the answer. */
  approved: z.array(recordedMessageSchema),
  denied: z.array(recordedMessageSchema),
});
export type DemoRecording = z.infer<typeof demoRecordingSchema>;
