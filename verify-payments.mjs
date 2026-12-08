// DAiL Concierge — independent check of the two payment transactions. Read-only.
// Usage: node verify-payments.mjs
//
// Reads evidence/payment-ord-concierge-demo-1.json (gated plain transfer) and
// evidence/x402-payment-ord-x402-demo-1.json (x402 sponsored transfer), then checks on-chain that each
// transaction is FINALIZED and SUCCESSFUL with the expected amount, sender (the buyer), receiver (the Concierge)
// and memo. Source: gRPC (GetBlockItemStatus); if gRPC is down or cannot decode the summary, falls back to the
// public wallet-proxy transaction index for the buyer account.
// Prints PASS/FAIL per transaction and exits non-zero on any failure. It does not touch verify.mjs's nine checks.
//
// Memo: the gated payment writes the order id as a CBOR text string (pay.mjs). The x402 client sets no memo, so
// for x402 a memo is only checked if one is present on-chain (it must then decode to the order id).
import { readFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';

const GRPC = 'https://grpc.testnet.concordium.com';
const WP = 'https://wallet-proxy.testnet.concordium.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => JSON.parse(readFileSync(new URL(`./evidence/${f}`, import.meta.url), 'utf8'));

const CASES = [
  { label: 'gated transfer', file: 'payment-ord-concierge-demo-1.json', hash: 'fb59e79e27ee5f90e3e8f8c2986407e98d42b1964075917e777f52b981343c87', memoRequired: true },
  { label: 'x402 sponsored', file: 'x402-payment-ord-x402-demo-1.json', hash: 'a450e2d4164eb34fbafd05314af2dddfe31513ac700377cdecfcbecb436ab3ad', memoRequired: false },
];

async function rpc(f, tries = 4) { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= tries - 1) throw e; await sleep(3000); } } }
const plain = (x) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
const addrOf = (x) => (typeof x === 'string' ? x : x?.address ?? x?.value?.address ?? null);
const microOf = (x) => (x == null ? null : typeof x === 'object' ? String(x.microCcdAmount ?? x.value ?? '') : String(x));

// Memo as written on-chain is a hex-encoded CBOR text string (or a DataBlob). Decode to text when possible.
function decodeMemo(m) {
  if (m == null) return null;
  let hex = typeof m === 'string' ? m : m.memo ?? m.data ?? m.value ?? null;
  if (hex && typeof hex === 'object') hex = hex.data ?? hex.value ?? null;
  if (typeof hex !== 'string') return null;
  if (!/^([0-9a-f]{2})+$/i.test(hex)) return hex; // already text
  const b = Buffer.from(hex, 'hex');
  if (b.length >= 1 && b[0] >= 0x60 && b[0] <= 0x77 && b.length === 1 + (b[0] - 0x60)) return b.subarray(1).toString('utf8');
  if (b.length >= 2 && b[0] === 0x78 && b.length === 2 + b[1]) return b.subarray(2).toString('utf8');
  return b.toString('utf8');
}

// Source 1: gRPC. Returns { source, finalized, success, amount, sender, receiver, memo, block }.
async function viaGrpc(hash, client) {
  const st = await rpc(() => client.getBlockItemStatus(sdk.TransactionHash.fromHexString(hash)));
  const s = plain(st);
  if (s.status !== 'finalized') return { source: 'gRPC', finalized: false, note: `status=${s.status}` };
  const sum = s.outcome?.summary;
  if (!sum || sum.type !== 'accountTransaction') throw new Error('unexpected summary shape: ' + JSON.stringify(sum ?? s).slice(0, 120));
  const t = sum.transfer;
  return {
    source: 'gRPC GetBlockItemStatus', finalized: true, success: sum.transactionType === 'transfer' || sum.transactionType === 'transferWithMemo',
    amount: microOf(t?.amount), sender: addrOf(sum.sender), receiver: addrOf(t?.to), memo: decodeMemo(sum.memo), block: s.outcome?.blockHash, note: `type=${sum.transactionType}`,
  };
}

// Source 2: wallet-proxy transaction index for the buyer account (it indexes finalized blocks).
async function viaIndexer(hash, buyer) {
  for (const page of [`${WP}/v1/accTransactions/${buyer}?order=descending&limit=100`, `${WP}/v0/accTransactions/${buyer}?order=descending&limit=100`]) {
    const r = await rpc(() => fetch(page, { signal: AbortSignal.timeout(30000) }).then((x) => { if (!x.ok) throw new Error('HTTP ' + x.status); return x.json(); }));
    const t = (r.transactions ?? []).find((x) => (x.transactionHash ?? x.hash) === hash);
    if (!t) continue;
    const d = t.details ?? {};
    return {
      source: 'wallet-proxy index', finalized: !!t.blockHash, success: d.outcome === 'success' && /transfer/i.test(String(d.type ?? '')),
      amount: String(t.transferAmount ?? d.transferAmount ?? t.subtotal ?? '').replace(/^-/, ''), sender: addrOf(t.origin?.address ?? t.origin) ?? t.fromAddress ?? d.from ?? null,
      receiver: t.toAddress ?? d.to ?? null, memo: decodeMemo(d.memo ?? t.memo), block: t.blockHash, note: `type=${d.type}`,
    };
  }
  throw new Error('transaction not found in the wallet-proxy index');
}

const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
let allOk = true;
for (const c of CASES) {
  const ev = read(c.file);
  const expect = { hash: c.hash, amount: '1000000', sender: ev.buyer, receiver: ev.payee, memo: ev.orderId };
  const fails = [];
  let r;
  if (ev.txHash !== c.hash) fails.push(`evidence file txHash ${ev.txHash} != expected ${c.hash}`);
  try { r = await viaGrpc(c.hash, client); }
  catch (e) {
    console.log(`  [${c.label}] gRPC path unavailable (${String(e.message).slice(0, 90)}); trying the indexer`);
    try { r = await viaIndexer(c.hash, ev.buyer); } catch (e2) { fails.push('could not read the transaction: ' + String(e2.message).slice(0, 120)); }
  }
  if (r) {
    if (!r.finalized) fails.push('not finalized' + (r.note ? ` (${r.note})` : ''));
    else {
      if (!r.success) fails.push(`not a successful transfer (${r.note})`);
      if (r.amount !== expect.amount) fails.push(`amount ${r.amount} != ${expect.amount} microCCD`);
      if (r.sender !== expect.sender) fails.push(`sender ${r.sender} != ${expect.sender}`);
      if (r.receiver !== expect.receiver) fails.push(`receiver ${r.receiver} != ${expect.receiver}`);
      if (r.memo == null ? c.memoRequired : r.memo !== expect.memo) fails.push(`memo ${JSON.stringify(r.memo)} != ${JSON.stringify(expect.memo)}`);
    }
  }
  const ok = fails.length === 0;
  allOk &&= ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} - ${c.label} ${c.hash.slice(0, 8)}…${c.hash.slice(-4)}`);
  if (r) console.log(`       source: ${r.source} | block ${r.block ?? '?'} | amount ${r.amount} | memo ${JSON.stringify(r.memo ?? null)}${r.memo == null && !c.memoRequired ? ' (none on-chain; x402 client sets no memo)' : ''}`);
  for (const f of fails) console.log('       - ' + f);
}
console.log(allOk ? '\nALL PAYMENTS VERIFIED' : '\nPAYMENT VERIFICATION FAILED');
client.shutdown().catch(() => {});
process.exit(allOk ? 0 : 1);
