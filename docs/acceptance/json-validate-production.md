# GXEON · Missão 7.8.27 — Production Acceptance · Evidence First

**Data de verificação:** 2026-12-12 UTC  
**Status:** TECHNICAL_ACCEPTANCE_BLOCKED / COMMERCIAL_NO_GO  
**Escopo:** somente JSON Validate; sem pagamentos, deploy Production, merge ou novos bancos.

## Identidade e baseline
- Repositório: `xpex-systems-ai/GXEON-Wallet-Command-Center`
- Branch: `feat/json-validate-postgres-migration-blueprint`
- PR #110: aberta, **draft**, mergeable=true; HEAD verificado antes deste registro: `a471393877cd92e3834e1996ad099f7d58926a4c`.
- Production `main`/deployment `dpl_6tQwiX6x33axUwDG3H2ZP6SRmsvL`: SHA `822e6d727110d5d06d36cf6bf8e4d5be9b493601` (legacy); NÃO promovida.
- Preview `dpl_ESnztU2Ddd8ztDR14FSHUAJPVSbm`: READY, SHA `a471393877cd92e3834e1996ad099f7d58926a4c`.
- GitHub Actions para o SHA do Preview: `48912411446` (JSON Validate PostgreSQL contract, success) e `48912411462` (GXEON CI, success).

## Evidências verificadas nesta rodada
| ID | Ambiente/componente | Método/resultado | Estado |
| --- | --- | --- | --- |
| 7.8.27-GH-01 | GitHub PR #110 | Metadata PR: aberta, draft, HEAD `a471393`; #112 continua draft, mergeable=false, base antiga `416736d`. | PASS (inspeção) |
| 7.8.27-GH-02 | GitHub Actions | Busca por commit retornou duas workflows `success` nos IDs acima. | PASS |
| 7.8.27-VC-01 | Vercel Preview | API `get_deployment`: READY, commit `a471393`, alvo Preview (target null). | PASS (build/deploy) |
| 7.8.27-VC-02 | Vercel Production | Listagem target=production: SHA antigo `822e6d`, READY. Nenhum release autorizado nesta rodada. | PASS (isolamento) |
| 7.8.27-SB-01 | Supabase Preview `dujwusbdlsszfjbqifzo` | Projeto ACTIVE_HEALTHY, PostgreSQL 17.12; consulta `public.json_validate_runtime_health()`: database=postgresql, schemaVersion=20261211183000, runtimeAvailable=true, reservationAvailable=true, rlsEnabled=true, pilotAmountAtomic=1000. | PASS (contrato SQL) |
| 7.8.27-SB-02 | Supabase Preview | `public.json_validate_pilot_health()`: limite 10, reserved 0, remaining 10. Contagens diretas: receipts=0, settlements=0. | PASS (leitura) |
| 7.8.27-SB-03 | Supabase Preview | Todas as nove tabelas `json_validate` têm RLS ligado; advisor INFO `rls_enabled_no_policy` em nove tabelas. Políticas devem ser avaliadas no modelo de isolamento por RPC, não desabilitar RLS. | PASS (inspeção); revisão de acesso pendente |
| 7.8.27-SB-04 | Supabase Preview | Consulta de privilégios: `service_role` possui EXECUTE nas quatro funções internas (`reserve_payment_intent`, `bind_verified_transaction`, `claim_settlement`, `commit_delivery`) e wrappers públicos de commit/health; sem SECURITY DEFINER nessas assinaturas. | PASS (inspeção) |
| 7.8.27-VC-03 | Vercel env metadata | Preview URL+chave `JSON_VALIDATE_SUPABASE_SECRET_KEY` isoladas em Preview; Production URL presente, **Production secret e `JSON_VALIDATE_PRODUCTION_PROJECT_REF` não encontrados**. `JSON_VALIDATE_CASH_EVIDENCE_TOKEN` ausente. Valores não descriptografados. | BLOCKED |
| 7.8.27-SB-05 | Supabase inventário multi-conta | `json-validate-preview` e `xpex-evidence-portfolio` ativos; `gxeon-prod` encontrado em outra conta, porém INACTIVE e não homologado para este produto. Nenhum projeto identificado/aceito como banco Production de JSON Validate. | BLOCKED |
| 7.8.27-RT-01 | Vercel Preview HTTP | Tentativa de leitura pública do endpoint health por ferramenta web não retornou resposta verificável nesta rodada. Registro histórico anterior de HTTP 200 não substitui novo teste. | NOT_VERIFIED |

