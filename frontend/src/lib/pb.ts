// Also create PL/frontend/.env with:
//   VITE_PB_URL=http://localhost:8090

import PocketBase from 'pocketbase';

export type { AuthUser } from '$lib/schemas';

// This detects the current URL the user is visiting and uses it as the base
export const PB_URL = import.meta.env.VITE_PB_URL && import.meta.env.VITE_PB_URL !== '/'
    ? import.meta.env.VITE_PB_URL
    : typeof window !== 'undefined'
      ? window.location.origin
      : '';

export const pb = new PocketBase(PB_URL);

/** Authenticated raw fetch, for downloads and other non-JSON responses. */
export const customFetchRaw = async (
  path: string,
  options: RequestInit = {},
): Promise<Response> => {
  const res = await fetch(`${PB_URL}/api/custom${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': pb.authStore.token || '',
      ...((options.headers as Record<string, string>) || {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error(err.message || 'Request failed');
  }
  return res;
};

/** Authenticated JSON fetch against /api/custom/* routes */
export const customFetch = async (path: string, options: RequestInit = {}): Promise<any> => {
  const res = await customFetchRaw(path, options);
  if (res.status === 204) return null;
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      'Unexpected server response (not JSON). The backend may be outdated or the route is missing — try restarting the backend server.',
    );
  }
};

/** Map PocketBase role → frontend role */
export const mapRole = (role: string): 'admin' | 'manager' | 'billing' | 'stock' => {
  const m: Record<string, 'admin' | 'manager' | 'billing' | 'stock'> = {
    admin: 'admin',
    manager: 'manager',
    pos: 'billing',
    stock_entry: 'stock',
  };
  return m[role] || 'billing';
};

