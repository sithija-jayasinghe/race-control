import type { Approval, PushMessage } from '@race-control/shared';
import type { AppDeps } from '../../app.ts';
import { radioName } from '../radio/service.ts';
import { deleteGoneDevice, listLeadDevices } from './repo.ts';

const MAX_BODY = 180;
/** Of that, for the rule and the repo. */
const MAX_CONTEXT = 80;

const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A long path keeps its end, where the file's name is. */
const shortenPath = (path: string, max: number) => (path.length > max ? `…${path.slice(1 - max)}` : path);

/**
 * Only what the approval page shows: the name (never the email address), then the files a command was held
 * for or else the redacted action, then the rule and the repo.
 */
export function approvalMessage(teamId: string, approval: Approval): PushMessage {
  const context = shorten([approval.ruleName, approval.repoName].filter(Boolean).join(' · '), MAX_CONTEXT);
  const max = MAX_BODY - context.length - 1;
  const [file, ...others] = approval.files;
  const more = others.length > 0 ? ` +${others.length} more` : '';
  const what = file ? shortenPath(file, max - more.length) + more : shorten(approval.summary ?? approval.toolName ?? 'A tool call', max);
  return {
    title: `${radioName(approval)}'s agent needs your OK`,
    body: `${what}\n${context}`,
    path: `/t/${teamId}/approvals/${approval.id}`,
    tag: `approval-${approval.id}`,
  };
}

/**
 * Tells the team's leads that an agent is waiting, on every device they turned notifications on for.
 * The agent's request never waits for this and can't fail because of it.
 */
export async function notifyLeads(deps: Pick<AppDeps, 'db' | 'now' | 'push' | 'approvalWaitMs'>, teamId: string, approval: Approval) {
  const { db, push } = deps;
  if (!push) return;
  try {
    const devices = await listLeadDevices(db, teamId, deps.now());
    const message = approvalMessage(teamId, approval);
    await Promise.allSettled(
      devices.map(async (device) => {
        if ((await push.send(device, message, deps.approvalWaitMs)) === 'gone') await deleteGoneDevice(db, device.endpoint);
      }),
    );
  } catch {
    // The approval is still on the dashboard, and the agent is still waiting for it.
  }
}
