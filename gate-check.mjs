// DAiL Concierge — read-only payee gate check. Sends NO transaction and spends nothing.
// Usage: node gate-check.mjs <payee-address>
//
// Runs the same gate as pay.mjs (same checks, same order), without any buyer setup or payment:
//   (a) the badge in evidence/results.public.json re-derives from registry + token id,
//   (b) official MCP check-badge says badge_valid,
//   (c) on-chain CIS-8004 agentOf on the registry returns an owner and status Active,
//   then: owner exists -> MCP valid -> status Active -> MCP status_active not false -> payee == on-chain owner.
// Fail closed: if the facts cannot be established, it prints REFUSE.
//
// Exit codes: 0 OK (a payment to this payee would pass the gate); 2 REFUSE; 1 usage error.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as sdk from '@concordium/web-sdk';
import * as dapp from '@concordium/rust-bindings/dapp';

const GRPC = 'https://grpc.testnet.concordium.com';
const MCP = 'https://agent-registry-mcp.concordium.com/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAYEE = (process.argv[2] ?? '').trim();
if (!PAYEE || PAYEE.startsWith('-')) { console.error('usage: node gate-check.mjs <payee-address>'); process.exit(1); }

const EV = JSON.parse(readFileSync(new URL('./evidence/results.public.json', import.meta.url), 'utf8'));
for (const k of ['address', 'badge', 'tokenId', 'tokenIdHex', 'contract']) if (!EV[k]) throw new Error(`evidence/results.public.json lacks ${k}`);
const CONTRACT = { index: BigInt(EV.contract.index), subindex: BigInt(EV.contract.subindex) };
const CDS = readFileSync(new URL('./cds-schema.hex', import.meta.url), 'utf8').trim();

const client = new sdk.ConcordiumGRPCWebClient(GRPC, 20000);
const shutdown = () => client.shutdown().catch(() => {});

// ---------- helpers (same as pay.mjs) ----------
function uleb(n) { const out = []; let v = BigInt(n); while (true) { const b = Number(v & 0x7fn); v >>= 7n; if (v !== 0n) out.push(b | 0x80); else { out.push(b); break; } } return Buffer.from(out); }
const B58A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58encode(buf) { let n = 0n; for (const x of buf) n = (n << 8n) | BigInt(x); let out = ''; while (n > 0n) { out = B58A[Number(n % 58n)] + out; n /= 58n; } for (const x of buf) { if (x === 0) out = '1' + out; else break; } return out; }
function b58check(payload) { const c = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4); return b58encode(Buffer.concat([payload, c])); }
async function rpc(f, tries = 6) { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= tries - 1) throw new Error(e.message + ' (retries exhausted)'); await sleep(3000); } } }
const serRecv = (fn, json) => Buffer.from(dapp.serializeReceiveContractParameters(JSON.stringify(json), CDS, 'CIS-8004', fn, 0, true), 'hex');
const deRecvRet = (fn, bytes) => JSON.parse(dapp.deserializeReceiveReturnValue(Buffer.from(sdk.ReturnValue.toBuffer(bytes)).toString('hex'), CDS, 'CIS-8004', fn, 0, true));

// ---------- the gate (mirrors pay.mjs runGate) ----------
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

    // (c) on-chain cross-check: CIS-8004 agentOf on the registry.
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

console.log(`gate-check (read-only, nothing is sent) | payee ${PAYEE}`);
console.log(`badge ${EV.badge} | registry <${EV.contract.index},${EV.contract.subindex}> | token ${EV.tokenId}`);
const g = await runGate(PAYEE);
console.log('mcp check-badge valid :', g.mcpBadgeValid);
console.log('on-chain status Active:', g.statusActive);
console.log('on-chain owner        :', g.onChainOwner ?? '(unknown)');
let ok = g.passed;
if (ok) { // same final step as pay.mjs: the payee must be a valid account address
  try { sdk.AccountAddress.fromBase58(PAYEE); } catch { ok = false; g.reason = 'PAYEE is not a valid account address'; }
}
if (ok) console.log('\nOK: payee is the on-chain owner of a valid, Active badge. A gated payment to it would pass.');
else console.log('\nREFUSE: ' + g.reason);
shutdown();
process.exit(ok ? 0 : 2);
