import type { Approval, PushMessage } from '@race-control/shared';
import type { AppDeps } from '../../app.ts';
import { radioName } from '../radio/service.ts';
import { deleteGoneDevice, listLeadDevices } from './repo.ts';

const MAX_BODY = 180;

const shorten = (text: string) => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY - 1).trimEnd()}…` : text);

/** Only what the approval page shows: the name (never the email address) and the redacted action. */
export function approvalMessage(teamId: string, approval: Approval): PushMessage {
  const action = approval.summary ?? approval.toolName ?? 'A tool call';
  return {
    title: `${radioName(approval)}'s agent needs your OK`,
    body: shorten(approval.repoName ? `${action} · ${approval.repoName}` : action),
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
