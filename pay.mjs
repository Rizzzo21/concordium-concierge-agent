// DAiL Concierge — identity-gated CCD payment on Concordium testnet.
//
// WHAT THIS IS (and is not) — read before judging it:
//   * A PLAIN CCD TransferWithMemo on @concordium/web-sdk 9.2.0 (the repo's pinned SDK).
//     It is a payment. It is NOT escrow, NOT x402, NOT PLT, NOT a sponsored transaction.
//     The buyer pays its own fee.
//   * The BUYER IS A SECOND ACCOUNT CONTROLLED BY THE BUILDER (a fresh seed, a fresh
//     headless testnet identity, a fresh credential, faucet-funded). It is not an
//     independent third party. The demo shows the mechanism, not a real counterparty.
//   * THE BADGE GATE + REFUSAL IS THE VERIFICATION. Before anything is sent, the script
//     resolves the Concierge badge (official MCP check-badge + on-chain CIS-8004 agentOf on
//     <12802,0>), reads the on-chain owner, and pays ONLY if the intended payee is that
//     owner and the badge is Active. Otherwise it refuses, writes a refusal record and
//     sends nothing. The gate is re-run immediately before the transfer is signed.
//     Fail closed: if the on-chain state cannot be read, it refuses.
//
// Pipeline (resumable, buyer state kept OUTSIDE the repo):
//   gate -> buyer seed -> headless ID issuance -> credential deployment -> faucet funding
//   -> gate again -> TransferWithMemo(order id) -> wait for finalization -> evidence file.
// The refusal path exits at the first gate: no buyer seed, identity or funds are touched.
//
// Env:
//   PAYEE              intended payee (default: owner in evidence/results.public.json)
//   PAY_AMOUNT_CCD     amount in CCD, decimals allowed (default 1)
//   ORDER_ID           default ord-concierge-<date>-<random>; [A-Za-z0-9._-], <= 100 chars
//   PAY_DEMO_REFUSAL=1 or --refuse-demo: gate a deliberately wrong payee; sends nothing
//   BUYER_SEED_FILE    default ~/.config/concordium-concierge/buyer-seed (mode 0600)
//   BUYER_STATE_FILE   default ~/.config/concordium-concierge/buyer-state.json (mode 0600;
//                      holds the buyer's identity object + credential id — never commit)
//
// Exit codes: 0 paid; 2 refused by the gate; 3 sent but not confirmed finalized; 1 other error.
//
// Memo: the order id is written as a CBOR text string (the convention wallets and
// concordium-client use for memos), inside a TransferWithMemo (type 22).
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import * as sdk from '@concordium/web-sdk';
import * as dapp from '@concordium/rust-bindings/dapp';
import { SEED_FILE as CONCIERGE_SEED_FILE } from './config.mjs';

const WP = 'https://wallet-proxy.testnet.concordium.com';
const GRPC = 'https://grpc.testnet.concordium.com';
const REDIRECT = 'https://wallet.testnet.concordium.com/callback';
const MCP = 'https://agent-registry-mcp.concordium.com/v1';
const EXPLORER = (h) => `https://ccdexplorer.io/testnet/transaction/${h}`;
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- inputs ----------
const PUBLIC = new URL('./evidence/results.public.json', import.meta.url);
const EV = JSON.parse(readFileSync(PUBLIC, 'utf8'));
for (const k of ['address', 'badge', 'tokenId', 'tokenIdHex', 'contract']) if (!EV[k]) throw new Error(`evidence/results.public.json lacks ${k}`);
const CONTRACT = { index: BigInt(EV.contract.index), subindex: BigInt(EV.contract.subindex) };
const CDS = readFileSync(new URL('./cds-schema.hex', import.meta.url), 'utf8').trim();

const DEMO = process.env.PAY_DEMO_REFUSAL === '1' || process.argv.includes('--refuse-demo');
const ORDER_ID = process.env.ORDER_ID ?? `ord-concierge-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(4).toString('hex')}`;
if (!/^[A-Za-z0-9._-]{1,100}$/.test(ORDER_ID)) { console.error('ORDER_ID must match [A-Za-z0-9._-]{1,100}'); process.exit(1); }

