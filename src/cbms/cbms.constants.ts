import { CbmsDocumentType } from './cbms.types';

export const CBMS = Object.freeze({
  PATH: Object.freeze({
    [CbmsDocumentType.INVOICE]: '/api/bill',
    [CbmsDocumentType.CREDIT_NOTE]: '/api/billreturn',
  }),
  /** The request or endpoint is wrong; retrying cannot help. */
  TERMINAL_HTTP_STATUSES: Object.freeze([400, 404, 405, 415]),
  BS_DATE_FORMAT: 'YYYY.MM.DD',
  CLIENT_TIMEZONE: 'Asia/Kathmandu',
  VAT_RATE: 0.13,
  /** Stored/echoed response bodies are capped so a misbehaving proxy cannot flood logs. */
  RESPONSE_BODY_MAX_LENGTH: 2000,
  CONNECT_TIMEOUT_ERROR_CODE: 'ECONNECT_TIMEOUT',
  RESPONSE_TIMEOUT_ERROR_CODE: 'ERESPONSE_TIMEOUT',
});

/** Human-readable text for each documented CBMS code, per endpoint (101 differs on purpose). */
export const CBMS_CODE_DESCRIPTION: Readonly<Record<CbmsDocumentType, Readonly<Record<number, string>>>> = Object.freeze({
  [CbmsDocumentType.INVOICE]: Object.freeze({
    200: 'Bill saved on IRD CBMS.',
    100: 'Credentials do not match.',
    101: 'Bill already exists on IRD CBMS.',
    102: 'IRD CBMS raised an exception while saving the bill.',
    103: 'IRD CBMS raised an unknown exception.',
    104: 'Submitted bill data is invalid (model validation failed).',
  }),
  [CbmsDocumentType.CREDIT_NOTE]: Object.freeze({
    200: 'Credit note saved on IRD CBMS.',
    100: 'Credentials do not match.',
    101: 'Referenced bill does not exist on IRD CBMS.',
    102: 'IRD CBMS raised an exception while saving the credit note.',
    103: 'IRD CBMS raised an unknown exception.',
    104: 'Submitted credit note data is invalid (model validation failed).',
    105: 'Referenced bill does not exist on IRD CBMS (sales return).',
  }),
});
