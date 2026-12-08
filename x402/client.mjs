// x402 BUYER CLIENT for the DAiL Concierge demo — Concordium testnet, native CCD, "exact" scheme.
//
// WHAT THIS IS (and is not):
//   * The BUYER IS A SECOND ACCOUNT CONTROLLED BY THE BUILDER (the Phase B buyer account), not an
//     independent third party. The demo shows the mechanism, not a real counterparty.
//   * The SPONSOR (fee payer) is the Concierge facilitator. The buyer signs a V1 sponsored transfer and
//     never broadcasts; the facilitator verifies, adds its sponsor signature, submits and waits for finalization.
//   * x402 exact scheme, native CCD. Not escrow. Not PLT.
//
// Flow: GET server /fulfil -> 402 -> payee/amount/asset gate -> sign payload -> retry with PAYMENT-SIGNATURE
//       -> server asks facilitator /verify + /settle -> finalized tx -> fulfilment record -> evidence file.
//
// Env:  ORDER_ID (default ord-x402-<date>-<random>; [A-Za-z0-9._-]{1,100})   PAY_AMOUNT_CCD (1)
//       FACILITATOR_URL (http://127.0.0.1:4021)   SERVER_URL (http://127.0.0.1:4022)
//       BUYER_SEED_FILE / BUYER_STATE_FILE / CONCIERGE_SEED_FILE (defaults in common.mjs)
// Modes: (default) live payment.   --refuse-demo  or  PAY_DEMO_REFUSAL=1  -> deliberately wrong payee, sends nothing.
//
// Exit codes: 0 paid; 2 refused (nothing sent); 3 paid but evidence not confirmed; 1 other error.
import { writeFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import * as sdk from '@concordium/web-sdk';
import { x402Client, x402HTTPClient, wrapFetchWithPayment } from '@x402/fetch';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import {
  NETWORK, ASSET, EV, REGISTRY, EVIDENCE_DIR, CONCIERGE_SEED_FILE, BUYER_SEED_FILE, BUYER_STATE_FILE,
  ORDER_RE, readSeed, signingKeyHex, parseMicro, explorerTx, log,
} from './common.mjs';

const DEMO = process.env.PAY_DEMO_REFUSAL === '1' || process.argv.includes('--refuse-demo');
const ORDER_ID = process.env.ORDER_ID ?? `ord-x402-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(4).toString('hex')}`;
if (!ORDER_RE.test(ORDER_ID)) { console.error('ORDER_ID must match [A-Za-z0-9._-]{1,100}'); process.exit(1); }
const AMOUNT_STR = (process.env.PAY_AMOUNT_CCD ?? '1').trim();
let AMOUNT_MICRO;
try { AMOUNT_MICRO = parseMicro(AMOUNT_STR); } catch (e) { console.error(e.message); process.exit(1); }
const FACILITATOR_URL = (process.env.FACILITATOR_URL ?? 'http://127.0.0.1:4021').replace(/\/$/, '');
const SERVER_URL = (process.env.SERVER_URL ?? 'http://127.0.0.1:4022').replace(/\/$/, '');
const PAYEE = EV.address; // the Concierge: the only payee this client will pay
const WRONG_PAYEE = process.env.DEMO_WRONG_PAYEE ?? '4FmiTW2L4RvCsSVTjFAavYvrgnPLGNj43eiwPYmbhNqtAcMbWW'; // valid-format address, never paid

const PAID_FILE = new URL(`./x402-payment-${ORDER_ID}.json`, EVIDENCE_DIR);
const REFUSED_FILE = new URL(`./x402-payment-${ORDER_ID}-refused.json`, EVIDENCE_DIR);
// Idempotency: never pay an order that already has evidence.
if (existsSync(PAID_FILE)) { console.error(`order ${ORDER_ID} already has an x402 payment record (${PAID_FILE.pathname}); refusing to pay it twice. Use a new ORDER_ID.`); process.exit(1); }

// ---- buyer account (builder-controlled; keys read at runtime, never printed) ----
if (resolve(BUYER_SEED_FILE) === resolve(CONCIERGE_SEED_FILE)) throw new Error('BUYER_SEED_FILE must differ from the Concierge seed file');
const buyerSeed = readSeed(BUYER_SEED_FILE, 'Buyer');
if (existsSync(CONCIERGE_SEED_FILE) && readSeed(CONCIERGE_SEED_FILE, 'Concierge') === buyerSeed) throw new Error('buyer seed equals the Concierge seed — the buyer must be a separate account');
const BUYER_ADDRESS = JSON.parse(readFileSync(BUYER_STATE_FILE, 'utf8')).address; // only the public address is taken from the state file
if (!BUYER_ADDRESS) throw new Error(`no buyer address in ${BUYER_STATE_FILE} (run pay.mjs Phase B first)`);
if (BUYER_ADDRESS === PAYEE) throw new Error('buyer account equals the payee — refusing a self-payment');
const clientSigner = { accountAddress: sdk.AccountAddress.fromBase58(BUYER_ADDRESS), signer: sdk.buildBasicAccountSigner(signingKeyHex(buyerSeed)) };

// ---- the gate: only pay the Concierge, only native CCD, only the agreed amount ----
function gateReason(r) {
  if (r.scheme !== 'exact') return `scheme ${r.scheme} is not exact`;
  if (r.network !== NETWORK) return `network ${r.network} is not ${NETWORK}`;
  if (r.asset !== ASSET) return `asset ${r.asset} is not native ${ASSET}`;
  if (r.payTo !== PAYEE) return `payTo ${r.payTo} is NOT the Concierge account (${PAYEE})`;
  if (r.amount !== AMOUNT_MICRO.toString()) return `amount ${r.amount} microCCD differs from the agreed ${AMOUNT_MICRO} microCCD`;
  if (r.extra?.feePayer !== PAYEE) return `feePayer ${r.extra?.feePayer} is not the Concierge facilitator`;
  return null;
}

function buildClient({ withGate }) {
  const c = new x402Client()
    .register(NETWORK, new ExactConcordiumScheme(clientSigner))
    // CCD is not a "default asset" in @x402/core, so it must be allow-listed; capped at exactly the agreed amount.
    .setSpendControls({ allowedAssets: [{ network: NETWORK, asset: ASSET, maxAmountPerPayment: AMOUNT_MICRO.toString() }] });
  if (withGate) c.registerPolicy((_v, reqs) => reqs.filter((r) => gateReason(r) === null));
  return c;
}

const common = () => ({
  orderId: ORDER_ID,
  registry: REGISTRY,
  badge: EV.badge,
  tokenId: EV.tokenId,
  buyer: BUYER_ADDRESS,
  buyerNote: 'The buyer is a second account controlled by the builder, not an independent third party.',
  sponsor: PAYEE,
  sponsorNote: 'The sponsor/fee payer is the Concierge facilitator (the same account that is the payee).',
  timestamp: new Date().toISOString(),
});

function writeEvidence(file, obj) {
  mkdirSync(new URL('.', file).pathname, { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

function refuse(reasons, extra = {}) {
  writeEvidence(REFUSED_FILE, {
    ...common(),
    refused: true,
    nothingSent: true,
    demo: DEMO,
    attemptedPayee: DEMO ? WRONG_PAYEE : null,
    intendedPayee: PAYEE,
    reasons,
    ...extra,
    note: 'x402 exact scheme, native CCD. The payment was refused before settlement; NO transaction was submitted to the network. Not escrow, not PLT.',
  });
  console.error('\n=== PAYMENT REFUSED ===');
  console.error('order id :', ORDER_ID);
  for (const r of reasons) console.error('reason   :', r);
  console.error('NOTHING WAS SENT. Refusal record:', REFUSED_FILE.pathname);
  process.exit(2);
}

// ================= step 1: fetch the 402 requirements =================
const resourceUrl = `${SERVER_URL}/fulfil?order=${encodeURIComponent(ORDER_ID)}`;
log('client', `order ${ORDER_ID} | ${AMOUNT_STR} CCD | buyer ${BUYER_ADDRESS} | payee ${PAYEE}${DEMO ? '  [REFUSAL DEMO]' : ''}`);

// ================= REFUSAL DEMO =================
if (DEMO) {
  const probe = await fetch(resourceUrl);
  if (probe.status !== 402) { console.error(`expected 402 from the server, got ${probe.status}`); process.exit(1); }
  const httpProbe = new x402HTTPClient(buildClient({ withGate: false }));
  const required = httpProbe.getPaymentRequiredResponse((n) => probe.headers.get(n), await probe.json().catch(() => undefined));
  const real = required.accepts[0];
  const reasons = [];

  // Layer 1 — client-side gate against requirements tampered to the wrong payee.
  const tampered = { ...real, payTo: WRONG_PAYEE };
  const g = gateReason(tampered);
  if (g) reasons.push(`client gate: ${g}`);

  // Layer 2 — facilitator verification. Build a signed payload for the WRONG payee (sender-signed, sponsor slot
  // empty: it cannot be broadcast), then ask /verify to check it against the REAL requirements. /settle is never called.
  let verify = null;
  try {
    const payload = await httpProbe.createPaymentPayload({ ...required, accepts: [tampered] });
    const r = await fetch(`${FACILITATOR_URL}/verify`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ x402Version: payload.x402Version, paymentPayload: payload, paymentRequirements: real }),
    });
    verify = await r.json();
  } catch (e) { reasons.push(`could not build/verify the wrong-payee payload (fail closed): ${String(e.message).slice(0, 200)}`); }
  if (verify && verify.isValid === true) {
    console.error('UNEXPECTED: facilitator /verify accepted a wrong-payee payload. NOT settling. Stopping.');
    process.exit(1);
  }
  if (verify) reasons.push(`facilitator /verify: isValid=${verify.isValid} reason=${verify.invalidReason ?? '(none)'}${verify.invalidMessage ? ' — ' + verify.invalidMessage : ''}`);
  refuse(reasons, { facilitatorVerify: verify ? { isValid: verify.isValid, invalidReason: verify.invalidReason ?? null } : null });
}

// ================= LIVE PAYMENT =================
const client = buildClient({ withGate: true });
const httpClient = new x402HTTPClient(client);
const payFetch = wrapFetchWithPayment(fetch, httpClient);

// Preflight (unpaid GET): evaluate the gate on the server's real requirements BEFORE anything is signed.
{
  const probe = await fetch(resourceUrl);
  if (probe.status !== 402) { console.error(`expected 402 from the server, got ${probe.status}: ${(await probe.text()).slice(0, 300)}`); process.exit(1); }
  const required = httpClient.getPaymentRequiredResponse((n) => probe.headers.get(n), await probe.json().catch(() => undefined));
  const reasons = required.accepts.map(gateReason);
  if (reasons.every((r) => r !== null)) refuse(reasons.map((r) => `gate: ${r}`));
}

let res;
try { res = await payFetch(resourceUrl); }
catch (e) {
  // Past the gate, so a failure here may be after signing/submission: do NOT claim nothing was sent.
  console.error('payment attempt failed:', String(e.message).slice(0, 300));
  console.error('Check the facilitator log / explorer before retrying with a NEW ORDER_ID; the tx may or may not have settled.');
  process.exit(1);
}
const body = await res.json().catch(() => ({}));
if (res.status !== 200) {
  console.error(`server answered ${res.status}:`, JSON.stringify(body).slice(0, 400));
  console.error('If a tx hash was logged by the facilitator, check the explorer: it may have settled even though the response failed.');
  process.exit(1);
}

let settle;
try { settle = httpClient.getPaymentSettleResponse((n) => res.headers.get(n)); }
catch (e) { console.error('200 response without a readable PAYMENT-RESPONSE header:', e.message); process.exit(3); }
const txHash = settle.transaction;
if (!settle.success || !txHash) { console.error('settlement not successful:', settle.errorReason); process.exit(3); }
if (body.txHash !== txHash) { console.error(`tx hash mismatch: header ${txHash} vs body ${body.txHash}`); process.exit(3); }
if (settle.network !== NETWORK) { console.error(`settled on unexpected network ${settle.network}`); process.exit(3); }

writeEvidence(PAID_FILE, {
  ...common(),
  amountCcd: AMOUNT_STR,
  amountMicroCcd: AMOUNT_MICRO.toString(),
  payee: PAYEE,
  asset: ASSET,
  tokenIdNote: 'tokenId is the Concierge CIS-8004 badge token; the payment asset is native CCD.',
  network: NETWORK,
  txType: 'x402 exact scheme: V1 sponsored native CCD transfer (buyer-signed, sponsor-signed by the Concierge facilitator)',
  txHash,
  explorer: explorerTx(txHash),
  finalized: true, // facilitator is configured requireFinalization=true and only reports success after finalization
  serverFulfilment: body,
  gate: 'The client paid only after checking that the 402 requirements named the Concierge account as payee and fee payer, native CCD, on testnet, for exactly the agreed amount (a mismatch is refused before anything is signed); the facilitator then verified the payload against the same requirements before sponsoring.',
  note: 'x402 exact scheme, native CCD, sponsored by the Concierge facilitator — not escrow, not PLT',
});
console.log('\n=== X402 PAYMENT SETTLED ===');
console.log('order id :', ORDER_ID);
console.log('amount   :', AMOUNT_STR, 'CCD  ->', PAYEE);
console.log('tx hash  :', txHash);
console.log('explorer :', explorerTx(txHash));
console.log('evidence :', PAID_FILE.pathname);