const AMOUNT_STR = (process.env.PAY_AMOUNT_CCD ?? '1').trim();
function parseMicro(s) {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new Error(`PAY_AMOUNT_CCD "${s}" is not a positive decimal with at most 6 decimals`);
  const micro = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
  if (micro <= 0n) throw new Error('PAY_AMOUNT_CCD must be > 0');
  return micro;
}
let AMOUNT_MICRO;
try { AMOUNT_MICRO = parseMicro(AMOUNT_STR); } catch (e) { console.error(e.message); process.exit(1); }

const BUYER_SEED_FILE = process.env.BUYER_SEED_FILE ?? resolve(homedir(), '.config', 'concordium-concierge', 'buyer-seed');
const BUYER_STATE_FILE = process.env.BUYER_STATE_FILE ?? resolve(homedir(), '.config', 'concordium-concierge', 'buyer-state.json');

const EVIDENCE_DIR = new URL('./evidence/', import.meta.url);
const PAID_FILE = new URL(`./payment-${ORDER_ID}.json`, EVIDENCE_DIR);
const REFUSED_FILE = new URL(`./payment-${ORDER_ID}-refused.json`, EVIDENCE_DIR);
// Idempotency: never pay the same order twice.
if (existsSync(PAID_FILE)) { console.error(`order ${ORDER_ID} already has a payment record (${PAID_FILE.pathname}); refusing to pay it twice. Use a new ORDER_ID.`); process.exit(1); }

// Demo payee: the buyer's address if its state exists (read-only), else an explicit non-address placeholder.
function demoPayee() {
  try { const b = JSON.parse(readFileSync(BUYER_STATE_FILE, 'utf8')); if (b.address) return b.address; } catch { /* no buyer yet */ }
  return 'demo-wrong-payee-not-a-real-address';
}
const PAYEE = DEMO ? demoPayee() : (process.env.PAYEE ?? EV.address).trim();

const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
const shutdown = () => client.shutdown().catch(() => {});

// ---------- helpers ----------
function uleb(n) { const out = []; let v = BigInt(n); while (true) { const b = Number(v & 0x7fn); v >>= 7n; if (v !== 0n) out.push(b | 0x80); else { out.push(b); break; } } return Buffer.from(out); }
const B58A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58encode(buf) { let n = 0n; for (const x of buf) n = (n << 8n) | BigInt(x); let out = ''; while (n > 0n) { out = B58A[Number(n % 58n)] + out; n /= 58n; } for (const x of buf) { if (x === 0) out = '1' + out; else break; } return out; }
function b58check(payload) { const c = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4); return b58encode(Buffer.concat([payload, c])); }
async function rpc(f, tries = 6) { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= tries - 1) throw new Error(e.message + ' (retries exhausted)'); await sleep(3000); } } }
const serRecv = (fn, json) => Buffer.from(dapp.serializeReceiveContractParameters(JSON.stringify(json), CDS, 'CIS-8004', fn, 0, true), 'hex');
const deRecvRet = (fn, bytes) => JSON.parse(dapp.deserializeReceiveReturnValue(Buffer.from(sdk.ReturnValue.toBuffer(bytes)).toString('hex'), CDS, 'CIS-8004', fn, 0, true));
// CBOR text string (major type 3), enough for order ids (<= 100 bytes).
function cborText(s) {
  const b = Buffer.from(s, 'utf8');
  if (b.length < 24) return Buffer.concat([Buffer.from([0x60 + b.length]), b]);
  if (b.length < 256) return Buffer.concat([Buffer.from([0x78, b.length]), b]);
  throw new Error('memo too long');
}
const exactArrayBuffer = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); // Buffer may be a view into a pool

