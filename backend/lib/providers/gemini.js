const { ChatError } = require('../errors');

const voiceInstructions = [
  'You are a conversational assistant speaking through an Alexa speaker.',
  'Answer in plain text with one to three short sentences, usually under 60 words.',
  'Avoid markdown, SSML, URLs and long lists. Use natural spoken phrasing.',
  'If a question is unclear, ask one short clarifying question. Do not invent facts.'
].join(' ');

function createGemini({ apiKey, model = 'gemini-3.1-flash-lite', fetchImpl = fetch }) {
  if (!apiKey || !/^[a-zA-Z0-9.-]+$/.test(model)) {
    throw new ChatError('configuration_error', 503);
  }

  return {
    async reply(messages, { signal }) {
      const response = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: voiceInstructions }] },
            contents: messages.map(({ role, text }) => ({
              role: role === 'assistant' ? 'model' : 'user',
              parts: [{ text }]
            })),
            generationConfig: {
  maxOutputTokens: 128,
  thinkingConfig: {
    thinkingLevel: 'MINIMAL'
  }
}
          })
        }
      );

      if (response.status === 429) throw new ChatError('rate_limited', 429);
      if (!response.ok) {
  const data = await response.json().catch(() => ({}));

  console.error('[GEMINI API ERROR]', {
    model: model,
    status: response.status,
    errorStatus: data.error?.status,
    errorCode: data.error?.code
  });

  throw new ChatError('provider_unavailable', 502);
}

      const data = await response.json();
      const candidate = data.candidates?.[0];
      if (!candidate || !['STOP', 'MAX_TOKENS'].includes(candidate.finishReason)) {
        throw new ChatError('no_reply', 422);
      }
      const reply = (candidate.content?.parts ?? [])
        .filter(part => !part.thought && typeof part.text === 'string')
        .map(part => part.text)
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!reply) throw new ChatError('no_reply', 422);
      if (reply.length <= 600) return reply;
      return reply.slice(0, 600).replace(/\s+\S*$/, '') + '…';
    }
  };
}

module.exports = { createGemini };
