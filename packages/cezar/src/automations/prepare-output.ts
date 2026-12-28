import { CredentialPublication, REDACTED } from '../core/secret-redaction.ts';

const TOKEN_CHARACTER = /[A-Za-z0-9+/_=-]/;
const DEFAULT_WINDOW = 64 * 1024;

/** Redact before applying the output cap. Keep enough lookahead for a split known secret and
 * cut between token-shaped words so pattern matching also sees complete tokens. */
export class PrepareOutputRedactor {
  private readonly credentials: CredentialPublication;
  private readonly lookahead: number;
  private pending = '';
  private droppingToken = false;

  constructor(values: readonly string[], private readonly window = DEFAULT_WINDOW) {
    this.credentials = new CredentialPublication(values);
    this.lookahead = Math.max(512, ...values.map(value => value.length * 6));
  }

  append(chunk: string): string {
    if (this.droppingToken) {
      const end = chunk.search(/[^A-Za-z0-9+/_=-]/);
      if (end < 0) return '';
      this.droppingToken = false;
      chunk = chunk.slice(end);
    }
    this.pending += chunk;
    const target = this.pending.length - this.lookahead;
    if (target <= this.window) return '';

    let cut = target;
    while (cut > 0 && TOKEN_CHARACTER.test(this.pending[cut - 1]!)) cut--;
    const safe = this.consume(cut);
    if (this.pending.length <= this.window + this.lookahead) return safe;

    // A single enormous token can have no safe boundary inside the window.
    // Mask it whole, including any continuation in later chunks.
    const end = this.pending.search(/[^A-Za-z0-9+/_=-]/);
    this.consume(end < 0 ? this.pending.length : end);
    this.droppingToken = end < 0;
    return safe + REDACTED;
  }

  finish(): string {
    const safe = this.credentials.redactText(this.pending);
    this.pending = '';
    return safe;
  }

  private consume(cut: number): string {
    let safe = '';
    let copied = 0;
    const text = this.pending;
    for (const { start, end } of this.credentials.spans(text)) {
      if (start >= cut) break;
      safe += text.slice(copied, start) + REDACTED;
      copied = end;
      cut = Math.max(cut, end);
    }
    this.pending = text.slice(cut);
    return safe + text.slice(copied, cut);
  }
}
