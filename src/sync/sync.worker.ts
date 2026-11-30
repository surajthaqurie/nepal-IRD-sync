import { CbmsClient } from '../cbms/cbms.client';
import { CBMS } from '../cbms/cbms.constants';
import { stripCredentials, toCbmsPayload } from '../cbms/cbms.document';
import { interpretCbmsResult } from '../cbms/cbms.outcome';
import { CbmsCredentials, CbmsDocumentType } from '../cbms/cbms.types';
import { SyncConfig } from '../config';
import { SyncLogRepository } from './sync-log.repository';
import { MAX_HISTORY, SyncAttempt, SyncLog, SyncStatus } from './sync.types';

export type WorkerOptions = Omit<SyncConfig, 'workerEnabled'> & { realtimeWindowMs: number };
export type Clock = () => Date;

/**
 * Background worker that posts PENDING sync logs to CBMS.
 *
 * Every poll it claims up to `concurrency` due logs. For each one it:
 *   1. for a credit note, waits while its invoice is still PENDING, and fails it if the invoice FAILED;
 *   2. posts once, records the attempt, and then marks the log SYNCED, schedules a retry with exponential
 *      backoff, or marks it FAILED (permanent rejection, or attempts exhausted).
 *
 * State lives in the repository, so a restart resumes where it stopped. Claims are in-memory: run one worker per
 * data folder (a database-backed repository can lift that limit).
 */
export class SyncWorker {
  private readonly inFlight = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private kickScheduled = false;

