# Evidence

Populated by `register.mjs` runs: the Concierge's own transaction hashes,
saved MCP badge-check JSON, and dated verification output.

Rules for this folder:

- **Never** put a seed, an identity object (`idObject`), or a credential id
  (`credId`) in here. Those live in the gitignored local `run_results.json`
  (identity object / credential id) and in the seed file outside the repo.
- Only finalized, public, on-chain evidence goes here: transaction hashes,
  explorer links, and the MCP's public badge responses.
- The reference implementation's evidence (dspaid, token `1007`) is **not**
  ours and does not go here — it lives in the original repo
  (https://github.com/DSP-AID/concordium-agent-registry-pack).
