const { ChatError } = require('../errors');
const { createGemini } = require('./gemini');

// Providers accept user/assistant text turns and an AbortSignal, then return plain text.
function createProvider(env) {
  switch (env.AI_PROVIDER || 'gemini') {
    case 'gemini':
      return createGemini({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL });
    default:
      throw new ChatError('configuration_error', 503);
  }
}

module.exports = { createProvider };
