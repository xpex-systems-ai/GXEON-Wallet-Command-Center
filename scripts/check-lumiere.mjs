// Operator check for the public GXEON JSON Validate route. Node 20+.
// No wallet, buyer signature, facilitator credentials or seller funding.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const origin = 'https://gxeon-wallet-command-center.vercel.app';
const path = '/x402/json-validate';
const url = origin + path;
const lumiere = 'https://lumierepaycheck.org/v1/';
const query = '?url=' + encodeURIComponent(url);
const local = JSON.parse(readFileSync(new URL('../public/.well-known/paycheck.json', import.meta.url), 'utf8'));
const update = process.argv.includes('--refresh');
assert.ok(process.argv.slice(2).every(arg => arg === '--refresh'));
const jsonPost = value => ({
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
});

async function request(target, options = {}, expected = 200) {
  const response = await fetch(target, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  const name = new URL(target).pathname;
  console.log('GXEON HTTP', name, response.status);
  assert.ok(expected === 200 ? response.ok : response.status === expected, name + ' status ' + response.status);
  return response;
}
async function read(target, options) {
  return (await request(target, options)).json();
}
const pick = (data, fields) => Object.fromEntries(fields.filter(k => k in data).map(k => [k, data[k]]));
const declaration = await read(origin + '/.well-known/paycheck.json');
assert.deepEqual(declaration, local);
for (const suffix of ['/.well-known/x402', '/.well-known/x402.json']) {
  assert.deepEqual((await read(origin + suffix)).resources, [url]);
}
const methods = (await read(origin + '/v1/payment-methods')).paymentMethods;
const rail = methods.find(m => m.rail === 'x402');
assert.equal(rail.enabled, true);
assert.deepEqual(rail.gateways, { gxeon_json_validate_v1: path });
const offers = (await read(origin + '/v1/offers')).canonicalOffers.filter(o => o.paymentRail === 'x402');
assert.equal(offers.length, 1);
assert.equal(offers[0].endpoint, path);
assert.equal(offers[0].unitPriceUsdc, 0.01);
assert.equal(offers[0].status, 'ACTIVE');
const quote = await request(url, jsonPost(declaration.requests[path].body), 402);
const challenge = JSON.parse(Buffer.from(quote.headers.get('payment-required'), 'base64').toString());
assert.deepEqual(challenge, await quote.json());
assert.equal(challenge.x402Version, 2);
assert.equal(challenge.resource.url, url);
assert.deepEqual(challenge.extensions.bazaar.info.input.body, declaration.requests[path].body);
assert.equal(challenge.accepts.length, 1);
const terms = challenge.accepts[0];
assert.equal(terms.scheme, 'exact');
assert.equal(terms.amount, '10000');
assert.equal(terms.network, 'eip155:8453');
assert.equal(terms.asset.toLowerCase(), '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
assert.equal(terms.payTo.toLowerCase(), local.payTo[0].toLowerCase());
const retired = await request(origin + '/x402/csv-audit', jsonPost({ csv: 'a,b' }), 410);
assert.equal(retired.headers.has('payment-required'), false);
console.log('GXEON unsigned checks passed. No payment made.');
if (update) {
  // Explicit one-off free seller refresh. Never sign, pay, or retry the POST.
  const response = await read(lumiere + 'declaration', jsonPost({ url }));
  console.log('LUMIERE declaration', JSON.stringify(pick(response, ['ok','declared','tests','testRequests','knownAnswers','queued','retestQueued','status'])));
}
const score = await read(lumiere + 'score' + query);
console.log('LUMIERE score', JSON.stringify(pick(score, ['score','grade','verdict','delivery','probes','uptimePct','paidTested','valuesChecked'])));
const status = await read(lumiere + 'dispute' + query);
console.log('LUMIERE retest', JSON.stringify(pick(status, ['request','pending','done','lastPaidTest','blocked'])));
const receipts = await read(lumiere + 'test-receipts' + query);
console.log('LUMIERE receipts in response', (receipts.receipts ?? receipts).length ?? 'unknown');
