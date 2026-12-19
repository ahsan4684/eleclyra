import { LIMITS } from '../security/limits.ts';

export const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages';
export const DEFAULT_AI_MODEL = 'claude-sonnet-5-5';

export interface AiChatOptions {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  signal?: AbortSignal;
  /** Injected in tests */
  fetchImpl?: typeof fetch;
}

/**
 * One request to the Claude API straight from the browser, with the user's own key. Nothing goes to any other server.
 * Returns the text of the reply or throws an Error with a message that is fit to show.
 */
export async function askClaude(opts: AiChatOptions): Promise<string> {
  const key = opts.apiKey.trim();
  if (!/^[\x21-\x7e]{20,300}$/.test(key)) throw new Error('Paste your API key first (it starts with "sk-ant-").');
  const model = opts.model.trim();
  if (!/^[A-Za-z0-9._:-]{3,80}$/.test(model)) throw new Error('The model name looks wrong.');

  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(ANTHROPIC_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: 16000,
        system: opts.system,
        messages: [{ role: 'user', content: opts.user }],
      }),
      signal: opts.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw new Error('Cancelled.');
    throw new Error('Could not reach the AI service. Check your internet connection.');
  }

  const text = await res.text();
  if (text.length > LIMITS.maxRemoteJsonBytes * 8) throw new Error('The AI reply was too large.');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`The AI service sent something unexpected (status ${res.status}).`);
  }
  const rec = body as { content?: Array<{ type?: string; text?: string }>; error?: { message?: string }; stop_reason?: string };
  if (!res.ok) {
    if (res.status === 401) throw new Error('The API key was refused. Check that you pasted it correctly.');
    if (res.status === 429) throw new Error('Too many requests or the key has no credit left. Try again later.');
    throw new Error(`The AI service returned an error (${res.status}): ${String(rec.error?.message ?? 'unknown').slice(0, 300)}`);
  }
  const out = (rec.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
  if (!out) throw new Error('The AI sent an empty reply.');
  if (rec.stop_reason === 'max_tokens') throw new Error('The reply was cut off because it was too long. Ask for a smaller circuit.');
  return out;
}