  constructor(
    private readonly repo: SyncLogRepository,
    private readonly client: CbmsClient,
    private readonly credentials: CbmsCredentials,
    private readonly options: WorkerOptions,
    private readonly clock: Clock = () => new Date(),
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.pollIntervalMs);
    this.timer.unref?.();
    void this.tick();
  }

  /** Stops polling and waits (up to timeoutMs) for in-flight posts so none is cut off mid-request. */
  async stop(timeoutMs = 35_000): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const pending = Promise.all(this.inFlight.values());
    await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, timeoutMs).unref?.())]);
  }

  get running(): boolean {
    return this.timer !== null;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  isInFlight(id: string): boolean {
    return this.inFlight.has(id);
  }

  /** Ask for a tick soon (after a submit or retry) instead of waiting for the next poll. */
  kick(): void {
    if (!this.running || this.kickScheduled) return;
    this.kickScheduled = true;
    setImmediate(() => {
      this.kickScheduled = false;
      void this.tick();
    });
  }

  /** Claims due logs up to the concurrency limit and starts them. Returns how many were started. */
  async tick(): Promise<number> {
    const free = this.options.concurrency - this.inFlight.size;
    const due = this.repo.findDue(this.clock(), new Set(this.inFlight.keys()), free);
    for (const log of due) this.launch(log.id);
    return due.length;
  }

  /** Runs every due log to completion (used by tests and scripts). Does not wait for future retries. */
  async drain(): Promise<void> {
    for (;;) {
      await this.tick();
      if (this.inFlight.size === 0) return;
      await Promise.race(this.inFlight.values());
    }
  }

  /** Processes one log right now, even if its retry time has not come (the `?wait=true` API path). */
  async runNow(id: string): Promise<void> {
    const running = this.inFlight.get(id);
    if (running) return running;
    return this.launch(id);
  }

  backoffMs(attempts: number): number {
    const { backoffBaseMs, backoffMaxMs } = this.options;
    return Math.min(backoffBaseMs * 2 ** Math.max(0, attempts - 1), backoffMaxMs);
  }

  private launch(id: string): Promise<void> {
    const run = this.process(id)
      .catch((error: Error) => this.recordUnexpectedError(id, error))
      .finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, run);
    return run;
  }

  private async process(id: string): Promise<void> {
    const log = this.repo.get(id);
    if (!log || log.status !== SyncStatus.PENDING) return;
    const now = this.clock();

    if (log.documentType === CbmsDocumentType.CREDIT_NOTE && log.refInvoiceNumber && this.holdForInvoice(log, now)) return;

    const payload = toCbmsPayload(log.documentType, log.document, this.credentials, {
      sentAt: now,
      defaultApprovedAt: new Date(log.approvedAt),
      realtimeWindowMs: this.options.realtimeWindowMs,
    });
    const result = await this.client.post(CBMS.PATH[log.documentType], payload);
    const done = this.clock();
    const verdict = interpretCbmsResult(log.documentType, result);

    const attempts = log.attempts + 1;
    const attempt: SyncAttempt = {
      at: done.toISOString(),
      phase: result.phase,
      httpStatus: result.httpStatus,
      responseCode: result.responseCode,
      durationMs: result.durationMs,
      outcome: verdict.outcome,
      message: verdict.message,
    };
    const common: Partial<SyncLog> = {
      attempts,
      outcome: verdict.outcome,
      isRealtime: payload.isrealtime,
      requestPayload: stripCredentials(payload),
      responseCode: result.responseCode,
      responseBody: result.responseBody,
      history: [...log.history, attempt].slice(-MAX_HISTORY),
      updatedAt: done.toISOString(),
    };

    if (verdict.success) {
      this.repo.update(log.id, { ...common, status: SyncStatus.SYNCED, nextAttemptAt: null, lastError: null, syncedAt: done.toISOString() });
      return;
    }

    if (verdict.retryable && attempts < this.options.maxAttempts) {
      const next = new Date(done.getTime() + this.backoffMs(attempts));
      this.repo.update(log.id, {
        ...common,
        status: SyncStatus.PENDING,
        nextAttemptAt: next.toISOString(),
        lastError: `${verdict.message} Attempt ${attempts}/${this.options.maxAttempts}; next try at ${next.toISOString()}.`,
      });
      return;
    }

    this.repo.update(log.id, {
      ...common,
      status: SyncStatus.FAILED,
      nextAttemptAt: null,
      lastError: verdict.retryable ? `${verdict.message} Gave up after ${attempts} attempts.` : verdict.message,
    });
  }

  /**
   * CBMS rejects a credit note whose invoice it has not seen (101/105). If we know the invoice and it is still
   * PENDING, wait for it instead of burning an attempt; if it FAILED, the credit note cannot succeed either.
   * Returns true when the credit note must not be posted now.
   */
  private holdForInvoice(log: SyncLog, now: Date): boolean {
    const invoice = this.repo.findInvoiceForCreditNote(log.refInvoiceNumber!, log.fiscalYear);
    if (!invoice || invoice.status === SyncStatus.SYNCED) return false;

    if (invoice.status === SyncStatus.FAILED) {
      this.fail(log, now, `Referenced invoice ${invoice.documentNumber} failed to sync (${invoice.lastError ?? 'see its sync log'}). Fix and retry it, then retry this credit note.`);
      return true;
    }

    const invoiceNext = invoice.nextAttemptAt ? Date.parse(invoice.nextAttemptAt) : now.getTime();
    const next = new Date(Math.max(invoiceNext, now.getTime()) + this.options.refInvoiceWaitMs);
    this.repo.update(log.id, {
      nextAttemptAt: next.toISOString(),
      lastError: `Waiting for referenced invoice ${invoice.documentNumber} to sync first; next check at ${next.toISOString()}.`,
      updatedAt: now.toISOString(),
    });
    return true;
  }

  private fail(log: SyncLog, now: Date, message: string): void {
    this.repo.update(log.id, { status: SyncStatus.FAILED, nextAttemptAt: null, lastError: message, updatedAt: now.toISOString() });
  }

  /** A bug or storage error, not a CBMS answer: keep the log PENDING but back off so it cannot hot-loop. */
  private recordUnexpectedError(id: string, error: Error): void {
    console.error(`[sync] unexpected error while processing ${id}:`, error);
    try {
      const now = this.clock();
      this.repo.update(id, {
        nextAttemptAt: new Date(now.getTime() + this.options.backoffBaseMs).toISOString(),
        lastError: `Internal error: ${error.message}`,
        updatedAt: now.toISOString(),
      });
    } catch (inner) {
      console.error(`[sync] could not record the error for ${id}:`, inner);
    }
  }
}
