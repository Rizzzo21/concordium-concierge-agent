// Standalone badge verifier: resolves the badge on Concordium testnet and checks card integrity.
// Usage: node verify.mjs [grpc-host] [port] [tls] [--badge <token>]
// Reads run_results.json if present, else evidence/results.public.json (fresh clone); plus cds-schema.hex.
// If the public gRPC endpoint is down, on-chain state checks fall back to the official agent-registry MCP REST API.
//
// Lean changes vs the reference implementation (dspaid, bnty_0449 — see ATTRIBUTION.md):
//   * CDS schema comes from cds-schema.hex, not from a shipped wasm (the wasm is not in this repo).
//   * The module-bytes identity check is dropped: there is no shipped wasm to compare against,
//     and badge integrity does not depend on it.
//   * No hardcoded DSP-AID fallback card URL: the expected card URL comes from
//     run_results.json (agentCardUrl), written by register.mjs.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as sdk from '@concordium/web-sdk';
import * as dapp from '@concordium/rust-bindings/dapp';

// Evidence source: local run_results.json when present (the registrant's checkout);
// otherwise the public, on-chain-only evidence/results.public.json (fresh clone).
// `--badge <token>` overrides the badge token in whichever file was loaded.
const argv = process.argv.slice(2);
let badgeOverride;
const bi = argv.indexOf('--badge');
if (bi >= 0) { badgeOverride = argv[bi + 1]; if (!badgeOverride) { console.error('--badge needs a value'); process.exit(1); } argv.splice(bi, 2); }
const LOCAL = new URL('./run_results.json', import.meta.url);
const PUBLIC = new URL('./evidence/results.public.json', import.meta.url);
const resultsFile = existsSync(LOCAL) ? LOCAL : PUBLIC;
const R = JSON.parse(readFileSync(resultsFile, 'utf8'));
if (badgeOverride) R.badge = badgeOverride;
console.log('[0] evidence source:', resultsFile.pathname.split('/').slice(-2).join('/') + (badgeOverride ? ' (badge overridden via --badge)' : ''));

// CDS schema for CIS-8004 — see register.mjs header for provenance.
const CDS = readFileSync(new URL('./cds-schema.hex', import.meta.url), 'utf8').trim();

function uleb(n) { const out = []; let v = BigInt(n); while (true) { const b = Number(v & 0x7fn); v >>= 7n; if (v !== 0n) out.push(b | 0x80); else { out.push(b); break; } } return Buffer.from(out); }
function ulebRead(buf, off) { let n = 0n, sh = 0n, i = off; while (true) { const x = buf[i++]; n |= BigInt(x & 0x7f) << sh; if (!(x & 0x80)) break; sh += 7n; } return [n, i]; }

// CIS-4 token address v2: base58check([ver=02][index ULEB][subindex ULEB][token bytes])
const B58A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) { let n = 0n; for (const c of s) { const d = B58A.indexOf(c); if (d < 0) throw new Error('bad base58 char'); n = n * 58n + BigInt(d); } let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex; let z = 0; for (const c of s) { if (c === '1') z++; else break; } return Buffer.concat([Buffer.alloc(z), Buffer.from(hex, 'hex')]); }
function b58encode(buf) { let n = 0n; for (const x of buf) n = (n << 8n) | BigInt(x); let out = ''; while (n > 0n) { out = B58A[Number(n % 58n)] + out; n /= 58n; } for (const x of buf) { if (x === 0) out = '1' + out; else break; } return out; }
function b58check(payload) { const c = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4); return b58encode(Buffer.concat([payload, c])); }

// shortcut: the only public testnet grpc-web endpoint (grpc.testnet.concordium.com:20000) suffers multi-minute outages; retry with backoff and allow `node verify.mjs <host> <port> tls` to point at another node, upgrade to an endpoint list if a better public mirror appears
const [argHost, argPort, argTls] = argv;
// Default transport matches register.mjs exactly (https URL, port 20000, SDK default options), which worked live.
// A custom host keeps the explicit `tls` switch.
const client = argHost
  ? new sdk.ConcordiumGRPCWebClient(argHost, Number(argPort ?? 20000), { useTls: argTls === 'tls' })
  : new sdk.ConcordiumGRPCWebClient('https://grpc.testnet.concordium.com', 20000);
async function rpc(f, tries = 6) { for (let i = 0; ; i++) { try { return await f() } catch (e) { if (i >= tries - 1) throw new Error(e.message + ' (retries exhausted)'); await new Promise((r) => setTimeout(r, 3000)) } } }
const MCP = 'https://agent-registry-mcp.concordium.com/v1';

if (!R.agentCardUrl) throw new Error('results file has no agentCardUrl');
const expectedUri = R.agentCardUrl;

// 1. parse badge (verify base58 checksum too) — fully local
const raw = b58decode(R.badge);
const payload = raw.subarray(0, raw.length - 4), cks = raw.subarray(raw.length - 4);
const calcCks = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
if (Buffer.compare(cks, calcCks) !== 0) { console.error('[1] badge base58check checksum INVALID'); process.exit(1); }
if (payload[0] !== 2) { console.error('[1] badge version byte != 2'); process.exit(1); }
const [bIdx, p2] = ulebRead(payload, 1);
const [bSub, p3] = ulebRead(payload, p2);
const tokenBytes = payload.subarray(p3); // CIS-8004 badges carry the fixed 8-byte TokenIdU64 here
const contract = { index: bIdx, subindex: bSub };
console.log('[1] badge decodes (checksum OK, v2) to contract <%s,%s>, token bytes %s', contract.index, contract.subindex, tokenBytes.toString('hex'));

