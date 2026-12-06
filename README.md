# Hermes Bot

Talk to your own [Hermes Agent](https://hermes-agent.nousresearch.com/)
from Rokid Glasses. Ask by voice; the reply streams onto the display and is
read aloud, then it listens again so you can keep the conversation going.

See the [main README](../README.md) for requirements, installing on the
glasses, the key and Tailscale.

## Using it

| You do | It does |
|---|---|
| "Hi Rokid, open Hermes Bot" | Opens on your last exchange and starts listening. |
| Speak | Sends it once you've been quiet for about 3 seconds (short pauses are fine). |
| Tap the temple | Talk now · send now (while listening) · cancel (while thinking) · interrupt a spoken reply and talk. |
| Swipe | Next / previous page of a long reply; before page 1, earlier exchanges. While it's listening, a swipe stops listening (nothing is sent) so you can read. |
| Swipe past the last page | Opens the **menu**. |
| Double tap (Back) | Steps out of a submenu, or closes the app. |

**Menu:** Talk · Earlier replies › (this conversation, newest first) · New
conversation · Past conversations › · Quick asks › (weather, headlines) ·
More › (repeat last reply, ask again, Fast/Smart mode, Settings › (speak
replies, keep listening, scan setup QR), close).

**Voice commands** (say them instead of a question):

- "new conversation" / "new chat" / "start over": a fresh conversation.
  Shorter history means faster replies.
- "smart mode" / "fast mode": switch model (see below).
- "scan" / "setup": reopen the QR scanner.

**Replies are kept short.** Every request tells your agent it is answering on
glasses: very short replies, no markdown, and that your words come from
speech-to-text, so it should work out misheard words, say up front if it
assumed something ("Assuming you meant Paris: …"), or ask one short
question. This is sent as the request's `instructions`
(`GLASSES_INSTRUCTIONS` in `lib/hermes.js`), so your agent's own settings
don't change.

**History:** the glasses keep your last 10 conversations (30 exchanges each)
so the app opens where you left off. Hermes keeps the full history on your
Mac, so resuming a past conversation continues it with its context.

## Set up your Mac

In the examples below, placeholders like `<phone-LAN-address>` and `<relay-host>` stand for your own addresses; put the real values in at pack time or by scanning the setup QR in the app.

1. **Turn on Hermes' API server**, bound to this Mac only. In
   `~/.hermes/.env`:

   ```bash
   API_SERVER_ENABLED=true
   API_SERVER_HOST=127.0.0.1
   API_SERVER_PORT=8642
   API_SERVER_KEY=<a long random value: openssl rand -hex 32>
   ```

   Restart Hermes' gateway so it picks this up (however you run it, for
   example stop and start `hermes gateway`).

2. **Make it reachable on your tailnet** (tailnet devices only, no internet):

   ```bash
   tailscale serve --bg --http=8461 http://127.0.0.1:8642
   ```

   Plain `http` is deliberate: the Hi Rokid app sends requests as plain
   HTTP, and the tailnet already encrypts the connection.

3. **Show the setup QR code** when the app asks for it:

   ```bash
   rokid-utils/hermes-bot-qr
   ```

### Optional: fast and smart models

The app asks for the model `glasses` (fast mode) or `glasses-smart` (smart
mode). If your Hermes config has no routes with those names, both use your
agent's normal model. To pick models for the glasses, add routes to
`~/.hermes/config.yaml` and restart Hermes:

```yaml
platforms:
  api_server:
    model_routes:
      glasses:          # fast mode: pick your quickest model
        model: <fast-model>
        provider: <provider>
      glasses-smart:    # smart mode: slower, more careful
        model: <smart-model>
        provider: <provider>
```

Fast mode also turns the model's thinking step off
(`reasoning_effort: "none"`), which saved about a second per reply in
testing. A short, quick model makes the glasses feel much better than a
smart, slow one.

## How it works

- `POST /v1/responses` on your Hermes API server, streamed, with a named
  `conversation` so Hermes keeps the history. Tool use shows as "Using …".
