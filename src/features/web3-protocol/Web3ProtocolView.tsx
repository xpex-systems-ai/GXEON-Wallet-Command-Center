import React from 'react';
import { BountyItem, TransactionItem, AuditEvent, WalletItem } from '../../types';

type Props = {
  bounties: BountyItem[];
  transactions: TransactionItem[];
  auditEvents: AuditEvent[];
  wallets: WalletItem[];
  onNavigate: (tab: 'earnings' | 'transactions' | 'audit' | 'wallets' | 'revenue-operations' | 'agent-economy') => void;
};

const steps = [
  ['CAPTURE', 'Opportunity Radar', 'earnings'],
  ['VALIDATE', 'Governance & eligibility', 'audit'],
  ['EXECUTE', 'Agent operations', 'agent-economy'],
  ['PROVE', 'Evidence & audit', 'audit'],
  ['SETTLE', 'Cash & reconciliation', 'revenue-operations'],
  ['REGISTER', 'Ledger & transaction history', 'transactions'],
] as const;

export const Web3ProtocolView: React.FC<Props> = ({ bounties, transactions, auditEvents, wallets, onNavigate }) => {
  const submitted = bounties.filter((b) => b.status === 'SUBMITTED').length;
  const paid = bounties.filter((b) => b.status === 'PAID').length;
  const cards = [
    ['Tracked opportunities', bounties.length, 'earnings'],
    ['Submitted / not paid', submitted, 'earnings'],
    ['Verified payout status records', paid, 'earnings'],
    ['Transaction records', transactions.length, 'transactions'],
    ['Audit events', auditEvents.length, 'audit'],
    ['Registered wallets', wallets.length, 'wallets'],
  ] as const;

  return (
    <section className="space-y-6" aria-label="GXEON Opportunity to Cash read-only protocol">
      <header className="rounded-xl border border-cyan-700/50 bg-[#111C30] p-6">
        <p className="text-xs font-mono uppercase tracking-widest text-cyan-300">GXEON // OPPORTUNITY TO CASH</p>
        <h1 className="mt-2 text-2xl font-bold text-white">Web3 Protocol Command Center</h1>
        <p className="mt-2 text-sm text-slate-300">Read-only operator view of existing records. No signing, transfers, automated execution or financial reconciliation is performed here.</p>
        <p className="mt-3 text-xs text-amber-300">Record counts reflect the current loaded session only. A PAID status is not proof of end-to-end Cash Engine reconciliation. Missing integrations remain NOT VERIFIED.</p>
      </header>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map(([label, value, destination]) => (
          <button key={label} onClick={() => onNavigate(destination)} className="rounded-xl border border-[#1E314F] bg-[#111C30] p-5 text-left hover:border-cyan-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
            <div className="text-xs text-slate-400">{label}</div>
            <div className="mt-2 text-3xl font-mono font-semibold text-white">{value}</div>
            <div className="mt-2 text-xs text-cyan-300">Open source module →</div>
          </button>
        ))}
      </div>
      <div className="rounded-xl border border-[#1E314F] bg-[#111C30] p-5">
        <h2 className="text-lg font-semibold text-white">Execution protocol</h2>
        <ol className="mt-4 grid gap-3 md:grid-cols-2">
          {steps.map(([step, title, destination], index) => (
            <li key={step}>
              <button onClick={() => onNavigate(destination)} className="w-full rounded-lg border border-[#1E314F] bg-[#0B1220] p-4 text-left hover:border-cyan-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                <div className="text-xs font-mono text-cyan-300">{String(index + 1).padStart(2, '0')} / {step}</div>
                <div className="mt-1 font-medium text-white">{title}</div>
                <div className="mt-1 text-xs text-amber-300">Integration status: NOT VERIFIED</div>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <p className="text-xs text-slate-400">Security boundary: watch-only web control plane. Cryptographic signing remains isolated from the browser. Submitted work is never counted as paid.</p>
    </section>
  );
};
