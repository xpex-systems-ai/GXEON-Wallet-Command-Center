import { describe, expect, it } from 'vitest';
import { FirestoreAgentEconomyStore } from '../../src/agent-economy/store.js';
import { isTreasuryChallengeTimestampValid } from '../../src/agent-economy/x402/treasuryVerifier.js';

const reservation = (hash: string) => ({
  challenge_hash: hash,
  signature_digest: 'b'.repeat(64),
  treasury_address: '0x0000000000000000000000000000000000000001',
  chain_id: 8453,
  state: 'PENDING' as const,
  created_at: new Date().toISOString(),
});

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

describe.skipIf(!emulatorAvailable)('Firestore Emulator Treasury integration', () => {
  const store = new FirestoreAgentEconomyStore();

  it('rejects expired and future-dated challenges before persistence verification', () => {
    const now = Date.now();
    expect(isTreasuryChallengeTimestampValid(new Date(now - 5 * 60 * 1000).toISOString(), now)).toBe(false);
    expect(isTreasuryChallengeTimestampValid(new Date(now + 1000).toISOString(), now)).toBe(false);
  });

  it('persists a reservation and permits identical interrupted retry', async () => {
    const record = reservation('1'.repeat(64));
    expect(await store.reserveTreasuryChallenge(record)).toBe('RESERVED');
    expect(await store.reserveTreasuryChallenge(record)).toBe('RETRY');
  });

  it('allows exactly one reservation winner across concurrent clients', async () => {
    const record = reservation('2'.repeat(64));
    const results = await Promise.all(Array.from({ length: 24 }, () =>
      new FirestoreAgentEconomyStore().reserveTreasuryChallenge(record)
    ));
    expect(results.filter((value) => value === 'RESERVED')).toHaveLength(1);
    expect(results.filter((value) => value === 'RETRY')).toHaveLength(23);
  });

  it('rejects signature changes and permanently rejects verified challenges', async () => {
    const record = reservation('3'.repeat(64));
    expect(await store.reserveTreasuryChallenge(record)).toBe('RESERVED');
    expect(await store.reserveTreasuryChallenge({ ...record, signature_digest: 'c'.repeat(64) })).toBe('CONFLICT');
    await store.markTreasuryChallengeVerified(record.challenge_hash, new Date().toISOString());
    expect(await store.reserveTreasuryChallenge(record)).toBe('ALREADY_VERIFIED');
  });

  it('fails closed when completing a reservation that does not exist', async () => {
    await expect(store.markTreasuryChallengeVerified('f'.repeat(64), new Date().toISOString()))
      .rejects.toThrow('Treasury challenge reservation missing');
  });
});
