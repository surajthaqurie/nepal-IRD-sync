import * as path from 'node:path';
import { CbmsClient } from './cbms/cbms.client';
import { AppConfig } from './config';
import { JsonCollection } from './storage/json-collection';
import { JsonSyncLogRepository } from './sync/sync-log.repository';
import { SyncService } from './sync/sync.service';
import { SyncLog } from './sync/sync.types';
import { Clock, SyncWorker } from './sync/sync.worker';

export interface Container {
  config: AppConfig;
  client: CbmsClient;
  syncLogs: JsonSyncLogRepository;
  worker: SyncWorker;
  sync: SyncService;
}

export interface ContainerOverrides {
  clock?: Clock;
  /** Silence per-request CBMS logs (tests). */
  quiet?: boolean;
}

/** Wires every service from config. Nothing is created at import time, so tests can build isolated instances. */
export function createContainer(config: AppConfig, overrides: ContainerOverrides = {}): Container {
  const clock = overrides.clock ?? (() => new Date());
  const client = new CbmsClient({
    baseUrl: config.cbmsBaseUrl,
    connectTimeoutMs: config.connectTimeoutMs,
    responseTimeoutMs: config.responseTimeoutMs,
    log: !overrides.quiet,
  });
  const syncLogs = new JsonSyncLogRepository(new JsonCollection<SyncLog>(path.join(config.dataDir, 'sync-logs.json')));

  const { workerEnabled: _workerEnabled, ...syncOptions } = config.sync;
  const worker = new SyncWorker(syncLogs, client, config.credentials, { ...syncOptions, realtimeWindowMs: config.realtimeWindowMs }, clock);
  const sync = new SyncService(syncLogs, worker, { credentials: config.credentials, realtimeWindowMs: config.realtimeWindowMs }, clock);

  return { config, client, syncLogs, worker, sync };
}
