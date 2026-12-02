# Smart Assistant for Echo Dot

Alexa sends a question and up to three earlier question-and-answer pairs to a Vercel function over HTTPS. The function uses Gemini and returns short, plain-text replies for Alexa to read aloud. History lives in Alexa session attributes and resets when you reopen the skill. The Alexa-hosted DynamoDB table can hold the backend connection settings.

## Project layout

- `backend/api/chat.js` handles authenticated `POST /api/chat` requests.
- `backend/lib/providers/` contains the provider selection and Gemini adapter.
- `alexa-lambda/index.js` exports the skill handler for Alexa-hosted Node.js 16.
- `test/chat.test.js` exercises the endpoint, provider, and Alexa handler with mocks.

Run `node --test` from the repository root with Node.js 22 or later. The tests require no dependencies, credentials, or network access.

## Deploy on Vercel Hobby

Perform these steps when you are ready to deploy.

1. Check that your Vercel account is on Hobby and that your Gemini API project in Google AI Studio is on the Free tier with Cloud Billing disabled. The default model is `gemini-3.1-flash-lite`. Verify that the model is still available to your project on the free tier before deploying or changing it. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)
2. From `backend/`, run `npx vercel link` and link to the target Hobby project, or create one during linking. For a Git import, set **Root Directory** to `backend` and **Framework Preset** to **Other**. For the CLI workflow, keep the project root at the linked directory. The project uses Node.js 22 and the Dublin region to be close to the hosted resources in Ireland. [Vercel CLI](https://vercel.com/docs/cli) · [Vercel regions](https://vercel.com/docs/regions)
3. Generate a 32-byte random value directly into your Windows clipboard with `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" | Set-Clipboard`. Paste it into Vercel **Settings > Environment Variables** as the sensitive Production variable `CHAT_SHARED_SECRET`. Use the same value during Alexa configuration, then clear the clipboard and any clipboard history that captured it. Add your existing Gemini key as the sensitive Production variable `GEMINI_API_KEY`. Optional settings are `AI_PROVIDER=gemini` and `GEMINI_MODEL=gemini-3.1-flash-lite`. [Vercel environment variables](https://vercel.com/docs/environment-variables)
4. From `backend/`, run `npx vercel --prod`. Use the stable HTTPS production domain for `/api/chat`. Confirm that a POST with no Authorization header receives HTTP 401 from the function. If Vercel Deployment Protection intercepts it, check that the production domain is reachable from Alexa while retaining the function's bearer authentication.

## Connect the Alexa-hosted skill

1. In the Alexa developer console, open the existing skill and go to **Code > Database**. Open the hosted table `f2a8983b-8297-4166-8bce-56e156e8bee5` in Ireland (`eu-west-1`). Confirm the table has a string partition key named `id`. Create a separate item with these three String attributes. [Alexa-hosted DynamoDB](https://developer.amazon.com/en-US/docs/alexa/hosted-skills/alexa-hosted-skills-session-persistence.html)

   | Attribute | Value |
   | --- | --- |
   | `id` | `smart-assistant#backend-config` |
   | `backendUrl` | Your production HTTPS URL ending in `/api/chat` |
   | `sharedSecret` | The same 64-character hex value in Vercel |

   The skill reads the table name and region from Alexa's managed environment. This path uses the AWS SDK v2 available on Node.js 16, or the skill's existing `aws-sdk` dependency. For a separately managed Lambda, you can instead set `CHAT_BACKEND_URL` and `CHAT_SHARED_SECRET` in its environment and bypass DynamoDB.

2. Copy `alexa-lambda/index.js` into the hosted project's `lambda/index.js`. If the existing file contains handlers you want to keep, merge the chat flow and session handling into its existing handler before deploying. Keep the existing package and interaction model. If you already run a DynamoDB connectivity test in that handler, remove the test from the live request path to save time and avoid extra writes.
3. In **Build**, check that the invocation name is `smart assistant` and `ChatIntent` contains `question` of type `AMAZON.SearchQuery`. Add sample utterances such as `ask me {question}` and `question about {question}` if needed. Keep `AMAZON.StopIntent` and `AMAZON.CancelIntent`. Save and build the model after edits. [SearchQuery slot reference](https://developer.amazon.com/en-US/docs/alexa/custom-skills/slot-type-reference.html#amazonsearchquery)
4. In **Code**, save and deploy the Lambda when ready. In **Test**, enable testing in **Development**. Try “open smart assistant”, “ask me what Saturn is known for”, and “ask me how many rings it has” in one session. Then say “stop” and reopen the skill to check that a new session starts fresh. Repeat on the Echo Dot signed into the developer account and configured for the skill's locale. [Alexa-hosted skill setup](https://developer.amazon.com/en-US/docs/alexa/hosted-skills/alexa-hosted-skills-create.html)

## Limits, privacy, and errors

- The shared bearer token is checked before the body is read. HTTPS protects it in transit, and the function uses a constant-time comparison for valid-format tokens. A leaked token can be reused until rotated. Anyone with sufficient Vercel or DynamoDB access can retrieve or use the corresponding credential. DynamoDB encryption at rest protects stored data at the storage layer. Rotate by replacing the Vercel variable, redeploying, and updating the DynamoDB item. Expect a brief chat outage during the switch.
- The public endpoint can receive unauthenticated traffic that consumes Vercel quota. Authentication gates Gemini calls. The app has no separate distributed rate limiter, so keep the Alexa skill in development for personal use and monitor Hobby and Gemini usage. A Gemini 429 produces a spoken quota message and the app makes no automatic retry. [Alexa hosted quotas](https://developer.amazon.com/en-GB/docs/alexa/hosted-skills/usage-limits.html)
- Alexa and Gemini receive the conversation text. Google may use free-tier content to improve its products under its terms. Avoid sensitive questions. The application emits no credential or conversation logs, and Vercel responses use `Cache-Control: no-store`. [Gemini API terms](https://ai.google.dev/gemini-api/terms)
- Gemini gets a four-second deadline. Alexa budgets up to 6.2 seconds total for configuration and the backend round trip, with additional headroom for the Lambda runtime's remaining time. A cold start or network delay can still use up Alexa's roughly eight-second response window. The handler reprompts on recoverable failures and keeps the previous conversation context. [Alexa latency guidance](https://developer.amazon.com/en-US/blogs/alexa/alexa-skills-kit/2019/10/tips-for-developing-high-performance-alexa-skills1)

To extend to OpenAI or Claude, add an adapter implementing `reply(messages, { signal })` and register it in `backend/lib/providers/index.js`. Keep provider credentials in Vercel and map provider failures to the existing chat error codes. Verify pricing before enabling another provider.
