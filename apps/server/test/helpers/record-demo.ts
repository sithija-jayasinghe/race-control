import { APPROVAL_WAIT_MS, type Approval, type DemoRecording, type RecordedMessage } from '@race-control/shared';
import { DEMO_LEAD, LAP_MS, steps } from '../../src/simulator/scenario.ts';
import { setupDemoTeam } from '../../src/simulator/setup.ts';
import { createTestApp, signInAs } from './app.ts';

type Ending = 'approved' | 'denied';
type RaceStep = ReturnType<typeof steps>[number];

/** After a "no", the agent sums up and stops. */
const STOP_AFTER_DENIED_MS = 6000;

/**
 * Runs the simulator's race against the real app and keeps every live message. The lead answers once the
 * other drivers have finished, so the race comes out the same whatever the answer.
 */
async function recordEnding(ending: Ending) {
  const t = await createTestApp({ approvalWaitMs: APPROVAL_WAIT_MS });
  try {
    const lead = await signInAs(t, DEMO_LEAD.email);
    const demo = await setupDemoTeam(t.db, { now: t.clock.now() });
    const startedAt = t.clock.now();
    const elapsed = () => t.clock.now().getTime() - startedAt.getTime();
    const moveTo = (ms: number) => t.clock.advance(ms - elapsed());

    const race: RecordedMessage[] = [];
    const after: RecordedMessage[] = [];
    let decidedAt: number | undefined = undefined;
    let onHeld = (_approval: Approval) => {};
    const held = new Promise<Approval>((resolve) => (onHeld = resolve));
    t.bus.subscribe(demo.teamId, (message) => {
      if (decidedAt === undefined) race.push({ at: elapsed(), message });
      else after.push({ at: elapsed() - decidedAt, message });
      if (message.type === 'approval' && message.approval.status === 'pending') onHeld(message.approval);
    });

    const send = async (step: RaceStep) => {
      const response = await t.app.inject({
        method: 'POST',
        url: `/hooks/${step.event}`,
        headers: { ...step.headers, authorization: `Bearer ${demo.tokens.get(step.driver)}` },
        payload: { session_id: step.sessionId, cwd: step.cwd, hook_event_name: step.event, ...step.body },
      });
      if (response.statusCode !== 200) throw new Error(`${step.driver} ${step.event}: HTTP ${response.statusCode}`);
    };

    let waiting: { step: RaceStep; approval: Approval; answered: Promise<void> } | undefined;
    const later: RaceStep[] = [];
    for (const step of steps(1, 'recording')) {
      if (step.driver === waiting?.step.driver) {
        later.push(step);
        continue;
      }
      moveTo(step.at);
      const answered = send(step);
      const approval = await Promise.race([answered, held]);
      if (approval && !waiting) waiting = { step, approval, answered };
      else await answered;
    }
    if (!waiting) throw new Error('nothing waited for a lead');

    moveTo(LAP_MS);
    decidedAt = elapsed();
    const answer = await lead.request('POST', `/teams/${demo.teamId}/approvals/${waiting.approval.id}/decision`, {
      decision: ending === 'approved' ? 'approve' : 'deny',
    });
    if (answer.statusCode !== 200) throw new Error(`decision: HTTP ${answer.statusCode}`);
    await waiting.answered;

    for (const step of later) {
      // A denied call never runs, so it has no result and there's nothing to migrate.
      if (ending === 'denied' && step.event !== 'Stop') continue;
      moveTo(decidedAt + (ending === 'denied' ? STOP_AFTER_DENIED_MS : step.at - waiting.step.at));
      await send(step);
    }
    return { startedAt: startedAt.toISOString(), decidedAt: new Date(startedAt.getTime() + decidedAt).toISOString(), race, after };
  } finally {
    await t.close();
  }
}

/** Replaces every random id with a numbered one, in order of appearance, so a recording only changes when the race does. */
function numberIds<T>(value: T): T {
  const ids = new Map<string, string>();
  const text = JSON.stringify(value).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
    if (!ids.has(id)) ids.set(id, `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`);
    return ids.get(id)!;
  });
  return JSON.parse(text) as T;
}

/** Records the race twice, once for each answer a lead can give. */
export async function recordDemo(): Promise<DemoRecording> {
  const [approved, denied] = (await Promise.all([recordEnding('approved'), recordEnding('denied')])).map(numberIds);
  if (JSON.stringify(approved!.race) !== JSON.stringify(denied!.race)) throw new Error('the race changed with the answer');
  const { startedAt, decidedAt, race } = approved!;
  return { startedAt, decidedAt, race, approved: approved!.after, denied: denied!.after };
}
