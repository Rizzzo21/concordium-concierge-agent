# DAiL Concierge — Concordium Agent Registry (CIS-8004) on Testnet

Lean registration of the **DAiL Concierge** in the Concordium Agent Registry
(**CIS-8004**, the Concordium equivalent of ERC-8004), on **testnet**.
Derived from dspaid's `concordium-agent-registry-pack` (DAiL `bnty_0449`,
MIT) — see `ATTRIBUTION.md`.

## Status

**Registered on testnet (Dec 6, 2026).** The repo is pushed and the Concierge
registration is complete and on-chain:

| | |
|---|---|
| Registry | `<12802,0>` (canonical testnet CIS-8004 instance) |
| Agent token | `1910` (`tokenIdHex` `7607000000000000`) |
| Badge | `JyP9W7akdeDX8D8wC92EB` |
| Owner account | `3nAq7mYpTPm159mQQ53Y4xDJVgLKvFi3D58MLB7ZaxAbcMAd3v` |
| Card | pinned on-chain via `setAgentURI` — [pin tx `c9eff556…8172`](https://ccdexplorer.io/testnet/transaction/c9eff5560fa04ab1cd36a1bff8ef97f581a62b5201bba939cdd16eb1b6788172) |
| Card sha256 | `a52a6a2e789869e48135d06a1e05c0a9ed7dfe5e70fd61f65a32ce3d5bff2fb1` |
| MCP `check-badge` | `badge_valid: true`, no issues |

The card is frozen exactly as pinned; changing `agent-card.json` would break
the on-chain hash. The card is served from branch **`main`** (`config.mjs`
hardcodes `main` in the raw URL), so pushes must go to `main`.

Anyone can re-check this from a clean clone with `node verify.mjs` (see
"Reproduce").

Full submission write-up: `WRITEUP.md`. Recorded demo (2:28, unlisted):
<https://youtu.be/vFOKjYbXftQ>.
Terminal replay of a real verification run's output: https://youtu.be/yolFWMpImR8

## What this proves — and what it does not

- The pipeline creates an agent account headlessly (identity issued via the
  wallet-proxy v0 flow, then a V1 credential deployed on-chain), funds it
  from the testnet faucet, registers it on the **canonical testnet registry
  `<12802,0>`** (the instance the official Concordium agent-registry
  indexer/MCP watches), publishes an agent card, and pins it on-chain via
  `setAgentURI` — the step the indexer requires for the **Verified by
  Concordium** badge.
- It does **not** prove a real human stands behind the Concierge. Testnet
  identity is a placeholder ("John Doe" under the legacy testnet IP). The
  honest wording is: *testnet demonstrates the mechanism; the mainnet route
  binds it to a real person via a real identity provider.*
- The badge verifies the registry binding (owner, card hash, status) — not
  that the card's claims are true.
- There are two verified payment flows in this repo, both honestly called
  *payments*, not escrow. `pay.mjs` is an identity-gated plain CCD transfer
  (1 CCD, `TransferWithMemo`, memo `ord-concierge-demo-1`): the payer checks
  the badge is valid, the status is Active, and the payee is the on-chain
  owner before sending, and refuses a wrong payee with nothing sent
  ([tx `fb59e79e…3c87`](https://ccdexplorer.io/testnet/transaction/fb59e79e27ee5f90e3e8f8c2986407e98d42b1964075917e777f52b981343c87), block 51,782,924).
  `x402/` is the second leg: a 1 CCD sponsored payment through the full x402
  402 flow, where the Concierge facilitator pays the network fee
  ([tx `a450e2d4…b3ad`](https://ccdexplorer.io/testnet/transaction/a450e2d4164eb34fbafd05314af2dddfe31513ac700377cdecfcbecb436ab3ad), block 51,783,728).
  In this demo the sponsor and the payee are the same account, so the
  Concierge subsidizes its own buyer's fee. The mechanism is the same when
  the sponsor is a separate party, which is what a hosted facilitator would be.
  In both payment demos the buyer is a second account controlled by the builder, not an independent party.
  Refusals are proven at both layers; see `WRITEUP.md` §2.2–2.4 and
  `evidence/`.

## What changed vs the reference implementation

- **Lean pipeline:** no `DeployModule` / `InitContract`. The CIS-8004 module
  already exists on testnet; the reference implementation's deploy was a
  rejected transaction (`ModuleHashAlreadyExists`). We register directly on
  `<12802,0>`.
- **No secrets:** the hardcoded secrets-file read is gone, and the GitHub
  PAT publish path is gone. The card is a plain file; the publish step is
  `git push`. No GitHub token is needed to run the pipeline.
- **Seed handling:** a fresh seed is generated on first run and stored in a
  file **outside the repo** (`CONCIERGE_SEED_FILE`, default
  `~/.config/concordium-concierge/seed`, mode 0600). It is never written
  into `run_results.json` and never committed. `run_results.json` itself is
  local state only (gitignored) — it holds the identity object and
  credential id needed to resume, and must never be committed.
- **Config-driven identity:** GitHub owner/repo, card URL, and the
  Concierge's public URL come from the environment (`config.mjs`), not
  hardcoded constants.
- **No wasm shipped:** the CDS schema the pipeline needs is embedded as
  `cds-schema.hex` (11,208 bytes, extracted from the official CIS-8004
  module, mainnet instance `<10082,0>`). It is data — the parameter schema
  the contract was deployed with — not code. See "CDS schema" below for provenance.
- **Honest README:** no "no secrets needed" unless true, no "every step a
  real successful tx", no byte-identity claim. The reference
  implementation's evidence is dspaid's and is not repeated here as ours.

## Reproduce

```bash
git clone https://github.com/Rizzzo21/concordium-concierge-agent
cd concordium-concierge-agent
npm install          # pinned deps: @concordium/web-sdk 9.2.0, @concordium/rust-bindings 3.3.0
node verify.mjs      # fresh-clone verification, no secrets needed
```

**Verifying (fresh clone).** `node verify.mjs` works from a clean checkout:
when the local, gitignored `run_results.json` is absent it reads the public
`evidence/results.public.json` (address, badge, token, registry, card URL and
hash, tx hashes — nothing private). It checks the badge checksum/layout,
`agentOf` on-chain owner/status/URI/hash, the served card's sha256, and the
official MCP `check-badge`. `node verify.mjs --badge <token>` overrides the
badge token from the loaded file.

Registering a *new* agent (not needed to verify this one — and do not re-run
it for this entry: it would rebuild a card that differs from the pinned one).
Set the environment (the repo identity is required before registration):

```bash
export CONCIERGE_GH_OWNER=<github owner>
export CONCIERGE_GH_REPO=<repo name>
# optional: export CONCIERGE_URL=<public URL for the card>
# optional: export CONCIERGE_SEED_FILE=<seed file; default ~/.config/concordium-concierge/seed>
```

Then run the pipeline. It is resumable — each step is checkpointed into the
local `run_results.json`, so an interrupted run resumes where it stopped.

```bash
node register.mjs    # full pipeline: ID -> credential -> faucet -> register -> card -> pin -> verify
node verify.mjs      # independent on-chain verification (prints PASS/FAIL matrix)
node gate-check.mjs <payee-address>  # OK or REFUSE, sends nothing
node verify-payments.mjs  # re-checks both payment legs live
```

The card step is two-phase, because publishing is a `git push`, not an API
call: `register.mjs` writes `agent-card.json` locally, then stops with the
exact push commands if the raw URL does not serve those bytes yet. Push, then
re-run `node register.mjs` — it resumes, verifies the served card, and pins
it on-chain.

`verify.mjs` re-checks independently: the badge's base58check checksum and
CIS-4 v2 layout decode to the recorded instance/token; `agentOf(tokenId)`
returns the URI + metadata hash pinned by the `setAgentURI` transaction; the
served `agent-card.json` matches its recorded sha256. If the public testnet
gRPC endpoint (`grpc.testnet.concordium.com:20000`) is in an outage window it
retries and then falls back to the **official agent-registry indexer REST
API** for the on-chain state checks (same PASS/FAIL matrix, source line
printed). You can also point it at any node with
`node verify.mjs <host> <port> tls`.

## CDS schema

The pipeline serializes contract parameters with a CDS schema. The schema
lives in `cds-schema.hex` — the `concordium-schema` custom section extracted
from the official CIS-8004 module bytes (mainnet instance `<10082,0>`,
module ref `142462ff638f53b7bbeae8911d23579ed23e5e3c7e9a0353606019628121a5c6`).

It was produced by extracting the `concordium-schema` custom section from the
official module's bytes; no extraction script ships in this repo, so treat the
hex as a vendored data file. The on-chain module is the authoritative source.

## Files

- `register.mjs` — the lean pipeline (resumable, logged to stdout).
- `verify.mjs` — standalone verifier (public RPC only, MCP fallback).
- `config.mjs` — environment-driven configuration (no secrets).
- `cds-schema.hex` — the CIS-8004 CDS schema (data, extracted from the
  official module; see above).
- `agent-card.json` — the Concierge card, frozen as pinned on-chain (sha256
  above). Do not regenerate it with `register.mjs`.
- `run_results.json` — local run state (gitignored, never commit).
  `run_results.template.json` shows its shape with no secrets.
- `pay.mjs` — identity-gated plain CCD payment (see "What this proves").
- `gate-check.mjs` — read-only gate check: prints OK or REFUSE for a payee, sends nothing.
- `verify-payments.mjs` — re-checks both payment transactions live against the chain.
- `x402/` — x402 "exact" sponsored payment demo (own package, web-sdk
  12.1.0); see `x402/README.md`.
- `evidence/` — `results.public.json`: the Concierge's public on-chain facts
  (address, badge, token, card hash, tx hashes), used by `verify.mjs` on a
  fresh clone. `results.public.json` is hand-assembled from the local run
  state; `pay.mjs` writes `payment-<ORDER_ID>.json` / `-refused.json`
  records here, and `x402/client.mjs` writes `x402-payment-<ORDER_ID>.json` /
  `-refused.json` records (public facts only). No seed, no `idObject`, no
  `credId` — ever.
- `LICENSE` (MIT, original copyright retained), `ATTRIBUTION.md`.

## Limitations

- Testnet only; GTU faucet balances are worthless.
- Identity uses the legacy testnet IP (`ipIdentity 0`); attributes are not
  revealed on-chain, and the testnet identity is a placeholder.
- The public testnet gRPC endpoint has multi-minute outage windows; the
  pipeline retries, and `verify.mjs` falls back to the MCP REST API.
- `CONCIERGE_URL` sets the card's `url` field; the pinned card's `url` is
  `https://dail-3dci.onrender.com`.
