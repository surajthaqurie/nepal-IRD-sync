/** Thrown for bad input to this service; the error middleware turns it into HTTP 400 with every problem listed. */
export class ValidationError extends Error {
  constructor(public readonly details: string[]) {
    super(`Invalid request: ${details.join('; ')}`);
    this.name = 'ValidationError';
  }
}

/** Any other client error with a specific HTTP status (404 not configured, 409 disabled, 503 missing secret...). */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export type Body = Record<string, unknown>;

export class FieldReader {
  readonly errors: string[] = [];

  constructor(private readonly body: Body) {}

  has(field: string): boolean {
    const value = this.body[field];
    return value !== undefined && value !== null && value !== '';
  }

  string(field: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
    const value = this.body[field];
    if (value === undefined || value === null || value === '') {
      if (opts.required) this.errors.push(`${field} is required`);
      return undefined;
    }
    if (typeof value !== 'string' && typeof value !== 'number') {
      this.errors.push(`${field} must be a string`);
      return undefined;
    }
    const text = String(value).trim();
    if (opts.required && !text) {
      this.errors.push(`${field} is required`);
      return undefined;
    }
    if (opts.max && text.length > opts.max) this.errors.push(`${field} must be at most ${opts.max} characters`);
    return text;
  }

  /** Non-negative NPR amount, rounded to 2 decimals. Missing optional amounts default to 0. */
  amount(field: string, opts: { required?: boolean } = {}): number {
    const value = this.body[field];
    if (value === undefined || value === null || value === '') {
      if (opts.required) this.errors.push(`${field} is required`);
      return 0;
    }
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (!Number.isFinite(n)) {
      this.errors.push(`${field} must be a number`);
      return 0;
    }
    if (n < 0) this.errors.push(`${field} must not be negative`);
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  boolean(field: string): boolean | undefined {
    const value = this.body[field];
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    this.errors.push(`${field} must be true or false`);
    return undefined;
  }

  date(field: string): Date | undefined {
    const raw = this.string(field);
    if (raw === undefined) return undefined;
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) {
      this.errors.push(`${field} must be an ISO 8601 date-time`);
      return undefined;
    }
    return date;
  }

  fail(message: string): void {
    this.errors.push(message);
  }

  throwIfInvalid(): void {
    if (this.errors.length) throw new ValidationError(this.errors);
  }
}
