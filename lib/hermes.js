// Minimal client for Hermes' OpenAI Responses endpoint (POST /v1/responses,
// stream: true). Hermes keeps the history server-side under `conversation`.

// Splits an SSE byte stream into { event, data } frames. Lines starting with
// ':' are Hermes keepalives and are skipped.
function createSseParser(onFrame) {
  let buffer = '';
  let event = '';
  let data = [];

  function flush() {
    if (data.length) onFrame({ event: event || 'message', data: data.join('\n') });
    event = '';
    data = [];
  }

  return (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (line === '') flush();
      else if (line.startsWith(':')) continue;
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
  };
}

// Added to your Hermes agent's system prompt for every glasses request
// (Hermes treats `instructions` as an ephemeral system prompt), so the
// agent's own settings don't need changing for the glasses.
export const GLASSES_INSTRUCTIONS = [
  "You are replying on the user's Rokid smart glasses: a small monochrome display, and replies are read aloud.",
  'Always reply in Korean unless the user writes in another language.',
  'Keep replies VERY short: one to three short sentences. No markdown, lists or tables unless the user asks.',
  'Start with a lead sentence of at most 10 characters (e.g. "네, 확인했어요."), then add detail only if it matters.',
  "The user's messages are speech-to-text, so expect misheard, missing or cut-off words. Work out the likely meaning.",
  'If you have to assume what the user meant, say so in a few words at the very start (e.g. "Assuming you meant X: ..."). If it is unclear and it matters, ask one short question instead of guessing.',
  'Be quick: as few tool calls as possible, and do not explore.',
].join(' ');

// Ceiling for one streamed reply. Ink's fetch ignores the init `timeout`
// option (it is not in its contract), so askHermes enforces this itself below.
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

// A candidate that cannot be reached must not eat the reply budget, but this
// timer only guards the pre-header phase: once the response starts, the request
// timer above takes over.
// 1.3.5: 1500 → 6000 ms. 1.5 s was too tight and caused the very failure it was
// meant to prevent — the gateway sends SSE headers with its FIRST event, so a
// turn that legitimately takes ~3 s to start was aborted client-side before a
// single byte arrived (`0 bytes` in the server log, `Cannot write to closing
// transport`). An unreachable host fails fast anyway (ECONNREFUSED, ~1 ms), so a
// generous timeout here costs almost nothing and only the black-hole case waits.
const CONNECT_TIMEOUT_MS = 6000;

// Marks the app in the server log, so a request can be attributed to the
// glasses (and not to a probe or another client).
const CLIENT_HEADER = 'X-Glasses-Client';
const CLIENT_ID = 'rokid-hermes-app';

// The base URL that answered most recently, for the "on screen" indicator.
let lastEndpoint = '';
// The base URL being tried right now. Kept separately from lastEndpoint so a
// failed turn can still show WHICH endpoint failed (1.3.6: the label used to
// only update after a successful reply, so on a stream error the screen showed
// a bare version with no route at all).
let lastAttempt = '';

export function getLastEndpoint() {
  return lastEndpoint;
}

export function getLastAttempt() {
  return lastAttempt;
}

// Endpoints to try, in order: whatever answered last time first, then the
// configured base and its fallbacks. Reordering by the last success means only
// the first turn of a session pays for finding the working hop — later turns go
// straight to it instead of re-testing an endpoint that just failed.
export function endpointsFor(config) {
  const list = [];
  const push = (url) => {
    if (typeof url === 'string' && url && !list.includes(url)) list.push(url);
  };
  if (lastEndpoint) push(lastEndpoint);
  push(config.HERMES_URL);
  const fallbacks = config.HERMES_FALLBACKS;
  if (Array.isArray(fallbacks)) for (const url of fallbacks) push(url);
  return list;
}

