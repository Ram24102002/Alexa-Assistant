const { timingSafeEqual } = require('node:crypto');
const { ChatError } = require('../lib/errors');
const { createProvider } = require('../lib/providers');

const MAX_BODY_BYTES = 20 * 1024;

async function readMessages(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ChatError('unsupported_media_type', 415);
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new ChatError('request_too_large', 413);
    chunks.push(bytes);
  }

  let messages;
  try {
    ({ messages } = JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new ChatError('invalid_request', 400);
  }

  const valid = Array.isArray(messages) && messages.length <= 7 &&
    messages.length % 2 === 1 && messages.every((turn, index) =>
      turn?.role === (index % 2 === 0 ? 'user' : 'assistant') &&
      typeof turn.text === 'string' && turn.text.trim() && turn.text.length <= 1000
    );
  if (!valid) throw new ChatError('invalid_request', 400);
  return messages.map(({ role, text }) => ({ role, text: text.trim() }));
}

function createHandler({ env = process.env, providerFactory = createProvider, timeoutMs = 5000 } = {}) {
  return async function chat(req, res) {
    function send(status, body) {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(405, { error: 'method_not_allowed' });
    }

    const secret = env.CHAT_SHARED_SECRET;
    if (!/^[a-f0-9]{64}$/.test(secret || '')) {
      return send(503, { error: 'configuration_error' });
    }
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    if (!token || !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(secret, 'hex'))) {
      return send(401, { error: 'unauthorized' });
    }

    let signal;
    try {
      const messages = await readMessages(req);
      signal = AbortSignal.timeout(timeoutMs);
      const reply = await providerFactory(env).reply(messages, { signal });
      return send(200, { reply });
    } catch (error) {
      if (signal?.aborted) return send(504, { error: 'provider_timeout' });
      if (error instanceof ChatError) return send(error.status, { error: error.code });
      return send(502, { error: 'provider_unavailable' });
    }
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;
