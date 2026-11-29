import { useEffect, useMemo, useState } from 'react';

type PaymentRail = {
  rail?: string;
  enabled?: boolean;
  status?: string;
  blocker?: string;
  supportedNetworks?: string[];
  [key: string]: unknown;
};

type Challenge = {
  title?: string;
  error?: string;
  accepts?: Array<{
    scheme?: string;
    network?: string;
    asset?: string;
    amount?: string;
    payTo?: string;
    maxTimeoutSeconds?: number;
  }>;
  [key: string]: unknown;
};

const SAMPLE = JSON.stringify({
  payload: {
    agent: 'GXEON',
    task: 'validate-json',
    active: true,
    version: 1,
  },
}, null, 2);

function shortAddress(value?: string) {
  if (!value || value.length < 14) return value || 'Aguardando cotação';
  return value.slice(0, 8) + '…' + value.slice(-6);
}

function decodeHeader(value: string): Challenge | null {
  try {
    return JSON.parse(atob(value)) as Challenge;
  } catch {
    return null;
  }
}

export function JsonValidateStudio() {
  const [paymentRail, setPaymentRail] = useState<PaymentRail | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [payload, setPayload] = useState(SAMPLE);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/v1/payment-methods', { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error('Não foi possível consultar os meios de pagamento.');
        return response.json();
      })
      .then((data) => {
        if (!active) return;
        const rails = Array.isArray(data.paymentMethods) ? data.paymentMethods : [];
        setPaymentRail(rails.find((item: PaymentRail) => item.rail === 'x402') ?? null);
      })
      .catch(() => {
        if (active) setPaymentRail(null);
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => { active = false; };
  }, []);

  const accept = challenge?.accepts?.[0];
  const isEnabled = paymentRail?.enabled === true;
  const code = useMemo(() => `curl -i -X POST ${window.location.origin}/x402/json-validate \\\n  -H 'Content-Type: application/json' \\\n  --data '${JSON.stringify({ payload: { agent: 'GXEON', active: true } })}'`, []);

  async function requestQuote() {
    setBusy(true);
    setMessage('');
    setChallenge(null);
    try {
      const parsed = JSON.parse(payload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Envie um objeto JSON com o campo payload ou rawJson.');
      }
      const response = await fetch('/x402/json-validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(parsed),
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 402) {
        const encoded = response.headers.get('PAYMENT-REQUIRED');
        const decoded = encoded ? decodeHeader(encoded) : body;
        setChallenge(decoded);
        setMessage('Cotação recebida. Nenhum pagamento foi realizado e nenhum relatório pago foi executado.');
      } else if (response.status === 503) {
        setMessage(`Serviço temporariamente indisponível: ${body.message || body.error || 'verifique a configuração do trilho de pagamento'}`);
      } else if (response.ok) {
        setMessage('A API respondeu com sucesso. Confira o recibo e a resposta abaixo.');
        setChallenge(body);
      } else {
        setMessage(`Resposta HTTP ${response.status}: ${body.message || body.error || 'não foi possível obter a cotação'}`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Falha ao preparar a requisição.');
    } finally {
      setBusy(false);
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#070D18] text-slate-100">
      <header className="border-b border-white/10 bg-[#0B1220]/90">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-400/10 text-lg font-bold text-cyan-300">J</div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-300">XPeX Systems AI · GXEON</p>
              <h1 className="text-xl font-semibold tracking-tight">JSON Validate <span className="text-slate-500">/ Service Console</span></h1>
            </div>
          </div>
          <a href="/market" className="rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-300 transition hover:border-cyan-300/50 hover:text-white">Marketplace GXEON ↗</a>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-7 px-5 py-8">
        <section className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div className="rounded-2xl border border-white/10 bg-gradient-to-br from-[#10243A] to-[#0B1220] p-6">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300">Deterministic API · Agent-to-Agent</p>
            <h2 className="mt-3 max-w-2xl text-3xl font-semibold leading-tight">Validação JSON com pagamento verificável e entrega rastreável.</h2>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300">Um serviço dedicado para agentes e integrações B2B. O motor valida o conteúdo; o trilho x402 negocia USDC na Base; a entrega paga depende de confirmação e recibo.</p>
            <div className="mt-6 flex flex-wrap gap-2">
              <span className="rounded-full border border-cyan-300/30 bg-cyan-300/10 px-3 py-1 text-xs text-cyan-200">JSON Validate v1</span>
              <span className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300">x402 v2</span>
              <span className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300">Base · USDC</span>
              <span className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300">MCP / REST</span>
            </div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#0D1727] p-6">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">Trilho de pagamento</h3>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${loadingStatus ? 'bg-slate-700 text-slate-200' : isEnabled ? 'bg-emerald-400/15 text-emerald-300' : 'bg-amber-400/15 text-amber-200'}`}>
                {loadingStatus ? 'CONSULTANDO' : isEnabled ? 'ATIVO' : 'NÃO CONFIRMADO'}
              </span>
            </div>
            <p className="mt-4 text-3xl font-semibold">0,01 <span className="text-base text-slate-400">USDC / execução</span></p>
            <p className="mt-1 text-xs text-slate-500">Preço de lançamento configurado; a cotação HTTP 402 é a fonte autoritativa da cobrança.</p>
            <div className="mt-5 space-y-3 border-t border-white/10 pt-4 text-sm">
              <div className="flex justify-between gap-3"><span className="text-slate-400">Rede</span><span>Base · eip155:8453</span></div>
              <div className="flex justify-between gap-3"><span className="text-slate-400">Protocolo</span><span>x402 v2 · exact</span></div>
              <div className="flex justify-between gap-3"><span className="text-slate-400">Estado</span><span>{loadingStatus ? 'Verificando…' : paymentRail?.status || (isEnabled ? 'enabled' : 'indisponível')}</span></div>
            </div>
            {!loadingStatus && !isEnabled && (
              <p className="mt-4 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs leading-5 text-amber-100">
                {paymentRail?.blocker || 'O status operacional do pagamento ainda não foi confirmado pela API. A tela não presume recebimento ativo.'}
              </p>
            )}
          </div>
        </section>

        <section className="grid gap-5 lg:grid-cols-[1.35fr_0.85fr]">
          <div className="rounded-2xl border border-white/10 bg-[#0D1727] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><p className="text-xs uppercase tracking-[0.18em] text-cyan-300">API Explorer</p><h3 className="mt-1 text-lg font-semibold">Solicitar cotação x402</h3></div>
              <span className="rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-slate-300">POST /x402/json-validate</span>
            </div>
            <p className="mt-2 text-sm text-slate-400">Edite o corpo JSON e solicite os termos de pagamento. Esta ação solicita apenas a cotação HTTP 402; não assina, não transfere USDC e não executa uma validação paga.</p>
            <textarea value={payload} onChange={(event) => setPayload(event.target.value)} spellCheck={false} className="mt-4 min-h-64 w-full resize-y rounded-xl border border-white/10 bg-[#060B13] p-4 font-mono text-sm leading-6 text-emerald-200 outline-none transition focus:border-cyan-300/50" aria-label="Corpo JSON da requisição" />
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button type="button" onClick={requestQuote} disabled={busy} className="rounded-lg bg-cyan-300 px-4 py-2.5 text-sm font-semibold text-[#06111D] transition hover:bg-cyan-200 disabled:cursor-wait disabled:opacity-60">{busy ? 'Consultando…' : 'Solicitar cotação'}</button>
              <button type="button" onClick={() => { setPayload(SAMPLE); setChallenge(null); setMessage(''); }} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm text-slate-300 hover:border-white/30">Restaurar exemplo</button>
            </div>
            {message && <p className="mt-4 rounded-lg border border-white/10 bg-black/20 p-3 text-sm leading-5 text-slate-200" role="status">{message}</p>}
            {challenge && (
              <div className="mt-4 rounded-xl border border-cyan-300/20 bg-cyan-300/5 p-4">
                <h4 className="font-semibold text-cyan-200">{challenge.title || 'Resposta da API'}</h4>
                {accept && <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                  <div><dt className="text-xs text-slate-500">Valor cotado</dt><dd className="mt-1 font-mono">{Number(accept.amount || 0) / 1_000_000} USDC</dd></div>
                  <div><dt className="text-xs text-slate-500">Rede</dt><dd className="mt-1">{accept.network}</dd></div>
                  <div><dt className="text-xs text-slate-500">Carteira recebedora</dt><dd className="mt-1 font-mono">{shortAddress(accept.payTo)}</dd></div>
                  <div><dt className="text-xs text-slate-500">Ativo USDC</dt><dd className="mt-1 font-mono">{shortAddress(accept.asset)}</dd></div>
                </dl>}
                <pre className="mt-4 max-h-64 overflow-auto rounded-lg bg-[#050A11] p-3 text-xs text-slate-300">{JSON.stringify(challenge, null, 2)}</pre>
              </div>
            )}
          </div>

          <aside className="space-y-5">
            <div className="rounded-2xl border border-white/10 bg-[#0D1727] p-5">
              <p className="text-xs uppercase tracking-[0.18em] text-cyan-300">Ciclo de entrega</p>
              <ol className="mt-4 space-y-4">
                {[
                  ['01', 'Descoberta', 'O agente consulta a oferta e recebe o preço.'],
                  ['02', 'Autorização', 'O comprador assina a autorização x402.'],
                  ['03', 'Liquidação', 'O facilitador submete e a Base confirma a transferência.'],
                  ['04', 'Validação', 'O motor determinístico processa o JSON após pagamento confirmado.'],
                  ['05', 'Recibo', 'A API entrega resultado, PAYMENT-RESPONSE e recibo.'],
                ].map(([number, title, description]) => (
                  <li key={number} className="flex gap-3"><span className="font-mono text-xs text-cyan-300">{number}</span><div><p className="text-sm font-medium">{title}</p><p className="mt-0.5 text-xs leading-5 text-slate-400">{description}</p></div></li>
                ))}
              </ol>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#0D1727] p-5">
              <div className="flex items-center justify-between"><h3 className="font-semibold">Integração rápida</h3><button type="button" onClick={copyCode} className="text-xs text-cyan-300 hover:text-cyan-100">{copied ? 'Copiado' : 'Copiar cURL'}</button></div>
              <pre className="mt-3 overflow-x-auto rounded-lg bg-[#050A11] p-3 text-xs leading-5 text-slate-300">{code}</pre>
              <p className="mt-3 text-xs leading-5 text-slate-500">O exemplo sem PAYMENT-SIGNATURE serve apenas para descobrir a cotação. Para executar, use um cliente x402 compatível e a mesma assinatura na repetição de uma autorização pendente.</p>
            </div>
          </aside>
        </section>

        <footer className="border-t border-white/10 py-5 text-xs leading-5 text-slate-500">
          XPeX Systems AI · GXEON JSON Validate. Esta console não mostra saldo, receita ou histórico de compradores. Esses números só serão exibidos após integração e conciliação verificadas com o ledger oficial.
        </footer>
      </main>
    </div>
  );
}

export default JsonValidateStudio;
