/** Owner login: Cognito hosted login with the authorization code flow and PKCE. */
export interface WebConfig { apiBase: string; cognitoDomain: string; clientId: string }

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};
const redirectUri = () => `${location.origin}/`;
const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function login(cfg: WebConfig) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  store.set('pkce', verifier);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: redirectUri(),
    scope: 'openid email profile', code_challenge_method: 'S256', code_challenge: challenge,
  });
  location.assign(`${cfg.cognitoDomain}/oauth2/authorize?${q}`);
}

export function logout(cfg: WebConfig) {
  for (const k of ['access', 'refresh', 'expires', 'idtoken']) store.del(k);
  location.assign(`${cfg.cognitoDomain}/logout?${new URLSearchParams({ client_id: cfg.clientId, logout_uri: redirectUri() })}`);
}

async function token(cfg: WebConfig, body: Record<string, string>) {
  const r = await fetch(`${cfg.cognitoDomain}/oauth2/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, ...body }),
  });
  if (!r.ok) return undefined;
  const t = await r.json() as { access_token: string; id_token?: string; refresh_token?: string; expires_in: number };
  store.set('access', t.access_token);
  if (t.id_token) store.set('idtoken', t.id_token);
  if (t.refresh_token) store.set('refresh', t.refresh_token);
  store.set('expires', String(Date.now() + (t.expires_in - 60) * 1000));
  return t.id_token ?? t.access_token;
}

/**
 * Returns a valid token for the API, finishing a login redirect or refreshing when needed.
 * It is the id token: it carries the person's email, so the API records changes under their name.
 */
export async function getToken(cfg: WebConfig): Promise<string | undefined> {
  const code = new URLSearchParams(location.search).get('code');
  if (code) {
    history.replaceState(null, '', location.pathname + location.hash);
    const t = await token(cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: store.get('pkce') ?? '' });
    store.del('pkce');
    if (t) return t;
  }
  const id = store.get('idtoken');
  if (id && Number(store.get('expires')) > Date.now()) return id;
  const refresh = store.get('refresh');
  return refresh ? token(cfg, { grant_type: 'refresh_token', refresh_token: refresh }) : undefined;
}

type Claims = { name?: string; given_name?: string; email?: string };
function claims(): Claims | undefined {
  const t = store.get('idtoken');
  if (!t) return undefined;
  try {
    const b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(b)))) as Claims;
  } catch { return undefined; }
}

/** Name of the signed-in user, from the id token: name, else given name, else email. */
export function currentUser(): string | undefined {
  const c = claims();
  return c?.name ?? c?.given_name ?? c?.email;
}

/** Email of the signed-in user, from the id token. */
export function currentEmail(): string | undefined {
  return claims()?.email?.toLowerCase();
}
