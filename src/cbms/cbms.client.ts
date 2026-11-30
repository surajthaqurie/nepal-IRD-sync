import * as http from 'node:http';
import * as https from 'node:https';
import { CBMS } from './cbms.constants';
import type { CbmsAttemptPhase, CbmsPayload, CbmsTransportResult } from './cbms.types';

export interface CbmsClientOptions {
  baseUrl: string;
  connectTimeoutMs: number;
  responseTimeoutMs: number;
  /** Set to false to silence per-request logs (tests). */
  log?: boolean;
}

type SendResult = { status: number; body: string } | { error: Error; connected: boolean };

/**
 * One call = one HTTP attempt to CBMS. It never throws: every failure is returned with a `phase`, so callers can
 * tell "IRD unreachable (firewall / IP whitelisting)" from "IRD slow" from "IRD rejected the bill".
 * Retry policy belongs to the caller (see SyncWorker).
 */
export class CbmsClient {
  constructor(private readonly options: CbmsClientOptions) {}

  url(path: string): string {
    return `${this.options.baseUrl.replace(/\/+$/, '')}${path}`;
  }

  async post(path: string, payload: CbmsPayload): Promise<CbmsTransportResult> {
    const url = this.url(path);
    const startedAt = Date.now();
    const result = await this.send(url, JSON.stringify(payload));
    const durationMs = Date.now() - startedAt;

    if ('error' in result) {
      const errorCode = (result.error as NodeJS.ErrnoException).code ?? null;
      const phase = transportPhase(errorCode, result.connected);
      this.log('warn', `POST ${url} failed -> phase=${phase} errorCode=${errorCode ?? '-'} durationMs=${durationMs}: ${result.error.message}`);
      return { httpStatus: 0, responseCode: null, responseBody: result.error.message, phase, durationMs, errorCode };
    }

    const responseCode = parseResponseCode(result.body, result.status);
    const phase: CbmsAttemptPhase = responseCode !== null ? 'cbms' : 'http';
    this.log('log', `POST ${url} -> http=${result.status} code=${responseCode ?? '-'} durationMs=${durationMs}`);
    return { httpStatus: result.status, responseCode, responseBody: truncate(result.body), phase, durationMs, errorCode: null };
  }

  private log(level: 'log' | 'warn', message: string): void {
    if (this.options.log !== false) console[level](`[CBMS] ${message}`);
  }

  private send(url: string, body: string): Promise<SendResult> {
    const { connectTimeoutMs, responseTimeoutMs } = this.options;

    return new Promise((resolve) => {
      let connected = false;
      let settled = false;
      let connectTimer: NodeJS.Timeout | undefined;
      let responseTimer: NodeJS.Timeout | undefined;

      const finish = (value: SendResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        clearTimeout(responseTimer);
        resolve(value);
      };

      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch (error) {
        finish({ error: error as Error, connected: false });
        return;
      }

      const transport = parsed.protocol === 'https:' ? https : http;
      const req = transport.request(
        parsed,
        {
          method: 'POST',
          agent: false, // fresh socket per attempt so the connect timer always applies
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => finish({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', (error) => finish({ error, connected }));
        },
      );

      const abort = (code: string, message: string) => {
        const error = new Error(message) as NodeJS.ErrnoException;
        error.code = code;
        req.destroy(error);
      };

      req.on('socket', (socket) => {
        const onConnected = () => {
          connected = true;
          clearTimeout(connectTimer);
          responseTimer = setTimeout(
            () => abort(CBMS.RESPONSE_TIMEOUT_ERROR_CODE, `CBMS accepted the connection but did not answer within ${responseTimeoutMs}ms`),
            responseTimeoutMs,
          );
        };
        if (!socket.connecting) {
          onConnected();
          return;
        }
        connectTimer = setTimeout(
          () => abort(CBMS.CONNECT_TIMEOUT_ERROR_CODE, `TCP connect to ${parsed.host} timed out after ${connectTimeoutMs}ms`),
          connectTimeoutMs,
        );
        socket.once('connect', onConnected);
      });

      req.on('error', (error) => finish({ error, connected }));
      req.end(body);
    });
  }
}

function transportPhase(errorCode: string | null, connected: boolean): CbmsAttemptPhase {
  if (errorCode === CBMS.CONNECT_TIMEOUT_ERROR_CODE) return 'connect';
  if (errorCode === CBMS.RESPONSE_TIMEOUT_ERROR_CODE) return 'response';
  if (errorCode === 'ETIMEDOUT' || errorCode === 'ECONNABORTED') return connected ? 'response' : 'connect';
  return 'network';
}

/** CBMS answers with a bare numeric body (e.g. `200`) or, occasionally, an object carrying it. Non-2xx has no IRD code. */
export function parseResponseCode(body: string, httpStatus: number): number | null {
  if (httpStatus < 200 || httpStatus >= 300) return null;
  const text = body.trim().replace(/^"(.*)"$/, '$1');
  if (/^\d+$/.test(text)) return Number(text);

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data === 'number') return data;
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const candidate = record.code ?? record.responseCode ?? record.status ?? record.Code;
    if (typeof candidate === 'number') return candidate;
    if (typeof candidate === 'string' && /^\d+$/.test(candidate)) return Number(candidate);
  }
  return null;
}

function truncate(value: string): string {
  return value.length > CBMS.RESPONSE_BODY_MAX_LENGTH ? value.slice(0, CBMS.RESPONSE_BODY_MAX_LENGTH) : value;
}
