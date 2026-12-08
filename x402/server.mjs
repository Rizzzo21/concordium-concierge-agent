// x402 RESOURCE SERVER for the DAiL Concierge demo — ONE paid route, Concordium testnet, native CCD.
//
//   GET /fulfil?order=<ORDER_ID>   -> 402 with PaymentRequirements until a valid payment is attached;
//                                     then verifies via the facilitator, runs the handler, settles,
//                                     and returns a fulfilment record citing the settled tx hash.
//
// payTo = the Concierge account; asset CCD; extra.feePayer is injected from the facilitator's /supported
// (the Concierge address) by ExactConcordiumScheme.enhancePaymentRequirements. The server does not touch
// any key: it only talks to the facilitator over HTTP.
//
// Env: SERVER_PORT (4022)  FACILITATOR_URL (http://127.0.0.1:4021)  PAY_AMOUNT_CCD (1)
//
// "authorization" payment flow (the scheme default): verify -> handler -> settle. The order is marked
// fulfilled in memory only after settlement succeeded; a repeat request for a fulfilled order gets 409.
import { createServer } from 'node:http';
import { x402ResourceServer, HTTPFacilitatorClient, x402HTTPResourceServer } from '@x402/core/server';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import { NETWORK, ASSET, EV, REGISTRY, ORDER_RE, parseMicro, sendJson, explorerTx, log } from './common.mjs';

const PORT = Number(process.env.SERVER_PORT ?? 4022);
const FACILITATOR_URL = process.env.FACILITATOR_URL ?? 'http://127.0.0.1:4021';
const AMOUNT_STR = (process.env.PAY_AMOUNT_CCD ?? '1').trim();
const AMOUNT_MICRO = parseMicro(AMOUNT_STR);

const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR_URL }))
  .register(NETWORK, new ExactConcordiumScheme());

const routes = {
  'GET /fulfil': {
    accepts: {
      scheme: 'exact',
      network: NETWORK,
      payTo: EV.address, // the Concierge
      price: { amount: AMOUNT_MICRO.toString(), asset: ASSET }, // atomic units (microCCD), explicit asset: no USD fallback
      maxTimeoutSeconds: 120, // keeps the tx expiry well inside the facilitator's 600 s limit
    },
    description: `DAiL Concierge demo order fulfilment (${AMOUNT_STR} CCD, native CCD, sponsored by the Concierge facilitator)`,
    mimeType: 'application/json',
  },
};

const http = new x402HTTPResourceServer(resourceServer, routes);
await http.initialize(); // fetches facilitator /supported (so the facilitator must already be running) and validates the route

const fulfilled = new Map(); // orderId -> record (in memory; demo only)

function adapterFor(req, url) {
  return {
    getHeader: (n) => { const v = req.headers[n.toLowerCase()]; return Array.isArray(v) ? v[0] : v; },
    getMethod: () => req.method,
    getPath: () => url.pathname,
    getUrl: () => `http://${req.headers.host ?? 'localhost'}${req.url}`,
    getAcceptHeader: () => String(req.headers.accept ?? ''),
    getUserAgent: () => String(req.headers['user-agent'] ?? ''),
    getQueryParams: () => Object.fromEntries(url.searchParams),
    getQueryParam: (n) => url.searchParams.get(n) ?? undefined,
  };
}

function sendInstructions(res, ins) {
  const body = ins.body === undefined ? '' : (typeof ins.body === 'string' ? ins.body : JSON.stringify(ins.body));
  const headers = { ...ins.headers };
  if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = ins.isHtml ? 'text/html' : 'application/json';
  res.writeHead(ins.status, headers);
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, payTo: EV.address, network: NETWORK });
    if (url.pathname !== '/fulfil') return sendJson(res, 404, { error: 'not found' });

    const order = url.searchParams.get('order') ?? '';
    if (!ORDER_RE.test(order)) return sendJson(res, 400, { error: 'order must match [A-Za-z0-9._-]{1,100}' });
    if (fulfilled.has(order)) return sendJson(res, 409, { error: 'order already fulfilled', record: fulfilled.get(order) });

    const adapter = adapterFor(req, url);
    const context = { adapter, path: url.pathname, method: req.method, paymentHeader: adapter.getHeader('payment-signature') ?? adapter.getHeader('x-payment') };
    const result = await http.processHTTPRequest(context);

    if (result.type === 'payment-error') return sendInstructions(res, result.response);
    if (result.type === 'no-payment-required') return sendJson(res, 500, { error: 'route unexpectedly unprotected' });

    // payment-verified: settle (the facilitator sponsors, submits and waits for finalization), THEN fulfil.
    const settled = await http.processSettlement(result.paymentPayload, result.paymentRequirements, result.declaredExtensions, { request: context });
    if (!settled.success) {
      log('server', 'settlement FAILED:', settled.errorReason);
      return sendInstructions(res, settled.response);
    }
    const record = {
      orderId: order,
      status: 'fulfilled',
      amountCcd: AMOUNT_STR,
      amountMicroCcd: AMOUNT_MICRO.toString(),
      payee: EV.address,
      payer: settled.payer,
      badge: EV.badge,
      registry: REGISTRY,
      network: settled.network,
      txHash: settled.transaction,
      explorer: explorerTx(settled.transaction),
      fulfilledAt: new Date().toISOString(),
      note: 'x402 exact scheme, native CCD, sponsored by the Concierge facilitator — not escrow, not PLT',
    };
    fulfilled.set(order, record);
    log('server', `order ${order} fulfilled, tx ${settled.transaction}`);
    sendJson(res, 200, record, settled.headers);
  } catch (e) {
    log('server', 'error:', String(e.message).slice(0, 300));
    sendJson(res, 500, { error: String(e.message).slice(0, 300) });
  }
});
server.listen(PORT, '127.0.0.1', () => log('server', `listening on http://127.0.0.1:${PORT} | GET /fulfil?order=<id> | ${AMOUNT_STR} CCD -> ${EV.address} | facilitator ${FACILITATOR_URL}`));
