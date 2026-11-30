/**
 * Runs the app against the local fake CBMS, so you can develop with no IRD account or network access.
 *
 *   npm run dev:offline
 *
 * Uses a separate data folder (data/offline) so offline experiments never mix with real sync logs.
 */
import { startFakeCbms } from './fake-cbms';

async function main(): Promise<void> {
  const fake = await startFakeCbms({ port: Number(process.env.FAKE_CBMS_PORT ?? 4010) });
  console.log(`[offline] fake IRD CBMS on ${fake.url}`);

  // dotenv never overrides variables that are already set, so these win over .env.
  process.env.IRD_CBMS_BASE_URL = fake.url;
  process.env.IRD_DATA_DIR = process.env.OFFLINE_DATA_DIR ?? 'data/offline';
  process.env.IRD_USERNAME = 'Test_CBMS';
  process.env.IRD_PASSWORD = 'test@321';
  process.env.IRD_SELLER_PAN = '999999999';

  await import('../src/index');
}

void main();
