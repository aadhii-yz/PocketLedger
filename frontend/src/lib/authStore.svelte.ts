import { pb } from './pb';

/**
 * Reactive auth state, kept in sync with the PocketBase auth store.
 *
 * `pb.authStore` is a plain class instance, so Svelte 5 runes can't track it
 * directly (`$derived(pb.authStore.isValid)` evaluates once and never
 * invalidates). We mirror it into `$state` and subscribe to the store's
 * `onChange` events, which fire on login, logout, and account switch.
 *
 * The state binding is reassigned, so it must not be exported directly —
 * read it via `getIsAuth()` (e.g. inside a `$derived`).
 */
let isAuth = $state(pb.authStore.isValid);

pb.authStore.onChange(() => {
  isAuth = pb.authStore.isValid;
});

/** Read the current auth state. Reactive — call inside a `$derived`/`$effect`. */
export function getIsAuth() {
  return isAuth;
}
