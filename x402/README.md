# x402 "exact" payment demo (Concordium testnet, native CCD)

An [x402](https://github.com/x402-foundation/x402) payment to the DAiL Concierge, built on the official
`@x402/concordium` 2.33.0 scheme with `@concordium/web-sdk` 12.1.0. It lives in its own directory because the
repo root is pinned to web-sdk 9.2.0 (which `register.mjs` / `pay.mjs` need); nothing here changes the root.

## Honest labeling

- **Native CCD only.** No PLT (PLT issuance on testnet is manual; not attempted).
- **Not escrow.** One buyer-signed transfer, settled on-chain, finalized by the facilitator.
- **The buyer is a second account controlled by the builder** (the Phase B buyer), not an independent third party.
  The demo shows the mechanism, not a real counterparty.
- **The sponsor / fee payer is the Concierge**, which is also the payee: the Concierge facilitator pays the network
  fee, so the buyer pays exactly the 1 CCD price and no fee.
- Testnet only. Seeds live outside the repo (`~/.config/concordium-concierge/`, mode 0600) and are never printed.

## Files

| File | What it does |
|---|---|
| `facilitator.mjs` | HTTP service (`/supported`, `/verify`, `/settle`, `/health`). Sponsor = Concierge. Verifies the buyer's partially-signed V1 sponsored transfer, adds the sponsor signature, submits, waits for finalization. Refuses to sponsor anything but native CCD to the Concierge, up to `MAX_SPONSOR_CCD`. |
| `server.mjs` | Resource server with ONE 402 route, `GET /fulfil?order=<id>`. Asks the facilitator to verify and settle, then returns a fulfilment record citing the tx hash. |
| `client.mjs` | The buyer. Gates the 402 (payee = Concierge, native CCD, agreed amount), signs, pays, writes `../evidence/x402-payment-<ORDER_ID>.json`. `--refuse-demo` shows the refusal. |
| `common.mjs` | Shared constants/helpers (evidence facts, seed loading, amount parsing). |

## Run

```sh
cd x402
npm install                       # web-sdk 12.1.0, @x402/concordium 2.33.0, @x402/core, @x402/fetch

# terminal 1 — facilitator (reads the Concierge seed; needs ~ a few CCD of fee headroom)
node facilitator.mjs

# terminal 2 — resource server (start AFTER the facilitator: it fetches /supported on startup)
node server.mjs

# terminal 3 — refusal demo first (sends nothing; exits 2)
# DEMO_WRONG_PAYEE must be a valid-format address other than the Concierge;
# the buyer address below is the one used for the recorded two-layer refusal.
DEMO_WRONG_PAYEE=3Nnk3Mtav1PwajSvs7QbBneUf2cbioVwZ7762XoCLvktB46hc6 ORDER_ID=ord-x402-demo-refusal-2 node client.mjs --refuse-demo

# then the live 1 CCD payment (~10 s to finalize)
ORDER_ID=ord-x402-demo-1 node client.mjs
```

Env (all optional): `ORDER_ID`, `PAY_AMOUNT_CCD` (default 1; set the same value for server and client),
`FACILITATOR_URL` (`http://127.0.0.1:4021`), `SERVER_URL` (`http://127.0.0.1:4022`), `FACILITATOR_PORT`,
`SERVER_PORT`, `MAX_SPONSOR_CCD` (5), `BUYER_SEED_FILE`, `BUYER_STATE_FILE`, `CONCIERGE_SEED_FILE`,
`DEMO_WRONG_PAYEE` (wrong-payee address for `--refuse-demo`; the default fails checksum, so set this to
demonstrate the facilitator layer — see below).

Exit codes (client): `0` paid · `2` refused, nothing sent · `3` settled but response/evidence inconsistent · `1` other error.

## What the refusal demo shows

The client takes the real 402, swaps `payTo` for a wrong address, and (1) shows its own gate rejecting it, then
(2) builds a buyer-signed payload for the wrong payee and asks the facilitator's `/verify` to check it against the
real requirements. The facilitator refuses (recipient mismatch). `/settle` is never called, the sponsor slot is
empty so the payload cannot be broadcast, and `../evidence/x402-payment-<ORDER_ID>-refused.json` records
`nothingSent: true`. The recorded two-layer refusal is
`../evidence/x402-payment-ord-x402-demo-refusal-2-refused.json`. An earlier run
(`...-refusal-1-...`) recorded only the client-gate refusal, because the default wrong-payee address fails
checksum and the facilitator check could not run — hence `DEMO_WRONG_PAYEE` above.

## Evidence

On success the client writes only public facts: order id, amount, payee, buyer, badge, tokenId 1910, registry
`<12802,0>`, tx hash, explorer link, timestamp, the gate statement and the labeling above. No seed, identity object
or credential id.
