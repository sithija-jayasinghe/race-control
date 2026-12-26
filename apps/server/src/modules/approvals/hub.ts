/** Why a held hook request stopped waiting. The database says what was decided. */
export type WakeReason = 'woken' | 'timeout' | 'aborted' | 'closing';

/**
 * Held `PreToolUse` requests waiting for a lead, by approval id. In memory: a held request lives in this
 * server process, so a server that stops answers them first (`close`), and approvals left pending by a
 * crash are expired on startup.
 */
export class ApprovalHub {
  private readonly waiting = new Map<string, (reason: WakeReason) => void>();
  private closing = false;

  /** Waits until `wake(approvalId)`, `ms` passes, or `signal` aborts (the agent hung up). */
  wait(approvalId: string, ms: number, signal?: AbortSignal): Promise<WakeReason> {
    if (this.closing) return Promise.resolve('closing');
    return new Promise((resolve) => {
      const finish = (reason: WakeReason) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.waiting.delete(approvalId);
        resolve(reason);
      };
      const onAbort = () => finish('aborted');
      const timer = setTimeout(() => finish('timeout'), ms);
      this.waiting.set(approvalId, finish);
      if (signal?.aborted) finish('aborted');
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  wake(approvalId: string) {
    this.waiting.get(approvalId)?.('woken');
  }

  /**
   * The server is stopping: ends every wait, and any that starts from now on. A dropped connection would
   * let the agent carry on (hooks fail open), so each held request has to be answered.
   */
  close() {
    this.closing = true;
    for (const finish of [...this.waiting.values()]) finish('closing');
  }

  /** How many requests are held right now. */
  get size() {
    return this.waiting.size;
  }
}
