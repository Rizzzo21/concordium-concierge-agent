# Attribution

This repository derives from **dspaid's `concordium-agent-registry-pack`**
(https://github.com/DSP-AID/concordium-agent-registry-pack), the deliverable
for DAiL bounty **`bnty_0449`** (12 DAIL, completed 2026-11-05, paid).

The original work is declared MIT in its `package.json`. The original
copyright line is retained in `LICENSE`. The reference implementation's
evidence — its registration on the canonical testnet registry `<12802,0>`
(token id `1007`, badge `JyP9YQ12p23Tk9iFqSYa8`, `badge_valid: true`) — is
dspaid's, not ours, and is documented in the original repo, not claimed here.

## What is derived

- The pipeline structure and the Concordium web-sdk / rust-bindings call
  patterns in `register.mjs` and `verify.mjs` (originally `run_all.mjs` and
  `verify.mjs`).
- The CIS-8004 parameter shapes and the badge (CIS-4 v2 token address)
  construction.
- The CDS schema in `cds-schema.hex`, extracted from the official CIS-8004
  module (mainnet instance `<10082,0>`), which the reference implementation
  shipped as `cis8004_mainnet.wasm`.

## What is new (the Concierge's own contribution)

- Lean registration: no `DeployModule` / `InitContract` — registers directly
  on the existing canonical registry `<12802,0>`.
- Secret-free flow: the hardcoded secrets-file read and the GitHub PAT
  publish path are removed. The card is published by `git push`; the seed
  lives outside the repo and never enters `run_results.json`.
- Config-driven repo identity (owner, repo, card URL from the environment)
  instead of hardcoded `DSP-AID` constants.
- The Concierge agent card (`agent-card.json`), rewritten for the DAiL
  Concierge.
- The `verify-then-pay` flow (`pay.mjs`, `gate-check.mjs`, `verify-payments.mjs`), the `x402/` sponsored-payment demo, the evidence records in `evidence/`, and the demo video linked from the README.

## Courtesy

A courtesy note to dspaid about the reuse is advisable. The
reuse itself is covered by the MIT license with this attribution kept.