- Cancel closes the stream, so Hermes stops the turn too.
- `lib/listen.js` keeps listening across pauses: the glasses' recognizer
  stops at the first pause, so a new segment is started and the words are
  joined. Tune `PAUSE_MS` there.
- Nothing scrolls from code on the glasses, so long replies are split into
  pages (`LINE_UNITS` and `PAGE_ROWS` in the page set the size).
- Settings (URL, key, conversation, modes) and history live in the glasses'
  local storage. The package also carries default settings — the tailnet URL
  and a Rokid glass **relay** token (not the real Hermes key; the relay server
  exchanges it, valid on the tailnet only) — so the app works with no QR scan.
  Scanning the setup QR overrides them on the glasses.
- The setup scanner has no live preview: AIUI has no camera/live-view
  component, so it shows a framing box and `wx.media.takePhoto` fires on the
  temple tap. With defaults packed in, scanning is only needed to override.

## Developing

- `npx @yodaos-pkg/aix-cli show .` checks the app definition;
  `npx @yodaos-pkg/aix-cli pack . -o /tmp/hermes-bot.aix` builds a package.
- `npx @yodaos-pkg/aix-cli preview --dev .` runs Rokid's web simulator (no
  microphone or camera, and it can't reach your tailnet, so it's for layout
  and keys only).
- Bump `version` in `app.json`, `lib/version.js` and `AGENTS.md` together
  (`rokid-utils/check-versions` checks they match).

## 1.3.3 change — stop sending a reasoning hint (2026-11-26)

1.3.0 sent `model_options.reasoning_effort: 'none'` and 1.3.1 sent `'off'`.
Both were wrong, and `'off'` did not fix anything: the gateway resolves **both**
to "reasoning disabled" and puts `reasoning_effort: none` on the wire, which the
provider rejects with a 400 (`Invalid option: expected one of off|low|…`).
Hermes answers a 400 by retrying the whole turn, so every reply paid a wasted
round trip (measured: 17.8 s and 33.6 s for a one-line answer, then
`SSE client disconnected`).

- The request no longer carries `model_options` at all. The reasoning level is
  the route's decision on the server; the app has no opinion.
- `CONNECT_TIMEOUT_MS` 3000 → **1500**: a reachable endpoint answers in
  milliseconds, so a slower answer is an unreachable one and 3 s of the
  glasses' ~5 s budget is too much to spend proving it.
- The endpoint that answered last time is now tried **first**, so only the
  first turn of a session pays for finding the working hop — later turns go
  straight to it instead of re-testing the one that just failed.
- Tests: 14/14, including "no reasoning field anywhere" and "known-good
  endpoint goes first".

> Server-side counterpart (phone/gateway host): `agent.reasoning_effort: none` plus an
> override key that does not match the route model
> (`deepseek-v4.1-flash` vs `deepseek/deepseek-v4.1-flash-fast`) is what makes
> the 400 happen at all. Setting that override to `low` is the only value that
> is both a valid enum and not treated as a disable.

## 1.3.2 change — the endpoint list was wrong (2026-11-26)

The direct-link candidates could never have worked, so every turn fell through
to the relay and it looked as if the runtime blocked plain `http`:

| was | why it always failed |
|---|---|
| `http://127.0.0.1:8642` | on the glasses this is **the glasses itself**, not the phone |
| `http://<phone-tailnet-address>:8642` | the phone's **tailnet** address; the glasses are not on the tailnet |

Measured: another machine on the same Wi-Fi (`<another-LAN-device>`) gets **200** from
`http://<phone-LAN-address>:8642/v1/models` with the glass token. Plain http is fine.

- Candidate 1 is now `http://<phone-LAN-address>:8642` (the phone on the LAN), so the
  version line reads `v1.3.2 · lan` when the direct link is working.
- Candidate 2 is `http://127.0.0.1:8642` (cheap: it refuses instantly), then the
  relay. The tailnet candidate is gone — it only burned the 3 s timeout.
