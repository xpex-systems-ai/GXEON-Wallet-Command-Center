/**
 * GXEON Native x402 Protocol Specification & Domain Types
 * Strict compliance with canonical x402 v2 standard for machine-to-machine micropayments.
 */

export interface X402AcceptOption {
  scheme: 'exact';
  network: string; // e.g. "eip155:8453" (Base Mainnet)
  asset: string; // Token contract address (USDC)
  amount: string; // Atomic units (6 decimals for USDC, e.g. "10000" = 0.01 USDC)
  payTo: string; // GXEON Recipient Address
  maxTimeoutSeconds: number;
  extra?: {
    name?: string;
    version?: string;
    assetTransferMethod?: 'eip3009' | 'transfer';
  };
}

export interface X402Resource {
  url: string;
  description?: string;
  mimeType?: string;
  serviceName?: string;
  tags?: string[];
}

export interface X402Challenge {
  x402Version: 2;
  status: 402;
  title: string;
  error: string;
  resource: X402Resource;
  extensions?: Record<string, unknown>;
  serviceId: string;
  accepts: X402AcceptOption[];
}

export interface Eip3009Authorization {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
}

export interface X402PaymentPayload {
  x402Version: 2;
  resource?: X402Resource;
  extensions?: Record<string, unknown>;
  accepted: {
    scheme: 'exact';
    network: string;
    amount: string;
    asset: string;
    payTo: string;
    maxTimeoutSeconds: number;
    extra?: {
      name?: string;
      version?: string;
      assetTransferMethod?: 'eip3009' | 'transfer';
    };
  };
  payload: { signature: string; authorization: Eip3009Authorization };
}

/** Everything that must match for a payment authorization to be the same payment. */
export interface X402PaymentIdentity {
  protocol: 'x402';
  x402Version: 2;
  scheme: 'exact';
  /** CAIP-2 chain, e.g. eip155:8453 */
  network: string;
  /** Token contract, lower-case. */
  asset: string;
  payer: string;
  payee: string;
  /** EIP-3009 authorization nonce. */
  nonce: string;
  serviceId: string;
  amountAtomic: string;
  resourceUrl: string;
  /** Canonical hash of the service ID and request body. */
  requestHash: string;
  validAfter: string;
  validBefore: string;
}

/**
 * Durable payment intent lifecycle. The record is reserved BEFORE any facilitator call.
 *
 * RESERVED  -> VERIFYING -> VERIFIED -> SETTLING -> SETTLED
 * Any state before SETTLING can fall to FAILED. SETTLING means a facilitator settle call may have
 * broadcast a transfer: from there the intent is only ever recovered from chain data, never settled again.
 */
export type X402PaymentIntentState =
  | 'RESERVED'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'SETTLING'
  | 'SETTLED'
  | 'FAILED';

export interface X402PaymentIntent {
  /** sha256(payer:nonce): one intent per authorization, whatever else changes. */
  id: string;
  /** Hash of the canonical request (service + body). */
  requestHash: string;
  /** sha256 of the canonical X402PaymentIdentity. */
  identityHash: string;
  identity: X402PaymentIdentity;
  state: X402PaymentIntentState;
  /** Optimistic-concurrency counter, incremented by every update. */
  version: number;
  /** Lower bound for chain log recovery, captured before any facilitator call. */
  firstBlock: string;
  txHash?: string;
  /** Lease end while a VERIFYING step is in flight (ISO). */
  leaseExpiresAt?: string;
  settleStartedAt?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface X402SettlementVerification {
  settlementId: string;
  txHash: `0x${string}`;
  blockNumber: number;
}

export type X402SettlementState =
  | 'DETECTED'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'CLAIMED'
  | 'EXECUTING'
  | 'DELIVERED'
  | 'FAILED'
  | 'REFUNDED';

export interface X402SettlementRecord {
  txHash: string;
  settlementId: string;
  network: string;
  payer: string;
  recipient: string;
  asset: string;
  amountAtomic: string;
  amountUsdc: number;
  serviceId: string;
  quantity: number;
  state: X402SettlementState;
  claimedAt: string;
  blockNumber?: number;
  jobId?: string;
  receiptId?: string;
  updatedAt?: string;
}

export interface X402Receipt {
  receiptId: string;
  seller: 'GXEON';
  buyer: string;
  serviceId: string;
  quantity: number;
  paymentRail: 'x402';
  currency: 'USDC';
  amountAtomic: string;
  amountUsdc: string; // Formatted USDC e.g. "0.010000"
  network: string;
  settlementId: string;
  txHash: string;
  blockNumber: string | number;
  jobId: string;
  resultHash: string;
  evidenceHash: string;
  createdAt: string;
}

export interface MachineRevenueRecord {
  revenueId: string;
  rail: 'x402';
  asset: 'USDC';
  network: string;
  txHash: string;
  serviceId: string;
  buyer: string;
  amountAtomic: string;
  amountUsdc: number;
  status: 'SETTLED';
  verifiedAt: string;
  jobId?: string;
  receiptId?: string;
}

export interface MachineCustomerRecord {
  machineCustomerId: string;
  payerAddress: string;
  firstPurchaseAt: string;
  lastPurchaseAt: string;
  jobsPurchased: number;
  totalUsdcPaid: number;
  servicesUsed: string[];
}

export interface X402SettlementResponse {
  x402Version: 2;
  status: 'SUCCESS';
  success: true;
  transaction: string;
  network: string;
  payer: string;
  settlementId: string;
  txHash?: string;
  blockNumber?: number | string;
  receiptId: string;
  amountUsdc: string;
  serviceId: string;
  timestamp: string;
}

export type TreasuryStatus = 'TREASURY_VERIFIED' | 'TREASURY_UNVERIFIED';
