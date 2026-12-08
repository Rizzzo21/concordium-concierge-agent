// Shared helpers for the Phase C x402 demo (facilitator.mjs, server.mjs, client.mjs).
// No network I/O and no side effects at import time. Key material is read only when a
// function below is called, and it is never printed or returned to a logger.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import * as sdk from '@concordium/web-sdk';
import { CONCORDIUM_TESTNET_CAIP2, getExplorerTxUrl } from '@x402/concordium';

export const NETWORK = CONCORDIUM_TESTNET_CAIP2; // CAIP-2 id for Concordium testnet
export const ASSET = 'CCD'; // CCD_ASSET_IDENTIFIER in @x402/concordium
export const explorerTx = (hash) => getExplorerTxUrl(NETWORK, hash) ?? `https://ccdexplorer.io/testnet/transaction/${hash}`;
export const log = (tag, ...a) => console.log(`[${new Date().toISOString().slice(11, 19)}] [${tag}]`, ...a);

// ---- public facts about the registered Concierge (no secrets) ----
export const EVIDENCE_DIR = new URL('../evidence/', import.meta.url);
export const EV = JSON.parse(readFileSync(new URL('./results.public.json', EVIDENCE_DIR), 'utf8'));
for (const k of ['address', 'badge', 'tokenId', 'contract']) {
  if (!EV[k]) throw new Error(`evidence/results.public.json lacks ${k}`);
}
export const REGISTRY = `<${EV.contract.index},${EV.contract.subindex}>`;

// ---- seed files (outside the repo, mode 0600) ----
const CONF = resolve(homedir(), '.config', 'concordium-concierge');
export const CONCIERGE_SEED_FILE = process.env.CONCIERGE_SEED_FILE ?? resolve(CONF, 'seed');
export const BUYER_SEED_FILE = process.env.BUYER_SEED_FILE ?? resolve(CONF, 'buyer-seed');
export const BUYER_STATE_FILE = process.env.BUYER_STATE_FILE ?? resolve(CONF, 'buyer-state.json');

export function readSeed(file, label) {
  if (!existsSync(file)) throw new Error(`${label} seed file not found: ${file}`);
  if (statSync(file).mode & 0o077) log('warn', `${label} seed file is group/world-accessible; chmod 600 it`);
  return readFileSync(file, 'utf8').trim();
}

// Account key 0/0/0 under SDK 12 (the derivation is the same call register.mjs makes under 9.2.0;
// verified by Mica's probe to reproduce the on-chain Concierge account). Returns hex; never log it.
export function signingKeyHex(seed) {
  return sdk.ConcordiumHdWallet.fromHex(seed, 'Testnet').getAccountSigningKey(0, 0, 0).toString('hex');
}

// ---- amounts ----
export function parseMicro(s) {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(String(s).trim());
  if (!m) throw new Error(`amount "${s}" is not a positive decimal with at most 6 decimals`);
  const micro = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
  if (micro <= 0n) throw new Error('amount must be > 0');
  return micro;
}

export const ORDER_RE = /^[A-Za-z0-9._-]{1,100}$/;

export async function readJsonBody(req, limit = 262144) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new Error('request body too large'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
}
