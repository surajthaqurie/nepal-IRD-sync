import { CbmsDocumentType } from '../cbms/cbms.types';
import { JsonCollection } from '../storage/json-collection';
import { Page, SyncLog, SyncLogQuery, SyncStatus, SyncSummary } from './sync.types';

/**
 * Storage contract for sync logs. The bundled implementation is a JSON file; implement this interface on
 * PostgreSQL, SQLite, etc. to run at larger scale (keep the (documentType, fiscalYear, documentNumber)
 * uniqueness, and claim due rows with SELECT ... FOR UPDATE SKIP LOCKED if you run several workers).
 */
export interface SyncLogRepository {
  insert(log: SyncLog): SyncLog;
  update(id: string, patch: Partial<SyncLog>): SyncLog | undefined;
  get(id: string): SyncLog | undefined;
  findByDocument(documentType: CbmsDocumentType, fiscalYear: string, documentNumber: string): SyncLog | undefined;
  /** The invoice a credit note refers to: same fiscal year if present, else the most recent with that number. */
  findInvoiceForCreditNote(invoiceNumber: string, fiscalYear: string): SyncLog | undefined;
  /** PENDING logs whose nextAttemptAt has passed, oldest first. */
  findDue(now: Date, excludeIds: ReadonlySet<string>, limit: number): SyncLog[];
  list(query: SyncLogQuery): Page<SyncLog>;
  summary(): SyncSummary;
}

export class JsonSyncLogRepository implements SyncLogRepository {
  constructor(private readonly collection: JsonCollection<SyncLog>) {}

  insert(log: SyncLog): SyncLog {
    return this.collection.insert(log);
  }

  update(id: string, patch: Partial<SyncLog>): SyncLog | undefined {
    return this.collection.update(id, patch);
  }

  get(id: string): SyncLog | undefined {
    return this.collection.get(id);
  }

  findByDocument(documentType: CbmsDocumentType, fiscalYear: string, documentNumber: string): SyncLog | undefined {
    return this.collection.find((l) => l.documentType === documentType && l.fiscalYear === fiscalYear && l.documentNumber === documentNumber);
  }

  findInvoiceForCreditNote(invoiceNumber: string, fiscalYear: string): SyncLog | undefined {
    const matches = this.collection.filter((l) => l.documentType === CbmsDocumentType.INVOICE && l.documentNumber === invoiceNumber);
    return matches.find((l) => l.fiscalYear === fiscalYear) ?? matches.sort(byNewest)[0];
  }

  findDue(now: Date, excludeIds: ReadonlySet<string>, limit: number): SyncLog[] {
    if (limit <= 0) return [];
    const nowMs = now.getTime();
    return this.collection
      .filter((l) => l.status === SyncStatus.PENDING && !excludeIds.has(l.id) && (!l.nextAttemptAt || Date.parse(l.nextAttemptAt) <= nowMs))
      .sort((a, b) => (a.nextAttemptAt ?? a.createdAt).localeCompare(b.nextAttemptAt ?? b.createdAt))
      .slice(0, limit);
  }

  list(query: SyncLogQuery): Page<SyncLog> {
    const all = this.collection
      .filter(
        (l) =>
          (!query.status || l.status === query.status) &&
          (!query.documentType || l.documentType === query.documentType) &&
          (!query.documentNumber || l.documentNumber === query.documentNumber),
      )
      .sort(byNewest);
    const start = (query.page - 1) * query.limit;
    return {
      data: all.slice(start, start + query.limit),
      pagination: { page: query.page, limit: query.limit, total: all.length, totalPages: Math.max(1, Math.ceil(all.length / query.limit)) },
    };
  }

  summary(): SyncSummary {
    const empty = (): Record<SyncStatus, number> => ({ [SyncStatus.PENDING]: 0, [SyncStatus.SYNCED]: 0, [SyncStatus.FAILED]: 0 });
    const result: SyncSummary = { [CbmsDocumentType.INVOICE]: empty(), [CbmsDocumentType.CREDIT_NOTE]: empty(), total: 0 };
    for (const log of this.collection.all()) {
      result[log.documentType][log.status] += 1;
      result.total += 1;
    }
    return result;
  }
}

const byNewest = (a: SyncLog, b: SyncLog) => b.createdAt.localeCompare(a.createdAt);
