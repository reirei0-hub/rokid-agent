// Defaults are packed into the .aix so the app can work with no QR scan.
//
// THIS TRACKED COPY SHIPS EMPTY ON PURPOSE. The endpoints and the relay token
// belong to one particular phone and one particular tailnet, so they are not
// committed. With empty defaults `isConfigured()` is false and the app boots
// straight into the setup QR scanner instead of failing every turn.
//
// There are two ways to give a build real values:
//
//   a) On the device (preferred): say "scan"/"setup", or let the first turn
//      fail into the scanner, and photograph the setup QR. Everything is then
//      kept on the glasses in localStorage and survives repacking.
//   b) Before packing: fill HERMES_URL / HERMES_FALLBACKS / HERMES_KEY below
//      from your own phone and from ~/.hermes/secrets/glass_token.txt, then
//      repack. Never commit the filled-in version.
//
// The glasses try the configured endpoints in order (lib/hermes.js walks the
// list and stops at the first one that answers), so one build covers every hop:
//   1. http://<phone-LAN-address>:8642 — the phone on the same Wi-Fi (direct)
//   2. http://127.0.0.1:8642           — the phone passing the request through
//   3. https://<relay-host>            — the NUC5 relay (fallback; token swapped)
// Whichever answered is shown next to the version on screen (lan/local/relay).
//
// Note 1.3.2: candidate 1 used to be 127.0.0.1 and candidate 2 the phone's
// TAILNET address. On the glasses 127.0.0.1 is the glasses itself, and the
// glasses are not on the tailnet, so both always failed and every turn landed
// on the relay — which made it look as if plain http were blocked. It is not:
// another machine on the same Wi-Fi gets 200 from the phone's LAN address.
// If the phone's DHCP address changes, update this value (or scan a QR).
//
// HERMES_KEY is a Rokid glass RELAY token, not the real Hermes API key: the
// phone's api_server accepts it as an extra key (gateway.platforms.api_server
// .extra.api_keys) and the NUC5 relay exchanges it too, so the real key never
// ships in a package. It grants access only on the tailnet / loopback / LAN.
// Scanning the setup QR overrides these and everything is kept on the glasses
// (localStorage) afterwards. To rotate the relay token, rebuild this file from
// ~/.hermes/secrets/glass_token.txt and repack — do not commit that build.

const STORAGE_KEY = 'hermes.settings';

const DEFAULTS = {
  // e.g. "http://<phone-LAN-address>:8642" — the phone on the same Wi-Fi.
  HERMES_URL: "",
  HERMES_FALLBACKS: [
    "http://127.0.0.1:8642",
    // e.g. "https://<relay-host>" — the NUC5 relay.
  ],
  // Glass relay token (see header). Not the real Hermes key. Fill before packing.
  HERMES_KEY: "",
  CONVERSATION: 'rokid-glasses',
  MODEL: 'glasses',
  // "smart mode" by voice: slower, more careful model with thinking on.
  SMART: false,
  SPEAK_REPLIES: true,
  // Listen again as soon as a reply has been read out.
  KEEP_LISTENING: true,
};

// Bump to start every pair of glasses on a fresh Hermes conversation.
const SETTINGS_VERSION = 15;

export function newConversation() {
  return `rokid-glasses-${Date.now()}`;
}

export function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch (e) {}
  const settings = { ...DEFAULTS, ...saved };
  if (saved.v !== SETTINGS_VERSION) {
    // v1 kept one conversation forever, which grew long and slow.
    settings.CONVERSATION = newConversation();
    settings.v = SETTINGS_VERSION;
    // A version bump must REPLACE the endpoint defaults, not merge old values
    // in: `{...DEFAULTS, ...saved}` would otherwise keep the previous URL and
    // token forever, and a moved endpoint would never reach installed glasses.
    settings.HERMES_URL = DEFAULTS.HERMES_URL;
    settings.HERMES_KEY = DEFAULTS.HERMES_KEY;
    settings.HERMES_FALLBACKS = DEFAULTS.HERMES_FALLBACKS.slice();
    try {
      saveSettings(settings);
    } catch (e) {}
  }
  return settings;
}

export function saveSettings(settings) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export function isConfigured(settings) {
  return Boolean(settings.HERMES_URL && settings.HERMES_KEY);
}

// QR payload: {"hermes": "<base url>", "key": "<API_SERVER_KEY>"}.
// A scanned code is an explicit choice, so it clears the default fallbacks
// unless the payload names its own ("fallbacks": ["..."]).
// Returns new settings, or null when the code isn't a Hermes setup code.
export function settingsFromQr(text, current) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (e) {
    return null;
  }
  const url = typeof payload?.hermes === 'string' ? payload.hermes.trim().replace(/\/+$/, '') : '';
  const key = typeof payload?.key === 'string' ? payload.key.trim() : '';
  if (!/^https?:\/\//.test(url) || !key) return null;
  const fallbacks = Array.isArray(payload.fallbacks)
    ? payload.fallbacks.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u.trim()))
    : [];
  return {
    ...current,
    HERMES_URL: url,
    HERMES_KEY: key,
    HERMES_FALLBACKS: fallbacks,
    CONVERSATION: typeof payload.conversation === 'string' ? payload.conversation : current.CONVERSATION,
    MODEL: typeof payload.model === 'string' ? payload.model : current.MODEL,
  };
}