**Cuidado com o estado do código:** a PR #112 (`fix/json-validate-preview-delivery-grants`) propõe migration `20261208230000_json_validate_delivery_function_grants.sql` e afirma teste transacional com ROLLBACK. A lista de migrations aplicadas no Preview NÃO inclui essa migration; entretanto a leitura dos grants atuais retornou `service_role=EXECUTE` para as funções relevantes. Isso não comprova a aplicação da PR #112, nem a sua necessidade em outros ambientes. É obrigatório reconciliar **schema/grants declarados em Git vs estado real do banco**, revalidar em teste reproduzível e revisar a PR antes de incorporar qualquer alteração.

## Mapa do fluxo identificado pelo código
- Rewrite `/x402/(.*)` → `/api/x402?path=$1`: `vercel.json`.
- Router e gates Preview/Production: `api/x402.ts`.
- Orquestração x402/entrega: `src/agent-economy/x402/middleware.ts`.
- Persistência PostgreSQL, RPCs e health: `src/agent-economy/jsonValidatePostgres.ts`.
- Fence global contra replay legado: `src/agent-economy/jsonValidateNonceFence.ts` e store legado; **não remover** antes de substituição durável.
- Evidence producer e autenticação: `src/agent-economy/jsonValidateCashFeed.ts`.
- Consumer independente somente leitura: `src/agent-economy/jsonValidateCashConsumer.ts` e `jsonValidateCashVerifier.ts`.
- Preço: `src/agent-economy/x402/pricing.ts`: rota pública legada = 10000 atomic (0,01 USDC), piloto isolado = 1000 atomic (0,001 USDC). **Não mudar preços ou fazer cutover unilateral**.
- Migrações: `supabase/migrations/20261206*json_validate*` e `20261211*json_validate*`.

## Gates da Definition of Done
- **G01 PASS:** baseline e repositório verificados; trabalho de terceiros preservado.
- **G02 PASS:** CI do HEAD inspecionado (antes deste registro).
- **G03 PASS:** Preview READY no SHA inspecionado.
- **G04 PARTIAL:** PostgreSQL RPC/health inspecionado via SQL; HTTP end-to-end não revalidado.
- **G05 BLOCKED:** identidade do banco Production não aceita.
- **G06 BLOCKED:** Production key/ref não configurados; Preview key isolada.
- **G07 BLOCKED:** variáveis de Treasury/PayAI existem, mas prontidão operacional, destinatário e prova de controle não validados.
- **G08 NOT_VERIFIED:** autorização/settlement real simulados, concorrência e recuperação HTTP 503→200 não reexecutados nesta rodada.
- **G09 BLOCKED:** Evidence token ausente e Cash Engine consumidor/aceite independente não verificados.
- **G10 BLOCKED:** nenhum release candidate de Production homologado.
- **G11 BLOCKED:** não houve promoção.
- **G12 BLOCKED:** piloto financeiro sem aprovação.
- **G13 BLOCKED:** nenhum canal comercial confirmado/publicado nesta rodada.

## Segurança, preço e finanças
- Nenhuma alteração de banco, segredo ou runtime nesta rodada.
- Nenhuma assinatura, cobrança, transação, liquidação ou merge iniciados.
- Histórico Lumi Trades: `0xca369e7b83847accb977b5047cfb82ea5f5501e599b1dcf5cd6a0f0c911e250d`, **HISTORICAL_PAYMENT_UNRECONCILED** até recibo autoritativo e conciliação independente.
- Receita conciliada nesta missão: **nenhuma comprovada**.
- Não deduzir receita zero global a partir do banco Preview vazio.
- Preservar `JSON_VALIDATE_POSTGRES_PAYMENT_PILOT=false` até a homologação integral.

## Próximas ações técnicas, em sequência
1. Reconciliar proposta da PR #112 com grants existentes, migrations e testes PostgreSQL sem mudanças destrutivas.
2. Reexecutar testes end-to-end HTTP/health e simulação 503→200 sem fundos; registrar status, SHA e IDs de teste.
3. Validar o banco Production **já existente** com aceite humano inequívoco (não inferir pela nomenclatura de outro projeto), credencial dedicada e scope; sem reutilizar Preview.
4. Configurar e testar o token exclusivo Cash Evidence por ambiente autorizado, com consumidor independente; sem expor valores.
5. Validar identidade Treasury, carteira, facilitador, preço e conciliação; somente então preparar release candidate/revisão de rollback.
6. Manter piloto desligado e não distribuir API paga antes de COMMERCIAL_GO.

**Veredito:** `TECHNICAL_ACCEPTANCE_BLOCKED` — `COMMERCIAL_NO_GO`. Evidências de readiness não equivalem a homologação comercial ou recebimento real.
