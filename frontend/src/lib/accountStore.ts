import { pb } from '$lib/pb';

const STORAGE_KEY = 'pl_accounts';

export interface SavedAccount {
  email: string;
  role: string;
  name: string;
  /** PocketBase auth token (JWT) */
  token: string;
  /** Serialized user model */
  model: Record<string, unknown>;
}

/** Read all saved accounts from localStorage */
export function getAccounts(): SavedAccount[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** Persist accounts to localStorage */
function saveAccounts(accounts: SavedAccount[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));
}

/** Add or update an account in the saved list */
export function saveAccount(acct: SavedAccount): void {
  const accounts = getAccounts().filter((a) => a.email !== acct.email);
  accounts.push(acct);
  saveAccounts(accounts);
}

/** Remove an account from the saved list */
export function removeAccount(email: string): void {
  const accounts = getAccounts().filter((a) => a.email !== email);
  saveAccounts(accounts);
}

const FIRST_ROUTE: Record<string, string> = {
  pos: '/billing',
  billing: '/billing',
  stock_entry: '/stock/products',
  stock: '/stock/products',
  manager: '/manager',
  admin: '/admin/users',
};

/** Switch to a saved account: set auth store and navigate to the new user's first route */
export function switchToAccount(acct: SavedAccount): void {
  pb.authStore.save(acct.token, acct.model as any);
  const target = FIRST_ROUTE[acct.role] ?? '/';
  window.location.href = target;
}

/** Save the currently authenticated account */
export function saveCurrentAccount(): void {
  const token = pb.authStore.token;
  const model = pb.authStore.record;
  if (!token || !model) return;
  saveAccount({
    email: model.email as string,
    role: (model as any).role as string,
    name: (model as any).name as string || (model.email as string).split('@')[0],
    token,
    model: { ...model },
  });
}
