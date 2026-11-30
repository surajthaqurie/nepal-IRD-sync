import { CBMS, CBMS_CODE_DESCRIPTION } from './cbms.constants';
import { CbmsDocumentType, CbmsInterpretation, CbmsResponseCode, CbmsTransportResult } from './cbms.types';

/**
 * Turns one CBMS attempt into an outcome. The rules:
 *   200                            -> SYNCED
 *   101 on /api/bill               -> ALREADY_EXISTS (success: the bill is already on CBMS)
 *   101 or 105 on /api/billreturn  -> REF_BILL_MISSING (post the referenced invoice first; retryable)
 *   100, 104                       -> REJECTED (permanent: fix credentials or payload)
 *   102, 103, unknown codes        -> RETRYABLE_ERROR
 *   connect/response timeout, network error, 5xx -> RETRYABLE_ERROR
 *   400/404/405/415 with no code   -> MISCONFIGURED (permanent: wrong URL or request format)
 */
export function interpretCbmsResult(documentType: CbmsDocumentType, result: CbmsTransportResult): CbmsInterpretation {
  const code = result.responseCode;

  if (code !== null) {
    const description = CBMS_CODE_DESCRIPTION[documentType][code] ?? `Unrecognized IRD CBMS response code ${code}.`;

    if (code === CbmsResponseCode.SUCCESS) return ok('SYNCED', description);

    if (documentType === CbmsDocumentType.INVOICE && code === CbmsResponseCode.BILL_ALREADY_EXISTS) {
      return ok('ALREADY_EXISTS', description);
    }
    if (
      documentType === CbmsDocumentType.CREDIT_NOTE &&
      (code === CbmsResponseCode.BILL_ALREADY_EXISTS || code === CbmsResponseCode.REF_BILL_NOT_FOUND)
    ) {
      return fail('REF_BILL_MISSING', true, `${description} Post the referenced invoice first, then retry this credit note. (code ${code})`);
    }

    const permanent = code === CbmsResponseCode.INVALID_CREDENTIALS || code === CbmsResponseCode.INVALID_MODEL;
    return fail(permanent ? 'REJECTED' : 'RETRYABLE_ERROR', !permanent, `IRD CBMS rejected the document: ${description} (code ${code}).`);
  }

  switch (result.phase) {
    case 'connect':
      return fail(
        'RETRYABLE_ERROR',
        true,
        'IRD CBMS did not accept a TCP connection in time; check egress firewall, IP whitelisting or IRD availability.',
      );
    case 'response':
      return fail('RETRYABLE_ERROR', true, 'IRD CBMS accepted the connection but did not answer in time.');
    case 'http':
      if ((CBMS.TERMINAL_HTTP_STATUSES as readonly number[]).includes(result.httpStatus)) {
        return fail('MISCONFIGURED', false, `IRD CBMS answered HTTP ${result.httpStatus}; the request or endpoint configuration is wrong.`);
      }
      return fail('RETRYABLE_ERROR', true, `IRD CBMS answered HTTP ${result.httpStatus} without a response code.`);
    default:
      return fail('RETRYABLE_ERROR', true, `IRD CBMS could not be reached (${result.errorCode ?? 'network error'}).`);
  }
}

const ok = (outcome: CbmsInterpretation['outcome'], message: string): CbmsInterpretation => ({ outcome, success: true, retryable: false, message });
const fail = (outcome: CbmsInterpretation['outcome'], retryable: boolean, message: string): CbmsInterpretation => ({
  outcome,
  success: false,
  retryable,
  message,
});
