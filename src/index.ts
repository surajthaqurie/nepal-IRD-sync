import 'dotenv/config';
import { createApp } from './app';
import { configWarnings, loadConfig } from './config';
import { createContainer } from './container';

const config = loadConfig();
const container = createContainer(config);
const app = createApp(container);

for (const warning of configWarnings(config)) console.warn(`[config] ${warning}`);

const server = app.listen(config.port, () => {
  const base = `http://localhost:${config.port}`;
  console.log('');
  console.log('  nepal-ird-sync: Nepal IRD CBMS integration');
  console.log(`  Server:      ${base}   (GET /health)`);
  console.log(`  API docs:    ${base}/docs   (OpenAPI: ${base}/openapi.json)`);
  console.log(`  CBMS host:   ${config.cbmsBaseUrl}`);
  console.log(`  Data folder: ${config.dataDir}`);
  console.log(`  Worker:      ${config.sync.workerEnabled ? `on, every ${config.sync.pollIntervalMs}ms, ${config.sync.concurrency} at a time` : 'off'}`);
  console.log('');
  console.log(`  POST ${base}/api/sync/invoices          queue an invoice (?wait=true to wait for the first attempt)`);
  console.log(`  POST ${base}/api/sync/credit-notes      queue a credit note`);
  console.log(`  GET  ${base}/api/sync/logs              list sync logs`);
  console.log('');
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[startup] Port ${config.port} is already in use. Set PORT in .env to a free port.`);
    if (config.port === 5000 && process.platform === 'darwin') {
      console.error('[startup] On macOS, port 5000 is used by AirPlay Receiver (System Settings > General > AirDrop & Handoff).');
    }
  } else {
    console.error('[startup] HTTP server failed to start:', err);
  }
  process.exit(1);
});

if (config.sync.workerEnabled) container.worker.start();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received: finishing in-flight IRD posts...`);
  server.close();
  await container.worker.stop();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
