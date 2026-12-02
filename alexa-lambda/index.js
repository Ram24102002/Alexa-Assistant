const https = require('node:https');

const CONFIG_ID = 'smart-assistant#backend-config';
const REPROMPT = 'What would you like to ask?';
const FALLBACK = 'I couldn’t reach the assistant just now. Please try again.';
const RATE_LIMIT = 'The assistant has reached its usage limit. Please try again later.';

async function loadConfig() {
  if (process.env.CHAT_BACKEND_URL && process.env.CHAT_SHARED_SECRET) {
    return { url: process.env.CHAT_BACKEND_URL, secret: process.env.CHAT_SHARED_SECRET };
  }

  const table = process.env.DYNAMODB_PERSISTENCE_TABLE_NAME;
  const region = process.env.DYNAMODB_PERSISTENCE_REGION;
  if (!table || !region) throw new Error('Missing hosted configuration');

  // Reuse the AWS SDK v2 available to the hosted Node.js 16 skill.
  const AWS = require('aws-sdk');
  const db = new AWS.DynamoDB({
    region, maxRetries: 0, httpOptions: { connectTimeout: 500, timeout: 900 }
  });
  const request = db.getItem({
    TableName: table,
    Key: { id: { S: CONFIG_ID } },
    ConsistentRead: true
  });
  const timer = setTimeout(() => request.abort(), 1100);
  try {
    const { Item } = await request.promise();
    return { url: Item?.backendUrl?.S, secret: Item?.sharedSecret?.S };
  } finally {
    clearTimeout(timer);
  }
}

function requestChat(config, messages, timeoutMs) {
  const url = new URL(config.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/api/chat' || !/^[a-f0-9]{64}$/.test(config.secret || '')) {
    throw new Error('Invalid backend configuration');
  }

  const body = JSON.stringify({ messages });
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.secret}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 8192) {
          request.destroy(new Error('Backend response too large'));
        } else {
          chunks.push(chunk);
        }
      });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200) return resolve({ status: response.statusCode });
        try {
          const { reply } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (typeof reply !== 'string' || !reply.trim() || reply.length > 601) {
            throw new Error('Invalid reply');
          }
          resolve({ status: 200, reply });
        } catch (error) {
          reject(error);
        }
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('Backend timeout')), timeoutMs);
    request.on('error', reject);
    request.on('close', () => clearTimeout(timer));
    request.end(body);
  });
}

function respond(text, end = false, history = []) {
  const response = {
    outputSpeech: { type: 'PlainText', text },
    shouldEndSession: end
  };
  if (!end) response.reprompt = { outputSpeech: { type: 'PlainText', text: REPROMPT } };
  return { version: '1.0', sessionAttributes: { smartAssistantHistory: history }, response };
}

function createHandler({ getConfig = loadConfig, chat = requestChat } = {}) {
  return async function handler(event, context) {
    const started = Date.now();
    const request = event?.request;
    const history = Array.isArray(event?.session?.attributes?.smartAssistantHistory)
      ? event.session.attributes.smartAssistantHistory.slice(-6) : [];

    if (request?.type === 'SessionEndedRequest') return { version: '1.0', response: {} };
    if (request?.type === 'LaunchRequest') return respond(REPROMPT);
    const intent = request?.intent;
    if (['AMAZON.StopIntent', 'AMAZON.CancelIntent'].includes(intent?.name)) {
      return respond('Goodbye.', true);
    }
    if (intent?.name !== 'ChatIntent') {
      return respond('You can say, ask me why the sky is blue.', false, history);
    }

    const question = intent.slots?.question?.value?.trim();
    if (!question) return respond(REPROMPT, false, history);
    if (question.length > 1000) return respond('Please ask a shorter question.', false, history);

    const messages = [...history, { role: 'user', text: question }];
    try {
      const config = await getConfig();
      const remaining = Math.min(
        6200 - (Date.now() - started),
        (context?.getRemainingTimeInMillis?.() ?? Infinity) - 300
      );
      if (remaining <= 0) return respond(FALLBACK, false, history);
      const result = await chat(config, messages, remaining);
      if (result.status === 429) return respond(RATE_LIMIT, false, history);
      if (result.status === 422) {
        return respond('I couldn’t answer that. Try asking a different way.', false, history);
      }
      if (result.status !== 200) return respond(FALLBACK, false, history);
      const nextHistory = [...messages, { role: 'assistant', text: result.reply }].slice(-6);
      return respond(result.reply, false, nextHistory);
    } catch {
      return respond(FALLBACK, false, history);
    }
  };
}

exports.handler = createHandler();
exports.createHandler = createHandler;
