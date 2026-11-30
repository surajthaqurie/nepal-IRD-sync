import * as path from 'node:path';
import { CbmsCredentials } from './cbms/cbms.types';

export interface SyncConfig {
  /** Run the background worker in this process. */
  workerEnabled: boolean;
  pollIntervalMs: number;
  concurrency: number;
  /** Total attempts per document before it is marked FAILED (transient errors only; permanent ones fail at once). */
  maxAttempts: number;
  /** Delay after attempt n is backoffBaseMs * 2^(n-1), capped at backoffMaxMs. */
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** How long a credit note waits before re-checking whether its invoice has synced. */
  refInvoiceWaitMs: number;
}

export interface AppConfig {
  port: number;
  /** CBMS host only; /api/bill and /api/billreturn are appended. */
  cbmsBaseUrl: string;
  /** The taxpayer's IRD login. Every document is posted with it. */
  credentials: CbmsCredentials;
  connectTimeoutMs: number;
  responseTimeoutMs: number;
  /** A document sent later than this after it was approved is reported with isrealtime=false. */
  realtimeWindowMs: number;
  /** Folder for the sync log file (sync-logs.json). */
  dataDir: string;
  sync: SyncConfig;
}

type Env = Record<string, string | undefined>;

/**
 * Builds and validates config from an env object (process.env by default). Throws one error listing every
 * missing or invalid required setting. Call dotenv before this in entry points.
 */
export function loadConfig(source: Env = process.env): AppConfig {
  const env = (name: string): string | undefined => source[name]?.trim() || undefined;
  const num = (fallback: number, name: string): number => {
    const raw = env(name);
    const value = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const bool = (fallback: boolean, name: string): boolean => {
    const raw = env(name)?.toLowerCase();
    if (raw === undefined) return fallback;
    return ['1', 'true', 'yes', 'on'].includes(raw);
  };

  const cfg: AppConfig = {
    port: num(3000, 'PORT'),
    cbmsBaseUrl: (env('IRD_CBMS_BASE_URL') ?? 'https://cbapi.ird.gov.np').replace(/\/+$/, ''),
    credentials: {
      username: env('IRD_USERNAME') ?? '',
      password: env('IRD_PASSWORD') ?? '',
      seller_pan: env('IRD_SELLER_PAN') ?? '',
    },
    connectTimeoutMs: num(5_000, 'IRD_CONNECT_TIMEOUT_MS'),
    responseTimeoutMs: num(25_000, 'IRD_RESPONSE_TIMEOUT_MS'),
    realtimeWindowMs: num(5 * 60 * 1000, 'IRD_REALTIME_WINDOW_MS'),
    dataDir: path.resolve(env('IRD_DATA_DIR') ?? 'data'),
    sync: {
      workerEnabled: bool(true, 'IRD_SYNC_WORKER_ENABLED'),
      pollIntervalMs: num(2_000, 'IRD_SYNC_POLL_INTERVAL_MS'),
      concurrency: num(3, 'IRD_SYNC_CONCURRENCY'),
      maxAttempts: num(12, 'IRD_SYNC_MAX_ATTEMPTS'),
      backoffBaseMs: num(60_000, 'IRD_SYNC_BACKOFF_BASE_MS'),
      backoffMaxMs: num(6 * 60 * 60 * 1000, 'IRD_SYNC_BACKOFF_MAX_MS'),
      refInvoiceWaitMs: num(15_000, 'IRD_SYNC_REF_INVOICE_WAIT_MS'),
    },
  };

  const problems: string[] = [];
  if (!/^https?:\/\//i.test(cfg.cbmsBaseUrl)) problems.push(`IRD_CBMS_BASE_URL must start with http:// or https:// (got "${cfg.cbmsBaseUrl}")`);
  if (!cfg.credentials.username) problems.push('IRD_USERNAME is required (your IRD taxpayer login)');
  if (!cfg.credentials.password) problems.push('IRD_PASSWORD is required');
  if (!/^\d{9}$/.test(cfg.credentials.seller_pan)) problems.push('IRD_SELLER_PAN must be your 9-digit PAN/VAT number');
  if (problems.length) {
    throw new Error(`Invalid configuration (see .env.sample):\n  - ${problems.join('\n  - ')}`);
  }
  return cfg;
}

/** Non-fatal problems worth printing at startup. */
export function configWarnings(cfg: AppConfig): string[] {
  const warnings: string[] = [];
  if (cfg.cbmsBaseUrl.startsWith('http://')) {
    warnings.push(`CBMS base URL is plain HTTP (${cfg.cbmsBaseUrl}); the IRD password is sent unencrypted.`);
  }
  return warnings;
}
