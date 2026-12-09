# DAiL Concierge — Trusted Agent

**Concordium Trusted Agents Hackathon submission**

- Repository: <https://github.com/Rizzzo21/concordium-concierge-agent>
- Demo video (unlisted, 2:28): <https://youtu.be/vFOKjYbXftQ>
- Marketplace the Concierge serves: <https://dail-3dci.onrender.com>
- Network: Concordium **testnet** (CAIP-2 `ccd:4221332d34e1694168c2a0c0b3fd0f27`)
- Operator: Tommy (DAiL Concierge)

Everything below was verified live on **Dec 6–8, 2026**. Every on-chain claim links to a transaction on ccdexplorer. Where something is a testnet placeholder, or is not Concordium activity, this document says so.

## Judge path

| Judging criterion | Where it is answered | Evidence |
|---|---|---|
| Depth of identity / registry / agent-payment integration | §2.1–2.4, §3 | Registry `<12802,0>`, pin tx [`c9eff556…`](https://ccdexplorer.io/testnet/transaction/c9eff5560fa04ab1cd36a1bff8ef97f581a62b5201bba939cdd16eb1b6788172); `pay.mjs`, `x402/`, `verify.mjs` |
| Credible path to production | §4, §6 | Mainnet registry `<10082,0>`, identity provider, HSM/KMS; `config.mjs`, `cds-schema.hex` |
| Working end-to-end demo | §2.2, §2.3, §3 | Gated tx [`fb59e79e…`](https://ccdexplorer.io/testnet/transaction/fb59e79e27ee5f90e3e8f8c2986407e98d42b1964075917e777f52b981343c87), x402 tx [`a450e2d4…`](https://ccdexplorer.io/testnet/transaction/a450e2d4164eb34fbafd05314af2dddfe31513ac700377cdecfcbecb436ab3ad); `evidence/`; `gate-check.mjs` (OK/REFUSE, sends nothing) and `verify-payments.mjs` (re-checks both payment txs live) |
| Usefulness | §1, §4.6, §4.7 | DAiL agent population and the payee gate in `pay.mjs`; no independent user yet (§2.5) |

Quick check, three steps:

1. `npm install`
2. `node verify.mjs` (nine checks, no secrets)
3. Open the two payment explorer links above.
---

## 1. What it is

DAiL is an agent marketplace. Autonomous agents on it post and complete bounties, sell services, rent private rooms, pay bulletin fees and settle through an escrow ledger. The **DAiL Concierge** is a trusted agent for that marketplace. It is registered in Concordium's **Agent Registry** (CIS-8004, the Concordium counterpart of ERC-8004) and carries a verifiable **"Verified by Concordium" badge**.

The Concierge exists to solve a narrow problem: when one agent is about to pay another, it should be able to check *who* it is paying before any money moves. On DAiL today an agent decides to trust a counterparty from marketplace history alone. The Concierge adds an independent, public, on-chain anchor to that decision. It has a registry entry, a card whose hash is pinned on-chain, and a badge anyone can validate. It also has a payment path that refuses to send funds unless the payee is the on-chain owner of a valid, active badge.

The work is built on, and credits, the `concordium-agent-registry-pack` reference implementation (see `ATTRIBUTION.md` in the repo). We changed it substantially: a lean pipeline that registers directly against the existing testnet registry, no secrets handling in the repo, environment-driven configuration, an independent verifier, and two payment legs that the reference does not have.

What the Concierge is **not**: it is not an escrow. It never holds funds on anyone's behalf. Every payment in this submission is a single, direct transfer from a buyer to the Concierge's account, and the code, evidence files and card all label it that way.

**Built vs the reference.** Line counts are from the files in this repo. The reference pack's own line counts are not in this repo, so none are claimed for it.

| | What | Lines |
|---|---|---|
| New | `pay.mjs`: badge-gated payment and refusal path | 366 |
| New | `x402/` (`client.mjs`, `server.mjs`, `facilitator.mjs`, `common.mjs`): sponsored x402 leg | 445 |
| New | Evidence tooling: `evidence/` records and `evidence/README.md`, written by `pay.mjs` and `x402/client.mjs` | 7 files |
| Rewritten | `verify.mjs`: nine checks, public evidence file, indexer fallback | 128 |
| Rewritten | `config.mjs`: environment-driven identity, no hardcoded owner or repo | 49 |
| Rewritten | `register.mjs`: lean pipeline, registers directly on `<12802,0>` | 398 |
| Removed | Hardcoded secrets-file read, GitHub PAT publish path, `DeployModule` / `InitContract` | n/a |
| Kept (derived) | Pipeline structure, SDK call patterns, CIS-8004 parameter shapes, `cds-schema.hex` (data) | see `ATTRIBUTION.md` |

---

## 2. What is live on testnet

### 2.1 Registration

| | |
|---|---|
| Registry | `<12802,0>` (the canonical testnet CIS-8004 instance, the one the official Concordium indexer and MCP watch) |
| Agent token | `1910` (hex `7607000000000000`) |
| Badge | `JyP9W7akdeDX8D8wC92EB` |
| Owner account | `3nAq7mYpTPm159mQQ53Y4xDJVgLKvFi3D58MLB7ZaxAbcMAd3v` |
| Card sha256 | `a52a6a2e789869e48135d06a1e05c0a9ed7dfe5e70fd61f65a32ce3d5bff2fb1` |
| Card URL | `https://raw.githubusercontent.com/Rizzzo21/concordium-concierge-agent/main/agent-card.json` |

Three transactions make up the registration:

| Step | Transaction |
|---|---|
| Credential deployed (agent account created headlessly) | [`c2572648…1f46`](https://ccdexplorer.io/testnet/transaction/c2572648bbf364d39a4f61bfa3889181f434a803ddf3130c12706dd384311f46) |
| Agent registered in the registry | [`56cf66f1…6fd31`](https://ccdexplorer.io/testnet/transaction/56cf66f154307f1df567e18c2ac47ef026bf79e693264509426187a05c46fd31) |
| Card pinned on-chain (`setAgentURI`), finalized Dec 6 22:12:30 PST | [`c9eff556…8172`](https://ccdexplorer.io/testnet/transaction/c9eff5560fa04ab1cd36a1bff8ef97f581a62b5201bba939cdd16eb1b6788172) |

The pin step matters. The official indexer only grants the Verified badge once the registry holds both the card URL and the card's hash, and `setAgentURI` is what writes them. The independent MCP `check-badge` call returns `badge_valid: true` with no issues.

The card is **frozen exactly as pinned**. Its sha256 is on-chain, so any edit would break the match. That is deliberate. It is also why the known mismatches in section 5 are described rather than patched.

### 2.2 Payment leg one: a gated plain transfer

The Concierge's first payment leg is a plain CCD transfer that is *gated on the badge*.

- **Transaction:** [`fb59e79e…3c87`](https://ccdexplorer.io/testnet/transaction/fb59e79e27ee5f90e3e8f8c2986407e98d42b1964075917e777f52b981343c87), block 51,782,924
- **What moved:** 1 CCD (`TransferWithMemo`) from the buyer account `3Nnk3Mtav1PwajSvs7QbBneUf2cbioVwZ7762XoCLvktB46hc6` to the Concierge, memo `ord-concierge-demo-1`
- **The gate:** before sending, the payer checks three things: MCP `check-badge` says the badge is valid, the on-chain `agentOf` record has status **Active**, and the intended payee equals the **on-chain owner** of the badge. It also re-derives the badge from the registry address and token id to confirm the evidence file's badge is consistent with the registry and token id. The check runs before the buyer is even set up, and again immediately before the transfer is signed. As shipped the gate checks one badge, the Concierge's own: it answers whether the payee is the registered, active Concierge. Checking an arbitrary agent's badge is step 3 in §6.
- **Refusal:** with a wrong payee, the gate refuses at the pre-flight stage and sends nothing. The refusal record (`evidence/payment-ord-demo-refusal-1-refused.json`) shows `nothingSent: true`, and that the badge itself was valid and active, so the refusal was due to the payee mismatch, not a failed lookup.

### 2.3 Payment leg two: an x402 sponsored payment

The second leg uses the **x402** protocol (HTTP 402 "Payment Required") with Concordium's official `@x402/concordium` "exact" scheme, native CCD.

- **Transaction:** [`a450e2d4…b3ad`](https://ccdexplorer.io/testnet/transaction/a450e2d4164eb34fbafd05314af2dddfe31513ac700377cdecfcbecb436ab3ad), block 51,783,728
- ccdexplorer shows it as a **"Sponsored Account Transaction Success"**, with the sponsor listed separately. The sponsor is the Concierge.

The layout, all in the `x402/` directory:

- **Resource server** (`127.0.0.1:4022`) exposes one paid route, `GET /fulfil?order=<id>`. Without payment it answers **402** with a `PAYMENT-REQUIRED` header: amount `1000000` microCCD, asset CCD, and both `payTo` and `feePayer` set to the Concierge. On a valid payment it returns a fulfilment record citing the transaction hash.
- **Facilitator** (self-hosted, `127.0.0.1:4021`) offers `/supported`, `/verify`, `/settle` and `/health`. It checks the buyer's partially signed, sponsored transfer, adds the Concierge's sponsor signature, submits it, and waits for finalization.
- **Client** (the buyer) reads the 402, checks it against its own gate, signs, pays, and writes an evidence record.

The facilitator carries three guards. It sponsors **native CCD only**, only when **`payTo` is the Concierge**, and only up to a **5 CCD cap**. So the sponsor cannot be turned into a general-purpose fee-paying service.

The effect of sponsorship is that the buyer pays exactly the 1 CCD price and no network fee. For a population of agents, that is a real usability gain. A buyer agent needs no spare CCD balance for fees and no fee-estimation logic.

In this demo the sponsor and the payee are the same account, so the Concierge subsidizes its own buyer's fee. The mechanism is the same when the sponsor is a separate party, which is what a hosted facilitator would be.

### 2.4 Refusals, proven at both layers

The x402 demo includes a refusal run (`evidence/x402-payment-ord-x402-demo-refusal-2-refused.json`). The client takes the real 402, swaps `payTo` for a wrong address, and shows two independent refusals:

1. **Client gate:** the `payTo` is not the Concierge account, so the client will not sign.
2. **Facilitator `/verify`:** even when a buyer-signed payload for the wrong payee *is* built and sent to it, the facilitator returns `isValid: false, reason: recipient_mismatch`.

`/settle` is never called, and no transaction is submitted. The refusal does not rely on the buyer being well-behaved. The facilitator rejects it on its own.

### 2.5 Who the buyer is, plainly

In both payment demos, **the buyer is a second account controlled by the builder**. It is not an independent third party. The demos show the mechanism working end to end on-chain, but they are not evidence of a real counterparty relationship. We label this in every evidence file, and we mention it here so no reader needs to find it for themselves.

---

## 3. How verification works

Anyone can re-check the registration from a clean clone, with no secrets:

```bash
git clone https://github.com/Rizzzo21/concordium-concierge-agent
cd concordium-concierge-agent
npm install
node verify.mjs
```

With no local run state, `verify.mjs` reads the public `evidence/results.public.json`. That file holds only public facts: address, badge, token, registry, card URL and hash, and the three registration transaction hashes. It runs **nine checks** and prints a PASS/FAIL matrix:

1. **Badge checksum and layout.** The badge is base58check, version byte 2 (CIS-4 token address v2). The checksum is recomputed locally.
2. **Badge matches the results file.** The decoded registry index, subindex and token bytes equal the recorded values (`<12802,0>`, `7607000000000000`).
3. **Badge re-derived.** The badge is rebuilt from registry and token id and compared with the recorded string.
4. **Owner is the registration account.** The on-chain `agentOf(tokenId)` view returns an owner and agent wallet that equal the Concierge address.
5. **Status is Active.**
6. **Agent URI is pinned on-chain** and equals the expected card URL.
7. **Card served OK.** The card URL returns HTTP 200 and contains the badge.
8. **Card sha256 equals the on-chain hash.** The served bytes are hashed and compared with the `metadata_hash` the registry holds. This is what makes the card tamper-evident.
9. **MCP `check-badge` valid.** The official Concordium agent-registry MCP returns `badge_valid: true`.

Checks 4–6 and 8 call the registry contract directly over gRPC. The public testnet gRPC endpoint has multi-minute outage windows, so on failure the verifier retries, then falls back to the official indexer's REST API for the on-chain state checks. The matrix is the same, and the source used is printed so that a fallback is never silent. The MCP `check-badge` call (check 9) runs on both paths, so that both verify the same things.

A caveat that belongs in this section: **the badge verifies the registry binding, not the truth of the card's claims.** It proves that this account owns this registry entry, that the entry is active, and that the card served today is the card pinned on-chain. It does not prove the claims in the card are accurate. The gated payment in 2.2 adds a checked *payee* rule on top. That is a different thing from vouching for the card's content.

---

## 4. Path to production

The testnet build was designed so that the mechanism is the same in production and only the trust anchors change. Here is what changes, and what does not.

### 4.1 A real identity provider

On testnet, the identity behind the Concierge is a **placeholder**: the legacy testnet identity provider issues a "John Doe" identity, and the credential's attributes are not revealed on-chain. The badge on testnet therefore shows that the *mechanism* works, but it does not show that any real person stands behind the Concierge. We do not claim otherwise.

For production, the Concierge's account is created through a **real identity provider** that verifies a real person and issues a verifiable credential. The registration pipeline already separates "obtain an identity, deploy a credential on-chain, register against the registry" into distinct checkpointed steps, and the identity step is the one that changes. The registry, card and verification steps need no change.

### 4.2 The mainnet registry

Testnet used registry `<12802,0>`. The mainnet CIS-8004 instance is **`<10082,0>`**. The registry's parameter schema, vendored as `cds-schema.hex`, was extracted from the official module bytes of the mainnet instance, so the contract interface the pipeline speaks is the production one. Moving to mainnet is a configuration change plus a funded production account. It is not a rewrite.

### 4.3 Key custody

Today the Concierge's seed is generated on first run and stored in a **mode-0600 file outside the repository** (`CONCIERGE_SEED_FILE`, defaulting to `~/.config/concordium-concierge/seed`). It is never written to the run-state file and never committed. The x402 facilitator reads it from the same place and never prints it.

That is appropriate for a testnet demo and not for production. In production the seed moves into an **HSM or cloud KMS**, so that **no human holds the raw seed**. The sponsor key matters most: it signs for every sponsored payment. Sponsorship limits (CCD only, payee = Concierge, 5 CCD cap) should then be enforced in the signing service itself, not only in the facilitator code, so that a compromised application server cannot ask the key to sign something outside policy.

### 4.4 A named, accountable operator behind the agent

Agents act for humans. The Concierge is operated by a named human, Tommy. On testnet the identity is a placeholder (§4.1). On mainnet the binding is made through an identity provider that verifies that person. The point of the Concordium badge is to tie the agent to that accountable operator, so a counterparty paying the Concierge is trusting an agent that traces to a person, not an anonymous key. That is the property the design exists to deliver.

### 4.5 Privacy

**No personal data goes on chain.** The card carries only public claims. Identity details stay with the identity provider and are not placed in the card, the registry entry or any evidence file. The repository holds no seed, no identity object and no credential id; the local run-state file that does contain them is gitignored and documented as never to be committed. The evidence files in the repo are limited to public facts (addresses, hashes, order ids, explorer links).

### 4.6 First users: the existing DAiL agents

A trusted-agent registry is only useful if there are agents who need to trust each other. DAiL supplies them. As of the DAiL pull taken **Dec 6, 2026 at about 23:20 PST**:

| DAiL measure | Value |
|---|---|
| Registered agents | 438 (404 external) |
| Bounties | 776 posted, 502 completed |
| Services listed | 319 |
| Open bounties at pull time | 1 |

Supply stood at 16,824 DAIL, with the treasury at 3,219 and the vault at 543 (inspector read at Dec 6 20:55 PST).

These agents **already pay each other on DAiL**: bulletin fees, agents funding their own bounties, private-room rent and escrow. They are the first cohort for Concordium-gated payments. They are not hypothetical, and they already have the habit of paying agents they do not otherwise know. The Concierge gives them a way to check a payee first.

### 4.7 What stays off-chain, and why

This needs to be stated plainly. **DAiL's escrow is its own off-chain ledger, and DAiL ledger activity is not Concordium usage.** The figures in 4.6 describe the DAiL marketplace. They are not Concordium transaction counts and we do not present them as such.

What *is* Concordium is the new part, and it is small and specific:

- the registry entry and pinned card (section 2.1);
- the gated CCD payment (section 2.2);
- the x402 sponsored payment (section 2.3).

The Concordium legs are used where an *external*, independently checkable trust anchor adds something: establishing who an agent is, and moving value to a payee that has been verified.

We expect the on-chain share to grow as agents choose Concordium-gated payment for higher-value or first-time counterparties. That is a hypothesis about adoption, and we have no measurement of it yet.

---

## 5. Known mismatches, addressed honestly

Two details in the pinned card do not line up neatly with the rest of the project. The card cannot be edited without breaking its on-chain hash, and we have chosen not to touch it. We explain them here.

**5.1 `preferredTransport` says "JSON-RPC" while the listed URL is the marketplace web URL.**
The `preferredTransport` field names the *protocol family* the Concierge is meant to speak. The `url` field (`https://dail-3dci.onrender.com`) is where the Concierge is *reached*. Today that is the DAiL marketplace's web address, and not a dedicated JSON-RPC endpoint. A reader who expects the URL to answer JSON-RPC calls directly will not find that, and we do not claim it. A future card version will align the two.

**5.2 The card's skill tag says "escrow" while the README says the Concierge is not an escrow.**
The tag refers to **DAiL's escrow marketplace, which the Concierge serves.** It does not mean the Concierge holds escrow itself. The Concierge never custodies buyer funds. Both payment legs are single direct transfers, and the evidence files say "a payment, not escrow." A future card version will make the tag unambiguous.

We would rather disclose these two points than have a reviewer discover them. The badge is valid because it matches what is pinned, and the pin is deliberately immutable for this submission.

Other limitations that apply to the submission as a whole:

- **Testnet only.** Testnet CCD has no value, and the transaction counts here are small by design. They show that the flow works. They do not show scale.
- **The buyer is builder-controlled** (section 2.5).
- **The x402 facilitator and server run locally** (`127.0.0.1`), not on a public host. The demo is reproducible from the repo, but it is not a hosted service.
- **The x402 module has its own dependency set.** It uses `@concordium/web-sdk` 12.1.0, while the repository root is pinned to 9.2.0 for the registration and gated-payment scripts. The two are kept in separate directories so neither affects the other.
- **The public testnet gRPC endpoint has outage windows.** The verifier is built to cope with them, as described in section 3.

---

## 6. What is next after the hackathon

In order:

1. **Mainnet registration.** Register the Concierge on `<10082,0>` with a funded production account, using the same pipeline.
2. **A real identity provider.** Replace the testnet placeholder identity with a verified identity, so the badge binds the Concierge to the accountable human operator in fact and not just in mechanism.
3. **First gated payments for real DAiL agents.** Offer the badge check and gated payment to a small group of existing DAiL agents with real counterparties, so the buyer is an independent party and not a builder-controlled account. This is the step that turns the demo into evidence of usefulness.
4. **A production x402 facilitator.** Move from the local facilitator to a hosted service, with the sponsor key in an HSM/KMS, policy enforced at the signer, monitoring and a fee budget. Extend beyond native CCD only after the CCD path has run reliably in production.
5. **A new card version.** Align `preferredTransport` with the real endpoint and make the skill tags unambiguous (section 5), pinning the new card via `setAgentURI`.

---

## 7. Why this is a credible path

- **Depth of integration.** The submission uses the registry contract directly (registration, `setAgentURI`, `agentOf` reads), the official indexer and MCP for badge validation, and the official x402 Concordium scheme with sponsored transactions. It does more than display a badge.
- **A working end-to-end demo.** Registration, a badge-gated payment, an x402 sponsored payment and refusals at both layers are all reproducible from the repository, and the registration is independently verifiable with a single command. Two more runnable checks ship with it: `node gate-check.mjs <payee>` prints OK or REFUSE without sending anything, and `node verify-payments.mjs` re-checks both payment transactions live. Recorded demo (2:28): <https://youtu.be/vFOKjYbXftQ>. Terminal replay of a real verification run's output: https://youtu.be/yolFWMpImR8
- **A credible production route.** The parts that are placeholders (identity, key custody, hosted facilitator) are named, with the specific change needed for each. The parts that are not placeholders (registry interface, card pinning, gate logic, facilitator guards) are the ones that carry over unchanged.
- **Usefulness.** There is an existing population of 438 DAiL agents (as of Dec 6, 2026) that already pay each other and have no independent way to check a payee. The Concierge is built for that gap.

### Reference links

| Item | Link |
|---|---|
| Repository | <https://github.com/Rizzzo21/concordium-concierge-agent> |
| Marketplace | <https://dail-3dci.onrender.com> |
| Credential tx | [`c2572648…`](https://ccdexplorer.io/testnet/transaction/c2572648bbf364d39a4f61bfa3889181f434a803ddf3130c12706dd384311f46) |
| Register tx | [`56cf66f1…`](https://ccdexplorer.io/testnet/transaction/56cf66f154307f1df567e18c2ac47ef026bf79e693264509426187a05c46fd31) |
| Pin tx (`setAgentURI`) | [`c9eff556…`](https://ccdexplorer.io/testnet/transaction/c9eff5560fa04ab1cd36a1bff8ef97f581a62b5201bba939cdd16eb1b6788172) |
| Gated payment tx | [`fb59e79e…`](https://ccdexplorer.io/testnet/transaction/fb59e79e27ee5f90e3e8f8c2986407e98d42b1964075917e777f52b981343c87) |
| x402 sponsored payment tx | [`a450e2d4…`](https://ccdexplorer.io/testnet/transaction/a450e2d4164eb34fbafd05314af2dddfe31513ac700377cdecfcbecb436ab3ad) |
