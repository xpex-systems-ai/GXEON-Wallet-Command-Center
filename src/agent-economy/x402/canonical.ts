import { createHash } from 'node:crypto';

/**
 * Canonical deterministic JSON serialization used for x402 idempotency identities.
 *
 * Canonicalization choice (an RFC 8785 / JCS-style subset):
 * - object keys are sorted by UTF-16 code unit order, recursively;
 * - array order is preserved;
 * - primitives use the JSON.stringify representation (so numbers follow ECMAScript number-to-string);
 * - no insignificant whitespace;
 * - undefined, functions, symbols, bigint and non-finite numbers are rejected rather than dropped,
 *   because silently dropping a field would let two different requests share one identity.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite number cannot be canonicalized');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(item => canonicalJson(item)).join(',') + ']';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
  }
  throw new Error('Value of type ' + typeof value + ' cannot be canonicalized');
}

export function canonicalHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}
