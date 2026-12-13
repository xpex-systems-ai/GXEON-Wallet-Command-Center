import { createHash } from 'node:crypto';

// Mission 012B laboratory contract. Not wired to settlement or legacy lookup.
// Identity is not payment proof; verify the token event and transfer independently.
function chainId(value: string): string {
  if (!/^[1-9][0-9]{0,77}$/.test(value) || BigInt(value).toString() !== value || BigInt(value) >= (1n << 256n)) {
    throw new Error('INVALID_CHAIN_ID');
  }
  return value;
}

function hex(value: string, bytes: number): string {
  if (value.length !== 2 + 2 * bytes || !/^0x/i.test(value) || /[^0-9a-f]/i.test(value.slice(2))) {
    throw new Error('INVALID_HEX_IDENTITY');
  }
  return value.toLowerCase();
}

function digest(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join(':')).digest('hex');
}

export interface AuthorizationDomainV2 {
  chainId: string;
  asset: string;
  payer: string;
  nonce: string;
}

export function authorizationIdentityV2(input: AuthorizationDomainV2): string {
  return digest(['gxeon-auth-v2', chainId(input.chainId), hex(input.asset, 20),
    hex(input.payer, 20), hex(input.nonce, 32)]);
}

export interface TransferEventIdentityV2 {
  chainId: string;
  txHash: string;
  logIndex: number;
}

export function transferEventIdentityV2(input: TransferEventIdentityV2): string {
  if (!Number.isSafeInteger(input.logIndex) || input.logIndex < 0) {
    throw new Error('INVALID_LOG_INDEX');
  }
  return digest(['gxeon-transfer-v2', chainId(input.chainId), hex(input.txHash, 32),
    String(input.logIndex)]);
}
