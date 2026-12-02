const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHandler: backendHandler } = require('../backend/api/chat');
const { createGemini } = require('../backend/lib/providers/gemini');
const { createHandler: alexaHandler } = require('../alexa-lambda');

const secret = 'a'.repeat(64);
const messages = [{ role: 'user', text: 'What is Saturn?' }];

async function call(handler, body, token = secret, method = 'POST') {
  const req = Object.assign(Readable.from([body]), {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }
  });
  const res = { setHeader() {}, end(value) { this.body = JSON.parse(value); } };
  await handler(req, res);
  return { status: res.statusCode, body: res.body };
}

test('endpoint checks method, credentials, body size and role order before invoking provider', async () => {
  let calls = 0;
  const handler = backendHandler({
    env: { CHAT_SHARED_SECRET: secret },
    providerFactory: () => ({ reply: async input => {
      calls++;
      assert.deepEqual(input, messages);
      return 'Saturn is a planet.';
    } })
  });
  const valid = JSON.stringify({ messages });
  assert.equal((await call(handler, valid, secret, 'GET')).status, 405);
  assert.equal((await call(handler, valid, 'b'.repeat(64))).status, 401);
  assert.equal((await call(handler, 'a'.repeat(21000))).status, 413);
  assert.equal((await call(handler, '{')).status, 400);
  assert.equal((await call(handler, JSON.stringify({ messages: [{ role: 'assistant', text: 'Hi' }] }))).status, 400);
  assert.equal(calls, 0);
  assert.deepEqual(await call(handler, valid), {
    status: 200, body: { reply: 'Saturn is a planet.' }
  });
  assert.equal(calls, 1);
});

test('Gemini maps conversation roles, filters thoughts and handles quota and blocked replies', async () => {
  let response = {
    ok: true,
    json: async () => ({ candidates: [{
      finishReason: 'STOP',
      content: { parts: [{ thought: true, text: 'hidden' }, { text: 'It has rings.' }] }
    }] })
  };
  const signal = new AbortController().signal;
  const provider = createGemini({
    apiKey: 'test-only',
    fetchImpl: async (url, options) => {
      assert.match(url, /gemini-3\.1-flash-lite:generateContent$/);
      assert.equal(options.headers['x-goog-api-key'], 'test-only');
      assert.equal(options.signal, signal);
      assert.deepEqual(JSON.parse(options.body).contents.map(turn => turn.role), ['user', 'model', 'user']);
      return response;
    }
  });
  const turns = [...messages, { role: 'assistant', text: 'A planet.' }, { role: 'user', text: 'Does it have rings?' }];
  assert.equal(await provider.reply(turns, { signal }), 'It has rings.');
  response = { status: 429 };
  await assert.rejects(provider.reply(turns, { signal }), { code: 'rate_limited' });
  response = { ok: true, json: async () => ({ promptFeedback: { blockReason: 'SAFETY' } }) };
  await assert.rejects(provider.reply(turns, { signal }), { code: 'no_reply' });
});

test('endpoint maps provider cancellation to a timeout without exposing error details', async () => {
  const handler = backendHandler({
    env: { CHAT_SHARED_SECRET: secret },
    timeoutMs: 5,
    providerFactory: () => ({ async reply(input, { signal }) {
      const { setTimeout } = require('node:timers/promises');
      await setTimeout(1000, null, { signal });
    } })
  });
  assert.deepEqual(await call(handler, JSON.stringify({ messages })), {
    status: 504, body: { error: 'provider_timeout' }
  });
});

function chatEvent(question, attributes = {}) {
  return { session: { attributes }, request: { type: 'IntentRequest', intent: {
    name: 'ChatIntent', slots: { question: { value: question } }
  } } };
}

test('Alexa sends follow-up context, bounds memory and preserves it on errors', async () => {
  let sent;
  let status = 200;
  const handler = alexaHandler({
    getConfig: async () => ({}),
    chat: async (config, turns, timeout) => {
      sent = turns;
      assert.ok(timeout > 0 && timeout <= 6200);
      return { status, reply: 'Saturn has rings.' };
    }
  });
  let response = await handler(chatEvent('Tell me about Saturn.'));
  for (let i = 0; i < 5; i++) {
    response = await handler(chatEvent('What about its rings?', response.sessionAttributes));
  }
  assert.equal(sent.length, 7);
  assert.equal(sent[1].text, 'Saturn has rings.');
  assert.equal(response.sessionAttributes.smartAssistantHistory.length, 6);
  assert.equal(response.response.outputSpeech.type, 'PlainText');
  status = 429;
  const limited = await handler(chatEvent('How big are they?', response.sessionAttributes));
  assert.match(limited.response.outputSpeech.text, /usage limit/);
  assert.deepEqual(limited.sessionAttributes, response.sessionAttributes);
  const ended = await handler({ request: { intent: { name: 'AMAZON.StopIntent' } } });
  assert.equal(ended.response.shouldEndSession, true);
});

test('Alexa gives a fallback when the remaining time is too short', async () => {
  const handler = alexaHandler({
    getConfig: async () => ({}),
    chat: async () => assert.fail('Should not call backend')
  });
  const result = await handler(chatEvent('Hello'), { getRemainingTimeInMillis: () => 200 });
  assert.match(result.response.outputSpeech.text, /try again/);
});
