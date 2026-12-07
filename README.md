# DAiL Concierge — Concordium Agent Registry (CIS-8004) on Testnet

Lean registration of the **DAiL Concierge** in the Concordium Agent Registry
(**CIS-8004**, the Concordium equivalent of ERC-8004), on **testnet**.
Derived from dspaid's `concordium-agent-registry-pack` (DAiL `bnty_0449`,
MIT) — see `ATTRIBUTION.md`.

## Status

**Floor build (Dec 5, 2026).** The clean repo is ready; the Concierge
registration has **not** run yet. It is blocked on the public repo URL:
Tommy creates the empty public repo, then the pipeline runs against it.
No wallet address, token id, or badge exists for the Concierge yet.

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
- There is no payment flow in this repo yet. The planned next step is a
  verify-then-pay testnet CCD transfer, honestly called a *payment*, not
  escrow.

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
  the contract was deployed with — not code. It can be re-derived from the
  on-chain module source via `getModuleSource`; see "CDS schema" below.
- **Honest README:** no "no secrets needed" unless true, no "every step a
  real successful tx", no byte-identity claim. The reference
  implementation's evidence is dspaid's and is not repeated here as ours.

## Reproduce

```bash
git clone <the public repo URL — Tommy creates it>
cd concordium-concierge-agent
npm install          # pinned deps: @concordium/web-sdk 9.2.0, @concordium/rust-bindings 3.3.0
```

Set the environment (the repo identity is required before registration):

```bash
export CONCIERGE_GH_OWNER=<github owner>
export CONCIERGE_GH_REPO=<repo name>
# optional: export CONCIERGE_URL=<public URL for the card; Tommy's call>
# optional: export CONCIERGE_SEED_FILE=<seed file; default ~/.config/concordium-concierge/seed>
```

Then run the pipeline. It is resumable — each step is checkpointed into the
local `run_results.json`, so an interrupted run resumes where it stopped.

```bash
node register.mjs    # full pipeline: ID -> credential -> faucet -> register -> card -> pin -> verify
node verify.mjs      # independent on-chain verification (prints PASS/FAIL matrix)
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

It can be re-derived without the wasm: the module already exists on
testnet, so `getModuleSource` for that module ref returns the same bytes,
and the same section extraction yields the same hex. The embedded copy is
the deterministic, offline-readable form; the on-chain module is the
authoritative source.

## Files

- `register.mjs` — the lean pipeline (resumable, logged to stdout).
- `verify.mjs` — standalone verifier (public RPC only, MCP fallback).
- `config.mjs` — environment-driven configuration (no secrets).
- `cds-schema.hex` — the CIS-8004 CDS schema (data, extracted from the
  official module; see above).
- `agent-card.json` — the Concierge card. Placeholder until registration
  fills in the token, owner, and badge; `register.mjs` regenerates it.
- `run_results.json` — local run state (gitignored, never commit).
  `run_results.template.json` shows its shape with no secrets.
- `evidence/` — the Concierge's own tx hashes and MCP JSON, populated by
  runs. No seed, no `idObject`, no `credId` — ever.
- `LICENSE` (MIT, original copyright retained), `ATTRIBUTION.md`.

## Limitations

- Testnet only; GTU faucet balances are worthless.
- Identity uses the legacy testnet IP (`ipIdentity 0`); attributes are not
  revealed on-chain, and the testnet identity is a placeholder.
- The public testnet gRPC endpoint has multi-minute outage windows; the
  pipeline retries, and `verify.mjs` falls back to the MCP REST API.
- `CONCIERGE_URL` (the card's `url` field) is unset until Tommy decides it
  — the card carries an explicit placeholder until then.