// One attempt: resolves with the streaming response, or throws so the caller
// can move on to the next endpoint. The controller it returns stays wired to
// the caller's signal, so cancelling still stops the request.
async function openStream(base, config, input, signal) {
  lastAttempt = base;
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else if (signal.addEventListener) signal.addEventListener('abort', forwardAbort);
  }

  let connectTimedOut = false;
  const connectTimer = setTimeout(() => {
    connectTimedOut = true;
    controller.abort();
  }, CONNECT_TIMEOUT_MS);

  try {
    const response = await fetch(`${base}/v1/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.HERMES_KEY}`,
        'content-type': 'application/json',
        [CLIENT_HEADER]: CLIENT_ID,
      },
      body: JSON.stringify({
        // A model_routes alias on the Hermes side: "glasses" (fastest model) or
        // "glasses-smart" (slower, more careful), switched by voice.
        model: config.SMART ? 'glasses-smart' : config.MODEL || 'glasses',
        input,
        conversation: config.CONVERSATION,
        instructions: GLASSES_INSTRUCTIONS,
        stream: true,
        // No `model_options`: 1.3.0 asked for reasoning_effort 'none' and 1.3.1
        // for 'off'. Both are wrong to send from the client. The gateway treats
        // BOTH as "reasoning disabled" and puts `reasoning_effort: none` on the
        // wire, which the provider rejects with a 400 ("Invalid option: expected
        // one of off|low|...") — and Hermes answers a 400 by retrying the whole
        // turn, so every reply paid a wasted round trip (measured 2026-11-26:
        // 17.8 s and 33.6 s for a one-line answer). Which reasoning level the
        // route uses is the server's decision; the app no longer has an opinion.
      }),
      signal: controller.signal,
    });
    return { response, controller };
  } catch (e) {
    if (signal && signal.aborted) throw new Error('Cancelled');
    throw new Error(connectTimedOut
      ? `${base} did not answer within ${CONNECT_TIMEOUT_MS} ms`
      : `${base}: ${e.message || 'network error'}`);
  } finally {
    clearTimeout(connectTimer);
  }
}

// Sends one user turn and streams the reply.
// handlers: onText(fullTextSoFar), onTool(toolName), returns final reply text.
export async function askHermes(config, input, handlers = {}, signal) {
  const bases = endpointsFor(config);
  let opened = null;
  let lastError = null;

  for (const base of bases) {
    if (signal && signal.aborted) throw new Error('Cancelled');
    let attempt;
    try {
      attempt = await openStream(base, config, input, signal);
    } catch (e) {
      lastError = e;
      continue;
    }
    if (attempt.response.ok) {
      opened = attempt;
      lastEndpoint = base;
      break;
    }
    // Reachable but unhappy (401 from another server, 5xx, ...): remember it
    // and let the next endpoint have a turn. The last error is what surfaces.
    const body = await attempt.response.text().catch(() => '');
    lastError = new Error(`Hermes ${attempt.response.status}: ${body.slice(0, 160)}`);
  }

  if (!opened) throw lastError || new Error('Could not reach Hermes');
  const response = opened.response;

  // Text per output item; the answer is the last non-commentary message.
  const texts = {};
  const commentary = {};
  let lastItem = null;
  let finalText = '';
  let failure = null;

  const parse = createSseParser(({ data }) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (e) {
      return;
    }
    switch (msg.type) {
      case 'response.output_item.added':
        if (msg.item?.type === 'function_call') handlers.onTool?.(msg.item.name || 'tool');
        if (msg.item?.type === 'message' && msg.item.phase === 'commentary') commentary[msg.item.id] = true;
        break;
      case 'response.output_text.delta':
        if (commentary[msg.item_id]) break;
        texts[msg.item_id] = (texts[msg.item_id] || '') + (msg.delta || '');
        lastItem = msg.item_id;
        handlers.onText?.(texts[lastItem]);
        break;
      case 'response.output_text.done':
        if (!commentary[msg.item_id] && typeof msg.text === 'string') {
          texts[msg.item_id] = msg.text;
          lastItem = msg.item_id;
        }
        break;
      case 'response.completed':
        finalText = lastItem ? texts[lastItem] : '';
        break;
      case 'response.failed':
      case 'error':
        failure = msg.response?.error?.message || msg.error?.message || msg.message || 'Hermes failed';
        break;
    }
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  // Abort may not interrupt a pending read on Ink: cancel the reader too,
  // which also closes the stream so Hermes stops the turn.
  const stop = () => reader.cancel().catch(() => {});
  if (signal) {
    if (signal.aborted) stop();
    else if (signal.addEventListener) signal.addEventListener('abort', stop);
  }
  // Enforce the ceiling: cancelling the stream also stops Hermes' turn.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, REQUEST_TIMEOUT_MS);
  try {
    while (true) {
      if (signal?.aborted) throw new Error('Cancelled');
      const { value, done } = await reader.read();
      if (done) break;
      parse(decoder.decode(value, { stream: true }));
    }
  } finally {
    // Ink throws on clearTimeout(null); the timer always exists here.
    clearTimeout(timer);
  }
  if (signal?.aborted) throw new Error('Cancelled');
  parse(decoder.decode() + '\n\n');
  if (timedOut) throw new Error(`Hermes timed out after ${REQUEST_TIMEOUT_MS / 60000} minutes`);

  if (failure) throw new Error(failure);
  return finalText || (lastItem ? texts[lastItem] : '');
}

// Markdown is noise when read aloud or on a tiny display.
export function plainText(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' (code) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    // Single * or _ only around whole words, so snake_case_names survive.
    .replace(/(^|[\s(])([*_])(\S(?:.*?\S)?)\2(?=[\s.,;:!?)]|$)/gm, '$1$3')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .trim();
}
