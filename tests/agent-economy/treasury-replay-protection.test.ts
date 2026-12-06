import { describe, expect, it } from 'vitest';
import { MemoryAgentEconomyStore } from '../../src/agent-economy/store.js';
import { isTreasuryChallengeTimestampValid } from '../../src/agent-economy/x402/treasuryVerifier.js';

const reservation = (overrides: Record<string, unknown> = {}) => ({
  challenge_hash: 'a'.repeat(64),
  signature_digest: 'b'.repeat(64),
  treasury_address: '0x0000000000000000000000000000000000000001',
  chain_id: 8453,
  state: 'PENDING' as const,
  created_at: new Date().toISOString(),
  ...overrides,
});

describe('Treasury challenge replay reservations', () => {
  it('rejects expired and future-dated challenge timestamps', () => {
    const now = Date.now();
    expect(isTreasuryChallengeTimestampValid(new Date(now - 5 * 60 * 1000).toISOString(), now)).toBe(false);
    expect(isTreasuryChallengeTimestampValid(new Date(now + 1000).toISOString(), now)).toBe(false);
  });

  it('accepts a challenge timestamp inside the five-minute validity window', () => {
    const now = Date.now();
    expect(isTreasuryChallengeTimestampValid(new Date(now - 60_000).toISOString(), now)).toBe(true);
  });

  it('reserves a challenge once and permits an identical retry after interruption', async () => {
    const store = new MemoryAgentEconomyStore();
    expect(await store.reserveTreasuryChallenge(reservation())).toBe('RESERVED');
    expect(await store.reserveTreasuryChallenge(reservation())).toBe('RETRY');
  });

  it('rejects a different signature digest for the same challenge', async () => {
    const store = new MemoryAgentEconomyStore();
    await store.reserveTreasuryChallenge(reservation());
    expect(await store.reserveTreasuryChallenge(reservation({ signature_digest: 'c'.repeat(64) }))).toBe('CONFLICT');
  });

  it('allows only one winner under concurrent reservations', async () => {
    const store = new MemoryAgentEconomyStore();
    const results = await Promise.all(Array.from({ length: 32 }, () => store.reserveTreasuryChallenge(reservation())));
    expect(results.filter((result) => result === 'RESERVED')).toHaveLength(1);
    expect(results.filter((result) => result === 'RETRY')).toHaveLength(31);
  });

  it('marks a reservation verified and makes the transition idempotent', async () => {
    const store = new MemoryAgentEconomyStore();
    await store.reserveTreasuryChallenge(reservation());
    await store.markTreasuryChallengeVerified('a'.repeat(64), new Date().toISOString());
    await expect(store.markTreasuryChallengeVerified('a'.repeat(64), new Date().toISOString())).resolves.toBeUndefined();
  });

  it('rejects a replay after the reservation is VERIFIED', async () => {
    const store = new MemoryAgentEconomyStore();
    await store.reserveTreasuryChallenge(reservation());
    await store.markTreasuryChallengeVerified('a'.repeat(64), new Date().toISOString());
    expect(await store.reserveTreasuryChallenge(reservation())).toBe('ALREADY_VERIFIED');
  });

  it('fails closed when attempting to complete a reservation that was never persisted', async () => {
    const store = new MemoryAgentEconomyStore();
    await expect(store.markTreasuryChallengeVerified('f'.repeat(64), new Date().toISOString())).rejects.toThrow('Treasury challenge reservation missing');
  });

  it('does not allow another wallet or chain to reuse the same challenge hash', async () => {
    const store = new MemoryAgentEconomyStore();
    await store.reserveTreasuryChallenge(reservation());
    expect(await store.reserveTreasuryChallenge(reservation({ treasury_address: '0x0000000000000000000000000000000000000002' }))).toBe('CONFLICT');
    expect(await store.reserveTreasuryChallenge(reservation({ chain_id: 1 }))).toBe('CONFLICT');
  });
});
