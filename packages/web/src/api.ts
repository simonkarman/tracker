import type { Tracker } from '@tracker/core';
import { getToken, login, type WebConfig } from './auth.ts';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Calls the tracker's web API with the signed-in person's id token. */
export class Api {
  constructor(private readonly cfg: WebConfig) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await getToken(this.cfg);
    if (!token) { await login(this.cfg); throw new ApiError(401, 'Signing in'); }
    const r = await fetch(`${this.cfg.apiBase}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (r.status === 401) { await login(this.cfg); throw new ApiError(401, 'Signing in'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, (data as { error?: string }).error ?? `Request failed (${r.status})`);
    return data as T;
  }

  tracker() { return this.call<{ tracker: Tracker; framework: { version: string; guides: { id: string; name: string; description: string }[] } }>('GET', '/tracker'); }
}