// ---------- the gate ----------
// Returns { passed, reason, onChainOwner, statusActive, mcpValid, details }. Never throws: any failure to
// establish the facts is a refusal (fail closed).
async function runGate(payee) {
  const g = { passed: false, reason: null, onChainOwner: null, statusActive: null, mcpBadgeValid: null, mcpIssues: null, badgeRederived: null };
  try {
    // (a) local: the badge in the evidence file must be the one derived from registry + token.
    const rebuilt = b58check(Buffer.concat([Buffer.from([2]), uleb(EV.contract.index), uleb(EV.contract.subindex), Buffer.from(EV.tokenIdHex, 'hex')]));
    g.badgeRederived = rebuilt === EV.badge;
    if (!g.badgeRederived) { g.reason = 'badge in evidence does not re-derive from registry + token id'; return g; }

    // (b) official MCP check-badge.
    const cb = await rpc(async () => { const r = await fetch(`${MCP}/check-badge/${EV.badge}?network=testnet`, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('MCP HTTP ' + r.status); return r.json(); });
    g.mcpBadgeValid = cb?.badge_valid === true;
    g.mcpIssues = cb?.issues ?? null;

    // (c) on-chain cross-check: CIS-8004 agentOf on <12802,0>.
    const res = await rpc(() => client.invokeContract({ contract: CONTRACT, method: sdk.ReceiveName.fromString('CIS-8004.agentOf'), parameter: sdk.Parameter.fromBuffer(serRecv('agentOf', EV.tokenIdHex)) }));
    if (res.tag !== 'success') { g.reason = 'on-chain agentOf invoke rejected; cannot establish the owner'; return g; }
    const st = deRecvRet('agentOf', res.returnValue)?.Some?.[0];
    g.onChainOwner = st?.owner_account ?? null;
    g.statusActive = JSON.stringify(st?.status ?? '').includes('Active');

    if (!g.onChainOwner) { g.reason = 'badge has no on-chain agent / owner'; return g; }
    if (!g.mcpBadgeValid) { g.reason = `MCP check-badge says badge_valid=${cb?.badge_valid} issues=${JSON.stringify(g.mcpIssues)}`; return g; }
    if (!g.statusActive) { g.reason = 'badge is not Active on-chain'; return g; }
    if (cb?.checks?.status_active === false) { g.reason = 'MCP check-badge reports status not active'; return g; }
    if (payee !== g.onChainOwner) { g.reason = 'intended payee is NOT the on-chain owner of the badge'; return g; }
    g.passed = true;
    return g;
  } catch (e) {
    g.reason = 'could not verify the badge (fail closed): ' + String(e.message).slice(0, 200);
    return g;
  }
}

function refuse(g, payee, stage) {
  const rec = {
    orderId: ORDER_ID,
    refused: true,
    nothingSent: true,
    demo: DEMO,
    attemptedPayee: payee,
    onChainOwner: g.onChainOwner,
    badge: EV.badge,
    tokenId: EV.tokenId,
    registry: `<${EV.contract.index},${EV.contract.subindex}>`,
    reason: g.reason,
    gate: { mcpBadgeValid: g.mcpBadgeValid, statusActive: g.statusActive, badgeRederived: g.badgeRederived },
    refusedAtStage: stage,
    timestamp: new Date().toISOString(),
    note: 'The payment was gated on the badge check; the gate refused and NO transaction was sent. This is a payment gate, not escrow.',
  };
  mkdirSync(dirname(REFUSED_FILE.pathname), { recursive: true });
  writeFileSync(REFUSED_FILE, JSON.stringify(rec, null, 2) + '\n');
  console.error('\n=== PAYMENT REFUSED ===');
  console.error('order id        :', ORDER_ID);
  console.error('attempted payee :', payee);
  console.error('on-chain owner  :', g.onChainOwner ?? '(unknown)');
  console.error('reason          :', g.reason);
  console.error('NOTHING WAS SENT. Refusal record:', REFUSED_FILE.pathname);
  shutdown();
  process.exit(2);
}

// ================= STEP 1: gate (before any buyer material is touched) =================
log(`order ${ORDER_ID} | amount ${AMOUNT_STR} CCD | payee ${PAYEE}${DEMO ? '  [REFUSAL DEMO: deliberately wrong payee]' : ''}`);
log('gate: resolving badge', EV.badge, '(MCP check-badge + on-chain agentOf on <' + EV.contract.index + ',' + EV.contract.subindex + '>)');
const gate1 = await runGate(PAYEE);
log('gate:', JSON.stringify({ passed: gate1.passed, onChainOwner: gate1.onChainOwner, statusActive: gate1.statusActive, mcpBadgeValid: gate1.mcpBadgeValid }));
if (!gate1.passed) refuse(gate1, PAYEE, 'pre-flight');
if (DEMO) { // a demo run must never pay, even if the "wrong" payee turned out to equal the owner
  console.error('refusal demo requested but the gate passed (demo payee equals the owner?) — not paying in demo mode.');
  shutdown(); process.exit(1);
}
try { sdk.AccountAddress.fromBase58(PAYEE); } catch { console.error('PAYEE is not a valid account address'); shutdown(); process.exit(1); }
log('gate PASSED: payee is the on-chain owner and the badge is Active + valid');

// ================= STEP 2: buyer account (builder-controlled, outside the repo) =================
const same = (a, b) => resolve(a) === resolve(b);
if (same(BUYER_SEED_FILE, CONCIERGE_SEED_FILE)) throw new Error('BUYER_SEED_FILE must differ from the Concierge seed file');
function loadSeed() {
  if (existsSync(BUYER_SEED_FILE)) {
    if (statSync(BUYER_SEED_FILE).mode & 0o077) log('WARNING: buyer seed file is group/world-accessible; chmod 600 it');
    return readFileSync(BUYER_SEED_FILE, 'utf8').trim();
  }
  const seed = Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString('hex');
  mkdirSync(dirname(BUYER_SEED_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(BUYER_SEED_FILE, seed + '\n', { mode: 0o600 });
  log('fresh BUYER seed generated at', BUYER_SEED_FILE, '(outside the repo; never commit or share it)');
  return seed;
}
const SEED = loadSeed();
if (existsSync(CONCIERGE_SEED_FILE) && readFileSync(CONCIERGE_SEED_FILE, 'utf8').trim() === SEED) throw new Error('buyer seed equals the Concierge seed — the buyer must be a separate account');

const B = existsSync(BUYER_STATE_FILE) ? JSON.parse(readFileSync(BUYER_STATE_FILE, 'utf8')) : {};
const save = () => { mkdirSync(dirname(BUYER_STATE_FILE), { recursive: true, mode: 0o700 }); writeFileSync(BUYER_STATE_FILE, JSON.stringify(B, null, 1), { mode: 0o600 }); };

async function finalize(hash, label) {
  const h = typeof hash === 'string' ? sdk.TransactionHash.fromHexString(hash) : hash;
  for (let i = 0; i < 25; i++) {
    const s = await client.waitForTransactionFinalization(h, 15000).catch((e) => { if (i === 24) throw e; return null; });
    if (s) { log(label, 'finalized'); return JSON.stringify(s, (_k, v) => typeof v === 'bigint' ? String(v) : v); }
  }
  throw new Error(label + ' not finalized');
}
async function balance() {
  const info = await client.getAccountInfo(sdk.AccountAddress.fromBase58(B.address)).catch(() => null);
  if (!info) return 0n;
  const micro = info.accountAmount ?? info.accountBalance?.microCcdAmount ?? info.balance?.balance?.microCcdAmount ?? 0n;
  if (typeof micro === 'bigint') return micro;
  const s = String(micro);
  if (s.includes('.')) { const [i, f = ''] = s.split('.'); return BigInt(i || '0') * 1000000n + BigInt((f + '000000').slice(0, 6)); }
  return BigInt(s);
}
async function fundUntilReady(needMicro) {
  for (let tries = 0; (await balance()) < needMicro && tries < 5; tries++) {
    const r = await fetch(`${WP}/v0/testnetGTUDrop/${B.address}`, { method: 'PUT', signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!j.submissionId) { log('drop response unexpected:', JSON.stringify(j).slice(0, 200)); break; }
    B.drops = [...(B.drops ?? []), j.submissionId]; save();
    log('GTU drop sent', j.submissionId);
    await finalize(j.submissionId, 'drop' + B.drops.length).catch(() => null);
  }
  const bal = await balance();
  log('buyer balance CCD:', Number(bal) / 1e6);
  if (bal < needMicro) throw new Error('buyer balance too low after faucet attempts');
}

const wallet = sdk.ConcordiumHdWallet.fromHex(SEED, 'Testnet');
const signingKey = wallet.getAccountSigningKey(0, 0, 0).toString('hex');

// ---- headless ID issuance (same pipeline as register.mjs) ----
if (!B.idObject) {
  const provs = await (await fetch(WP + '/v1/ip_info')).json();
  const p0 = provs.find((x) => x.ipInfo?.ipIdentity === 0);
  const gp = await client.getCryptographicParameters();
  const ars = []; for await (const a of client.getAnonymityRevokers()) ars.push(a);
  const arsInfos = Object.fromEntries(ars.map((a) => [String(a.arIdentity), a]));
  const idReq = sdk.createIdentityRequest({ ipInfo: p0.ipInfo, globalContext: gp, arsInfos, arThreshold: ars.length, seed: SEED, net: 'Testnet', identityIndex: 0 });
  let url = p0.metadata.issuanceStart + '?' + new URLSearchParams({ scope: 'identity', response_type: 'code', redirect_uri: REDIRECT, state: JSON.stringify({ idObjectRequest: idReq }) });
  let verifierPage = null;
  for (let hop = 0; hop < 6 && !verifierPage; hop++) {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (r.status === 200) { verifierPage = url; break; }
    const loc = r.headers.get('location') ?? '';
    if (loc) url = loc.startsWith('http') ? loc : new URL(loc, url).toString(); else break;
  }
  if (!verifierPage) throw new Error('no verifier page');
  const page = await (await fetch(verifierPage)).text();
  const fields = {};
  for (const m of page.matchAll(/<input[^>]*>/gi)) {
    const name = /name="([^"]+)"/.exec(m[0])?.[1];
    const value = /value="([^"]*)"/.exec(m[0])?.[1] ?? '';
    if (name && !['fail', 'submit', 'expiry'].includes(name)) fields[name] = value;
  }
  fields.expiry = '2030-12';
  const postUrl = new URL(/action="([^"]+)"/.exec(page)[1], verifierPage).toString();
  const post = await fetch(postUrl, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(), signal: AbortSignal.timeout(30000) });
  let codeUri = null; let next = post.headers.get('location');
  for (let hop = 0; hop < 6 && !codeUri; hop++) {
    if (!next) break;
    const m = decodeURIComponent(next).match(/code_uri=(https?:\/\/[^\s&#]+)/);
    if (m) { codeUri = m[1]; break; }
    const r2 = await fetch(next.startsWith('http') ? next : new URL(next, postUrl), { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    next = r2.headers.get('location');
  }
  if (!codeUri) throw new Error('no code_uri after form POST');
  for (let i = 0; i < 10; i++) {
    const s = await (await fetch(codeUri, { signal: AbortSignal.timeout(15000) })).json().catch(() => ({ status: 'pending' }));
    if (s.status === 'done') { B.idObject = s.token.identityObject; break; }
    await sleep(3000);
  }
  if (!B.idObject) throw new Error('identity object not issued in time');
  save(); log('buyer ID issued (idObject v' + B.idObject.v + ')');
}

// ---- credential deployment ----
if (!B.credTx) {
  const provs = await (await fetch(WP + '/v1/ip_info')).json();
  const p0 = provs.find((x) => x.ipInfo?.ipIdentity === 0);
  const gp = await client.getCryptographicParameters();
  const ars = []; for await (const a of client.getAnonymityRevokers()) ars.push(a);
  const arsInfos = Object.fromEntries(ars.map((a) => [String(a.arIdentity), a]));
  const expiry = sdk.TransactionExpiry.fromDate(new Date(Date.now() + 60 * 60 * 1000));
  const cdt = sdk.createCredentialTransaction({ ipInfo: { ...p0.ipInfo, ipRealName: p0.ipInfo.ipDescription?.name ?? 'Concordium testnet identity provider' }, globalContext: gp, arsInfos, idObject: B.idObject.value ?? B.idObject, revealedAttributes: [], credNumber: 0, seedAsHex: SEED, net: 'Testnet', identityIndex: 0 }, expiry);
  const sig = await sdk.signCredentialTransaction(cdt, signingKey);
  const payload = sdk.serializeCredentialDeploymentPayload([sig], cdt);
  B.credId = cdt.unsignedCdi.values?.credId ?? cdt.unsignedCdi.credId;
  B.address = sdk.AccountAddress.toBase58(sdk.getAccountAddress(B.credId));
  save(); log('buyer account (pre-computed from credId):', B.address);
  B.credTx = sdk.TransactionHash.toHexString(await client.sendCredentialDeploymentTransaction(payload, expiry));
  save(); log('buyer credential deployment sent', B.credTx);
  await finalize(B.credTx, 'buyer-cred');
}
if (!B.address) throw new Error('buyer state has a credTx but no address; inspect ' + BUYER_STATE_FILE + ' (deliberately not auto-derived here)');
if (B.address === PAYEE) throw new Error('buyer account equals the payee — refusing a self-payment');

// ---- faucet funding: amount + generous fee headroom ----
await fundUntilReady(AMOUNT_MICRO + 2_000_000n);

// ================= STEP 3: gate again, immediately before sending =================
log('gate: re-checking immediately before the transfer');
const gate2 = await runGate(PAYEE);
if (!gate2.passed) refuse(gate2, PAYEE, 'pre-send');
log('gate PASSED again');

// ================= STEP 4: the payment =================
const signer = sdk.buildBasicAccountSigner(signingKey);
const buyerAddr = sdk.AccountAddress.fromBase58(B.address);
const nfo = await client.getNextAccountNonce(buyerAddr);
const tx = {
  type: sdk.AccountTransactionType.TransferWithMemo,
  header: { expiry: sdk.TransactionExpiry.fromDate(new Date(Date.now() + 10 * 60 * 1000)), nonce: nfo.seqNumber ?? nfo.nonce, sender: buyerAddr },
  payload: { amount: sdk.CcdAmount.fromMicroCcd(AMOUNT_MICRO), toAddress: sdk.AccountAddress.fromBase58(PAYEE), memo: new sdk.DataBlob(exactArrayBuffer(cborText(ORDER_ID))) },
};
const txHash = sdk.TransactionHash.toHexString(await client.sendAccountTransaction(tx, await sdk.signTransaction(tx, signer)));
log('TransferWithMemo sent', txHash);
let summaryJson;
try { summaryJson = await finalize(txHash, 'payment'); }
catch (e) {
  console.error(`payment ${txHash} was sent but finalization was not confirmed (${e.message}). Check ${EXPLORER(txHash)} — NO evidence file written.`);
  shutdown(); process.exit(3);
}
const failed = summaryJson.match(/"transactionType":"failed".*?"rejectReason":\{"tag":"(\w+)"/);
if (failed) { console.error(`payment ${txHash} finalized but REJECTED on-chain: ${failed[1]} — no evidence file written. ${EXPLORER(txHash)}`); shutdown(); process.exit(1); }
const payeeSeen = summaryJson.includes(PAYEE);
if (!payeeSeen) log('WARNING: payee address not found in the finalized summary JSON; verify on the explorer:', EXPLORER(txHash));

const ev = {
  orderId: ORDER_ID,
  amountCcd: AMOUNT_STR,
  amountMicroCcd: AMOUNT_MICRO.toString(),
  payee: PAYEE,
  buyer: B.address,
  buyerNote: 'The buyer is a second account controlled by the builder, not an independent third party.',
  badge: EV.badge,
  tokenId: EV.tokenId,
  registry: `<${EV.contract.index},${EV.contract.subindex}>`,
  onChainOwnerAtPayment: gate2.onChainOwner,
  txType: 'TransferWithMemo (plain CCD transfer on @concordium/web-sdk 9.2.0; memo = order id, CBOR text)',
  txHash,
  explorer: EXPLORER(txHash),
  finalized: true,
  payeeSeenInFinalizedSummary: payeeSeen,
  timestamp: new Date().toISOString(),
  gate: 'This payment was gated on the badge check: MCP check-badge valid, on-chain agentOf status Active, and the payee equals the on-chain owner of the badge — checked before buyer setup and again immediately before sending.',
  note: 'A payment, not escrow. Not x402, not PLT, not sponsored: the buyer paid its own fee.',
};
mkdirSync(dirname(PAID_FILE.pathname), { recursive: true });
writeFileSync(PAID_FILE, JSON.stringify(ev, null, 2) + '\n');
console.log('\n=== PAYMENT FINALIZED ===');
console.log('order id :', ORDER_ID);
console.log('amount   :', AMOUNT_STR, 'CCD  ->', PAYEE);
console.log('tx hash  :', txHash);
console.log('explorer :', EXPLORER(txHash));
console.log('evidence :', PAID_FILE.pathname);
shutdown();