// 2. on-chain agent state via CIS-8004 agentOf view (parameter = CDS-serialized TokenIdU64 hex string); gRPC may be down -> MCP fallback below
let ownerOk, statusActive, uriPinned, pinnedHash, via = 'grpc agentOf', cb;
try {
  const paramHex = dapp.serializeReceiveContractParameters(JSON.stringify(R.tokenIdHex), CDS, 'CIS-8004', 'agentOf', 0, true);
  const res = await rpc(() => client.invokeContract({ contract, method: sdk.ReceiveName.fromString('CIS-8004.agentOf'), parameter: sdk.Parameter.fromBuffer(Buffer.from(paramHex, 'hex')) }));
  if (res.tag !== 'success') throw new Error('agentOf invoke rejected: ' + JSON.stringify(res.reason ?? res).slice(0, 120));
  const state = JSON.parse(dapp.deserializeReceiveReturnValue(Buffer.from(sdk.ReturnValue.toBuffer(res.returnValue)).toString('hex'), CDS, 'CIS-8004', 'agentOf', 0, true));
  const st = state?.Some?.[0];
  ownerOk = st?.owner_account === R.address && st?.agent_wallet?.Some?.[0] === R.address;
  statusActive = JSON.stringify(st?.status ?? '').includes('Active');
  uriPinned = (st?.agent_uri?.Some?.[0] ?? '') === expectedUri;
  const p = st?.metadata_hash?.Some?.[0];
  if (p) pinnedHash = Buffer.from(p).toString('hex');
  console.log('[2] agentOf ->', JSON.stringify(state).slice(0, 300));
} catch (e) {
  console.log('[2] gRPC unavailable (' + e.message.slice(0, 80) + '); falling back to official agent-registry MCP REST');
  const vc = await (await fetch(`${MCP}/verify-agent-card/${R.badge}?network=testnet`, { signal: AbortSignal.timeout(30000) })).json();
  cb = await (await fetch(`${MCP}/check-badge/${R.badge}?network=testnet`, { signal: AbortSignal.timeout(30000) })).json();
  if (!vc.on_chain_hash_hex) throw new Error('MCP fallback returned no on-chain data: ' + JSON.stringify(vc).slice(0, 200));
  pinnedHash = vc.on_chain_hash_hex;
  ownerOk = cb.checks?.on_chain_agent_found === true && cb.checks?.owner_matches === true && cb.checks?.token_address_matches === true; // indexer proves the on-chain owner is this badge's agent and the card declares our account as owner (params.owner)
  statusActive = cb.checks?.status_active === true;
  uriPinned = vc.on_chain_uri === expectedUri;
  via = 'official indexer MCP REST (check-badge + verify-agent-card)';
}

// 2b. official MCP check-badge — always called (also on the gRPC path), so both paths verify the same things
if (!cb) {
  try { cb = await (await fetch(`${MCP}/check-badge/${R.badge}?network=testnet`, { signal: AbortSignal.timeout(30000) })).json(); }
  catch (e) { console.log('[2b] MCP check-badge unreachable:', e.message.slice(0, 80)); }
}
console.log('[2b] MCP check-badge -> badge_valid:', cb?.badge_valid, 'issues:', JSON.stringify(cb?.issues ?? null));

// 3. fetch served card + hash (raw GitHub; independent of both RPC paths)
const cardResp = await rpc(() => fetch(expectedUri, { signal: AbortSignal.timeout(30000) }));
const cardBytes = Buffer.from(await cardResp.arrayBuffer());
const cardSha = createHash('sha256').update(cardBytes).digest('hex');
console.log('[3] card HTTP', cardResp.status, 'sha256', cardSha);

// 4. badge re-derivation from run_results (independent recomputation)
const rebuilt = b58check(Buffer.concat([Buffer.from([2]), uleb(R.contract.index), uleb(R.contract.subindex), Buffer.from(R.tokenIdHex, 'hex')]));
console.log('[4] badge re-derived from results:', rebuilt === R.badge);

const checks = {
  badge_checksum_and_layout_ok: Buffer.compare(cks, calcCks) === 0 && payload[0] === 2,
  badge_matches_results: contract.index.toString() === R.contract.index && contract.subindex.toString() === R.contract.subindex && tokenBytes.toString('hex') === R.tokenIdHex,
  badge_rederived: rebuilt === R.badge,
  owner_is_registration_account: ownerOk,
  status_active: statusActive,
  agent_uri_pinned_onchain: uriPinned,
  card_served_ok: cardResp.status === 200 && cardBytes.toString().includes(R.badge),
  card_sha256_equals_onchain_hash: !!pinnedHash && pinnedHash === cardSha,
  mcp_check_badge_valid: cb?.badge_valid === true,
};
console.log('\nverification source:', via);
console.log('=== VERIFICATION RESULT ===');
let ok = true;
for (const [k, v] of Object.entries(checks)) { console.log((v ? 'PASS' : 'FAIL'), '-', k); if (!v) ok = false; }
console.log('===========================');
client.shutdown().catch(() => {});
process.exit(ok ? 0 : 1);
