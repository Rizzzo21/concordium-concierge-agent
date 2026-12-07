// DAiL Concierge — configuration. All values come from the environment.
// No secrets live here and no secret is ever written into the repo.
//
// Required before registration:
//   CONCIERGE_GH_OWNER   GitHub owner of the public repo (Tommy creates it)
//   CONCIERGE_GH_REPO    GitHub repo name (e.g. concordium-concierge-agent)
//
// Optional:
//   CONCIERGE_URL        Public URL for the Concierge card's `url` field.
//                        Tommy's call (WINNING_PLAN §10.9). Until it is set the
//                        card carries an explicit placeholder — do not ship the
//                        card with the placeholder as if it were real.
//   CONCIERGE_SEED_FILE  Where the fresh seed lives. Default is OUTSIDE the
//                        repo (~/.config/concordium-concierge/seed). The seed is
//                        never written into run_results.json and never committed.
import { homedir } from 'node:os';
import { join } from 'node:path';

export const GH_OWNER = process.env.CONCIERGE_GH_OWNER ?? '';
export const GH_REPO = process.env.CONCIERGE_GH_REPO ?? '';
export const CONCIERGE_URL =
  process.env.CONCIERGE_URL ?? 'https://concierge-url-not-set.example';
export const SEED_FILE =
  process.env.CONCIERGE_SEED_FILE ??
  join(homedir(), '.config', 'concordium-concierge', 'seed');

// Lean pipeline: register directly on the canonical CIS-8004 testnet registry.
// No DeployModule / InitContract — the module already exists on testnet and
// <12802,0> is the instance the official agent-registry indexer watches.
export const REGISTRY = { index: '12802', subindex: '0' };
// CIS-8 registry the badge extension points at (carried over from the
// reference implementation's card; the MCP get-badge-JSON is authoritative).
export const CIS8 = { index: '12801', subindex: '0' };

export const REPO_URL = `https://github.com/${GH_OWNER}/${GH_REPO}`;
export const CARD_RAW_URL = `https://raw.githubusercontent.com/${GH_OWNER}/${GH_REPO}/main/agent-card.json`;

// Throws unless the repo identity is configured. Called by register.mjs only;
// verify.mjs reads the card URL from run_results.json instead.
export function requireRepo() {
  if (!GH_OWNER || !GH_REPO) {
    throw new Error(
      'CONCIERGE_GH_OWNER and CONCIERGE_GH_REPO must be set (the public repo ' +
        'Tommy creates). See README.md.',
    );
  }
}

export function urlIsPlaceholder() {
  return CONCIERGE_URL === 'https://concierge-url-not-set.example';
}
