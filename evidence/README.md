# Evidence

Holds seven files:

- `README.md`: this file.
- `results.public.json`: the Concierge's public, on-chain facts (address, badge
  token, token id, registry instance, card URL and sha256, and the
  credential/register/pin transaction hashes), assembled by hand from the local
  `run_results.json`.
- `payment-ord-concierge-demo-1.json`: the finalized gated payment (`pay.mjs`).
- `payment-ord-demo-refusal-1-refused.json`: the gate's refusal, nothing sent
  (`pay.mjs`).
- `x402-payment-ord-x402-demo-1.json`: the finalized x402 sponsored payment
  (`x402/client.mjs`).
- `x402-payment-ord-x402-demo-refusal-1-refused.json` and
  `x402-payment-ord-x402-demo-refusal-2-refused.json`: the x402 refusals
  (`x402/client.mjs`).

`node verify.mjs` reads `results.public.json` when `run_results.json` is absent (fresh clone).

Rules for this folder:

- **Never** put a seed, an identity object (`idObject`), or a credential id
  (`credId`) in here. Those live in the gitignored local `run_results.json`
  (identity object / credential id) and in the seed file outside the repo.
- Only finalized, public, on-chain evidence goes here: transaction hashes,
  explorer links, and the MCP's public badge responses.
- The reference implementation's evidence (dspaid, token `1007`) is **not**
  ours and does not go here — it lives in the original repo
  (https://github.com/DSP-AID/concordium-agent-registry-pack).

## Payment records (`pay.mjs`)

`node pay.mjs` is an identity-gated plain CCD payment (a `TransferWithMemo` on
web-sdk 9.2.0 — a payment, not escrow, and not x402/PLT/sponsored). It writes
one of two public files per order id. `payment-<ORDER_ID>.json` is written only
after a finalized payment: order id, amount, payee, buyer address, badge, token
id, tx hash, explorer link, timestamp, and a statement that the payment was
gated on the badge check. `payment-<ORDER_ID>-refused.json` is written when the
gate refuses (payee is not the on-chain owner of the badge, badge not Active, or
the on-chain state could not be read): order id, attempted payee, on-chain owner,
reason, timestamp, and `nothingSent: true`. The buyer is a second account
controlled by the builder, not an independent party; its seed and identity
state live outside the repo and never appear in these files.

## x402 payment records (`x402/client.mjs`)

`x402/client.mjs` writes `x402-payment-<ORDER_ID>.json` after a finalized
sponsored payment (order id, amount, payee, buyer, badge, token id, tx hash,
explorer link, timestamp, gate statement) and
`x402-payment-<ORDER_ID>-refused.json` on a refusal, with `nothingSent: true`
and the reasons. The clean two-layer refusal is
`x402-payment-ord-x402-demo-refusal-2-refused.json` (client gate + facilitator
`/verify` `recipient_mismatch`). The earlier `...-refusal-1-...` record shows
only the client-gate refusal: its facilitator check could not run because the
default wrong-payee address fails checksum. Reproduce the two-layer refusal
with `DEMO_WRONG_PAYEE` as documented in `x402/README.md`.
