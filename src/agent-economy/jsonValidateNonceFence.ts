import type { X402ExecutionStore } from './jsonValidatePostgres.js';
import type { X402PaymentIntent } from './x402/types.js';

type NonceStore = Pick<X402ExecutionStore, 'getX402PaymentIntent' | 'reserveX402PaymentIntent'>;
const PREFIX = 'json_validate_postgres_v1:';

// All currently deployed x402 services share the legacy atomic nonce index.
// Reserve a domain marker there before the PostgreSQL reservation. Old handlers
// see a mismatching request hash, so they cannot settle or deliver this nonce.
// Financial records, transaction binding and receipt writes remain PostgreSQL-only.
export function createJsonValidateFencedStore(postgres: X402ExecutionStore, globalNonce: NonceStore): X402ExecutionStore {
  function conflict(record: X402PaymentIntent): X402PaymentIntent {
    return { ...record, requestHash: 'LEGACY_OR_CONFLICTING_NONCE', txHash: undefined };
  }
  return {
    async getX402PaymentIntent(id) {
      const global = await globalNonce.getX402PaymentIntent(id);
      const local = await postgres.getX402PaymentIntent(id);
      if (local) {
        if (!global || global.txHash || global.requestHash !== PREFIX + local.requestHash) {
          throw new Error('JSON_VALIDATE_GLOBAL_NONCE_INCONSISTENT');
        }
        return local;
      }
      if (!global) return null;
      if (global.txHash || !global.requestHash.startsWith(PREFIX)) return conflict(global);
      // An interruption between global and PostgreSQL reservations is retryable.
      // reserveX402PaymentIntent must confirm the exact marker before settlement.
      return null;
    },
    async reserveX402PaymentIntent(intent) {
      const marker = PREFIX + intent.requestHash;
      const global = await globalNonce.reserveX402PaymentIntent({
        id: intent.id, requestHash: marker, firstBlock: intent.firstBlock,
      });
      if (global.record.id !== intent.id || global.record.requestHash !== marker || global.record.txHash) {
        return { created: false, record: conflict(global.record) };
      }
      return postgres.reserveX402PaymentIntent({ ...intent, firstBlock: global.record.firstBlock });
    },
    setX402PaymentTransaction: postgres.setX402PaymentTransaction.bind(postgres),
    getX402Settlement: postgres.getX402Settlement.bind(postgres),
    commitX402Delivery: postgres.commitX402Delivery.bind(postgres),
    getX402Receipt: postgres.getX402Receipt.bind(postgres),
    getJobResult: postgres.getJobResult.bind(postgres),
    recordSecurityEvent: postgres.recordSecurityEvent.bind(postgres),
  };
}
