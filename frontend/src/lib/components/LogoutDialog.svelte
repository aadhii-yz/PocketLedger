<script lang="ts">
  import { pb } from '$lib/pb';
  import { getAccounts, removeAccount, type SavedAccount } from '$lib/accountStore';
  import { goto } from '$app/navigation';
  import { LogOut, Check, X } from 'lucide-svelte';
  import { fly } from 'svelte/transition';

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  let accounts = $state<SavedAccount[]>(getAccounts());
  let selected = $state<Set<string>>(new Set(accounts.map((a) => a.email)));

  const currentEmail = $derived((pb.authStore.record as any)?.email ?? '');

  function toggleAll() {
    if (selected.size === accounts.length) {
      selected = new Set();
    } else {
      selected = new Set(accounts.map((a) => a.email));
    }
  }

  function toggle(email: string) {
    const next = new Set(selected);
    if (next.has(email)) {
      next.delete(email);
    } else {
      next.add(email);
    }
    selected = next;
  }

  function handleLogoutSelected() {
    for (const acct of accounts) {
      if (selected.has(acct.email)) {
        removeAccount(acct.email);
      }
    }

    const remaining = accounts.filter((a) => !selected.has(a.email));

    if (remaining.length === 0) {
      // All gone — full logout
      pb.authStore.clear();
      goto('/');
      return;
    }

    // If current account was removed, switch to first remaining
    if (selected.has(currentEmail)) {
      const next = remaining[0];
      pb.authStore.save(next.token, next.model as any);
    }

    window.location.reload();
  }

  function handleLogoutAll() {
    // Clear all saved accounts
    for (const acct of accounts) {
      removeAccount(acct.email);
    }
    pb.authStore.clear();
    goto('/');
  }

  function getDisplayName(acct: SavedAccount): string {
    return acct.name || acct.email.split('@')[0];
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
  onclick={onclose}
  role="presentation"
>
  <div
    transition:fly={{ y: 12, duration: 180 }}
    class="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden"
    onclick={(e) => e.stopPropagation()}
    role="dialog"
    aria-modal="true"
    aria-label="Logout"
  >
    <!-- Header -->
    <div class="px-5 pt-5 pb-3 border-b border-gray-100">
      <h2 class="text-lg font-semibold text-gray-900 flex items-center gap-2">
        <LogOut class="w-5 h-5 text-gray-500" />
        Logout
      </h2>
      <p class="text-sm text-gray-500 mt-0.5">
        Select accounts to logout
      </p>
    </div>

    <!-- Account list -->
    <div class="px-2 py-2 max-h-64 overflow-y-auto">
      {#if accounts.length === 0}
        <p class="text-sm text-gray-400 text-center py-4">No saved accounts</p>
      {:else}
        {#each accounts as acct}
          <button
            onclick={() => toggle(acct.email)}
            class="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-gray-50 transition-colors text-left"
          >
            <div
              class="w-3.5 h-3.5 shrink-0 rounded border-2 flex items-center justify-center transition-colors {selected.has(acct.email)
                ? 'bg-[#8B2635] border-[#8B2635]'
                : 'border-gray-300'}"
            >
              {#if selected.has(acct.email)}
                <Check class="w-3 h-3 text-white" />
              {/if}
            </div>
            <div
              class="w-7 h-7 shrink-0 rounded-full flex items-center justify-center text-xs font-bold text-white"
              style="background: linear-gradient(135deg, #8B2635 0%, #b8892a 100%)"
            >
              {getDisplayName(acct).charAt(0).toUpperCase()}
            </div>
            <div class="flex-1 min-w-0">
              <p class="text-sm font-medium text-gray-900 truncate">
                {getDisplayName(acct)}
                {#if acct.email === currentEmail}
                  <span class="text-[10px] text-gray-400 ml-1">(current)</span>
                {/if}
              </p>
              <p class="text-xs text-gray-500 truncate">{acct.email}</p>
            </div>
          </button>
        {/each}
      {/if}
    </div>

    <!-- Actions -->
    <div class="px-5 py-4 border-t border-gray-100 space-y-2">
      <button
        onclick={handleLogoutSelected}
        disabled={selected.size === 0}
        class="w-full py-2.5 text-sm font-semibold text-white rounded-xl hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
        style="background: linear-gradient(135deg, #8B2635 0%, #a03040 100%)"
      >
        {selected.size === accounts.length
          ? 'Logout All Accounts'
          : `Logout Selected (${selected.size})`}
      </button>
      <div class="flex gap-2">
        <button
          onclick={toggleAll}
          class="flex-1 py-2 text-sm font-medium text-gray-600 rounded-xl border border-gray-200 hover:bg-gray-50 transition-colors"
        >
          {selected.size === accounts.length ? 'Deselect All' : 'Select All'}
        </button>
        <button
          onclick={onclose}
          class="flex-1 py-2 text-sm font-medium text-gray-600 rounded-xl border border-gray-200 hover:bg-gray-50 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  </div>
</div>