- `SETTINGS_VERSION` 14 → 15 so installed glasses pick up the new defaults.
- If the phone's DHCP address changes, update `HERMES_URL` in `lib/settings.js`
  (or scan a setup QR); a DHCP reservation on the router avoids it.

## 1.3.1 change (2026-11-26)

- Fast mode asked for `model_options.reasoning_effort: 'none'`. LiteLLM rejects
  that value with a 400 (`Invalid option: expected one of "off"|"low"|"medium"|
  "high"|"xhigh"|"max"`), and Hermes answers a 400 by **retrying the whole turn**
  without the option — one wasted round trip plus its latency, on every reply.
  It now asks for `'off'`, which the gateway accepts. Silent mode is unaffected.
- `test_fallback.mjs` now asserts the request body (regression guard).

## 1.3.0 changes — direct link (2026-11-26)

The glasses now try the Hermes endpoints in order and stop at the first that
answers, so one build covers every hop and the screen tells you which one won:

1. `http://127.0.0.1:8642` — the phone passes the request through → shown as `local`
2. `http://<phone-tailnet-address>:8642` — the phone's tailnet address → `tailnet`
3. `https://<relay-host>` — the relay → `relay`

- `lib/hermes.js` walks that list (`endpointsFor`). A candidate that does not
  answer within **3 s** (`CONNECT_TIMEOUT_MS`, headers-only phase) or refuses
  the connection is skipped; the 10-minute reply ceiling still applies once
  bytes flow. If every endpoint fails, the last error is what the screen shows.
- Every request now carries `X-Glasses-Client: rokid-hermes-app`, so the server
  log can attribute a turn to the glasses instead of a probe.
- `SETTINGS_VERSION` 13 → 14. The bump now **replaces** `HERMES_URL`,
  `HERMES_KEY` and `HERMES_FALLBACKS` with the defaults — `{...DEFAULTS, ...saved}`
  would otherwise keep the old URL forever and a moved endpoint would never
  reach an installed pair of glasses.
- A scanned setup QR still wins: it clears the default fallbacks unless the
  payload carries its own `"fallbacks": [...]`.
- Server side (phone/gateway host): `gateway.platforms.api_server.extra.api_keys` accepts the
  glass token as an extra key, so the real `API_SERVER_KEY` still never ships in
  a package. See `workspace/rokid-glass-direct/README.md` on the portable drive.
- The version line reads `v1.3.0 · local|tailnet|relay`.

## 1.2.1 changes

- `INTERNET` added to `app.json` permissions (the official app.json page asks
  for it; network calls worked without it, so this is a declaration fix).
- The 10-minute request ceiling is now enforced in `lib/hermes.js`: Ink's
  `fetch` ignores the init `timeout` option, so a timer cancels the stream.
- "로키드-헤르메스 열어줘" and the other Korean launch phrases are recognised
  as launch-only (previously "헤르메스" was sent to the agent as a question).
- The setup scanner no longer uses the undocumented `<camera>` component: it
  shows a framing box, and the photo comes from `takePhoto` on tap.
- No behaviour change to speech, history or menu flows.

## Not yet verified on the glasses

- Speak-then-listen timing: Rokid has no "finished speaking" event, so
  `lib/speak.js` watches the audio player with a backup timer.
- Restarting recognition right after a pause (`lib/listen.js`): if the
  glasses refuse, it sends what it heard so far.
- Requests passed in by Rokid's assistant ("Hi Rokid, ask Hermes Bot …") or
  an AI Shortcut, via the page's `prompt` input.
- The 1.2.1 scanner (framing box, no live preview): whether the QR still
  decodes on-glasses from a point-and-tap photo.
- 1.3.0 direct link: whether the Ink runtime allows plain `http://` at all, and
  whether the glasses traffic leaves through the phone (so `127.0.0.1` reaches
  Hermes) or goes out on its own. The `local|tailnet|relay` label answers both
  on the first turn.

## License

MIT — see [LICENSE](LICENSE). Bundled third-party code and its licenses are
listed in [NOTICE.md](NOTICE.md).
