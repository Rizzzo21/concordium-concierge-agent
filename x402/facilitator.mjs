// x402 FACILITATOR for the DAiL Concierge demo — Concordium testnet, native CCD, "exact" scheme.
//
// WHAT THIS IS: the sponsor. It verifies a buyer's partially-signed V1 sponsored transfer, adds the
// sponsor signature, submits it, and waits for finalization. The sponsor (fee payer) is the registered
// Concierge account, so the Concierge pays the network fee. Native CCD only — no PLT.
// It is a LOCAL demo service (binds 127.0.0.1) and is not deployed anywhere.
//
// Endpoints:  GET /supported   POST /verify   POST /settle   (x402 v2 facilitator wire format)
// Env:        FACILITATOR_PORT (4021)   CONCIERGE_SEED_FILE (~/.config/concordium-concierge/seed)
//             MAX_SPONSOR_CCD (5)  — the sponsor refuses to settle anything above this amount
//
// Safety guard (not part of the SDK): onBeforeSettle aborts unless the payment is native CCD, to the
// Concierge's own address, and <= MAX_SPONSOR_CCD. The facilitator never sponsors a transfer to anyone else.
import { createServer } from 'node:http';
import { x402Facilitator } from '@x402/core/facilitator';
import { ExactConcordiumScheme } from '@x402/concordium/exact/facilitator';
import { toConcordiumFacilitatorSigner, getConcordiumGrpcUrl, parseGrpcUrl } from '@x402/concordium';
import { NETWORK, ASSET, EV, CONCIERGE_SEED_FILE, readSeed, signingKeyHex, parseMicro, readJsonBody, sendJson, log } from './common.mjs';

const PORT = Number(process.env.FACILITATOR_PORT ?? 4021);
const MAX_MICRO = parseMicro(process.env.MAX_SPONSOR_CCD ?? '5');
const SPONSOR = EV.address; // the Concierge account (public fact from evidence/results.public.json)

const [host, port] = parseGrpcUrl(getConcordiumGrpcUrl(NETWORK));
const signer = toConcordiumFacilitatorSigner(SPONSOR, signingKeyHex(readSeed(CONCIERGE_SEED_FILE, 'Concierge')), { host, port, useTls: true, network: NETWORK });
if (signer.getAddress() !== SPONSOR) throw new Error('facilitator signer address differs from the Concierge address');

const facilitator = new x402Facilitator()
  .register(NETWORK, new ExactConcordiumScheme({ signer, requireFinalization: true, finalizationTimeoutMs: 90_000 }))
  .onBeforeSettle(async ({ requirements }) => {
    if (requirements.asset !== ASSET) return { abort: true, reason: 'sponsor_only_sponsors_native_ccd' };
    if (requirements.payTo !== SPONSOR) return { abort: true, reason: 'sponsor_only_sponsors_payments_to_the_concierge' };
    let amt; try { amt = BigInt(requirements.amount); } catch { return { abort: true, reason: 'bad_amount' }; }
    if (amt <= 0n || amt > MAX_MICRO) return { abort: true, reason: 'amount_above_sponsor_cap' };
  })
  .onAfterSettle(async ({ result }) => log('facilitator', 'settled', result.success ? result.transaction : `FAILED ${result.errorReason}`));

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (req.method === 'GET' && path === '/supported') return sendJson(res, 200, facilitator.getSupported());
    if (req.method === 'GET' && path === '/health') return sendJson(res, 200, { ok: true, sponsor: SPONSOR, network: NETWORK });
    if (req.method === 'POST' && (path === '/verify' || path === '/settle')) {
      const { paymentPayload, paymentRequirements } = await readJsonBody(req);
      if (!paymentPayload || !paymentRequirements) return sendJson(res, 400, { error: 'paymentPayload and paymentRequirements required' });
      if (path === '/verify') {
        let r;
        try { r = await facilitator.verify(paymentPayload, paymentRequirements); }
        catch (e) { r = { isValid: false, invalidReason: 'facilitator_error', invalidMessage: String(e.message).slice(0, 300) }; }
        log('facilitator', 'verify ->', r.isValid ? 'VALID' : `INVALID ${r.invalidReason}`);
        return sendJson(res, 200, r);
      }
      let r;
      try { r = await facilitator.settle(paymentPayload, paymentRequirements); }
      catch (e) { r = { success: false, errorReason: 'facilitator_error', errorMessage: String(e.message).slice(0, 300), transaction: '', network: NETWORK }; }
      return sendJson(res, 200, r);
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    sendJson(res, 400, { error: String(e.message).slice(0, 300) });
  }
});
server.listen(PORT, '127.0.0.1', () => log('facilitator', `listening on http://127.0.0.1:${PORT} | sponsor ${SPONSOR} | network ${NETWORK} | cap ${MAX_MICRO} microCCD`));
