<script lang="ts">
  import { pb } from '$lib/pb';
  import {
    getAccounts,
    saveAccount,
    removeAccount,
    switchToAccount,
    type SavedAccount,
  } from '$lib/accountStore';
  import { mapRole } from '$lib/pb';
  import { Users, Plus, X, LogOut, Check, Mail, Lock, ChevronDown, Eye, EyeOff } from 'lucide-svelte';
  import { fly } from 'svelte/transition';

  interface Props {
    collapsed?: boolean;
    dropUp?: boolean;
  }

  let { collapsed = false, dropUp = false }: Props = $props();

  let accounts = $state<SavedAccount[]>([]);
  let open = $state(false);
  let adding = $state(false);
  let newEmail = $state('');
  let newPassword = $state('');
  let showPassword = $state(false);
  let addError = $state('');
  let addLoading = $state(false);

  function refresh() {
    accounts = getAccounts();
  }

  refresh();

  const currentEmail = $derived((pb.authStore.record as any)?.email ?? '');
  const currentRole = $derived(mapRole((pb.authStore.record as any)?.role ?? ''));

  function roleBadge(role: string): string {
    switch (mapRole(role)) {
      case 'admin': return 'bg-red-100 text-red-700';
      case 'manager': return 'bg-blue-100 text-blue-700';
      case 'billing': return 'bg-green-100 text-green-700';
      case 'stock': return 'bg-purple-100 text-purple-700';
      default: return 'bg-gray-100 text-gray-600';
    }
  }

  function roleLabel(role: string): string {
    switch (mapRole(role)) {
      case 'admin': return 'Admin';
      case 'manager': return 'Manager';
      case 'billing': return 'Billing';
      case 'stock': return 'Stock';
      default: return role;
    }
  }

  function handleSwitch(acct: SavedAccount) {
    if (acct.email === currentEmail) {
      open = false;
      return;
    }
    switchToAccount(acct);
  }

  function handleRemove(e: MouseEvent, email: string) {
    e.stopPropagation();
    removeAccount(email);
    refresh();
  }

  async function handleAddAccount() {
    if (!newEmail || !newPassword) return;
    addLoading = true;
    addError = '';
    try {
      const authData = await pb.collection('users').authWithPassword(newEmail, newPassword);
      const acct: SavedAccount = {
        email: authData.record.email as string,
        role: (authData.record as any).role as string,
        name: (authData.record as any).name as string || authData.record.email!.split('@')[0],
        token: authData.token,
        model: { ...authData.record },
      };
      saveAccount(acct);
      // Switch to the newly added account
      pb.authStore.save(acct.token, acct.model as any);
      window.location.reload();
    } catch {
      addError = 'Invalid email or password';
    } finally {
      addLoading = false;
    }
  }

  function getDisplayName(acct: SavedAccount): string {
    return acct.name || acct.email.split('@')[0];
  }
</script>

<div class="relative">
  <!-- Trigger button -->
  <button
    onclick={() => (open = !open)}
    class="w-full flex items-center gap-3 px-3 py-3 rounded-lg text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground transition-all {collapsed
      ? 'justify-center'
      : ''}"
    title={collapsed ? 'Switch Account' : currentEmail}
  >
    <div
      class="w-5 h-5 rounded-full bg-sidebar-primary/20 flex items-center justify-center shrink-0"
    >
      <Users class="w-3.5 h-3.5 text-sidebar-primary" />
    </div>
    {#if !collapsed}
      <div class="flex-1 overflow-hidden text-left">
        <p class="text-xs font-medium truncate leading-tight">{getDisplayName({ email: currentEmail, role: (pb.authStore.record as any)?.role ?? '', name: (pb.authStore.record as any)?.name ?? '', token: '', model: {} })}</p>
        <p class="text-[10px] text-sidebar-foreground/40 capitalize leading-tight">{currentRole}</p>
      </div>
      <ChevronDown
        class="w-3.5 h-3.5 shrink-0 transition-transform {open ? 'rotate-180' : ''}"
      />
    {/if}
  </button>

  <!-- Dropdown -->
  {#if open}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="fixed inset-0 z-40"
      onclick={() => (open = false)}
      role="presentation"
    ></div>

    <div
      transition:fly={{ y: dropUp ? -8 : 8, duration: 150 }}
      class="absolute z-50 left-3 right-3 bg-white rounded-xl shadow-2xl border border-gray-200 overflow-hidden max-h-[320px] flex flex-col {dropUp
        ? 'bottom-full mb-2'
        : 'top-full mt-1'}"
      style="min-width: 220px;"
    >
      <!-- Header -->
      <div class="px-3 py-2.5 border-b border-gray-100">
        <p class="text-xs font-semibold text-gray-500 uppercase tracking-wider">Accounts</p>
      </div>

      <!-- Account list -->
      <div class="overflow-y-auto flex-1">
        {#each accounts as acct}
          <button
            onclick={() => handleSwitch(acct)}
            class="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-gray-50 transition-colors text-left {acct.email === currentEmail
              ? 'bg-gray-50'
              : ''}"
          >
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
                  <Check class="w-3.5 h-3.5 inline text-green-600 ml-1 -mt-0.5" />
                {/if}
              </p>
              <p class="text-xs text-gray-500 truncate">{acct.email}</p>
            </div>
            <span
              class="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded {roleBadge(acct.role)}"
            >
              {roleLabel(acct.role)}
            </span>
            {#if acct.email !== currentEmail}
              <span
                onclick={(e) => handleRemove(e, acct.email)}
                class="shrink-0 p-0.5 rounded hover:bg-gray-200 transition-colors text-gray-400 hover:text-gray-600 cursor-pointer"
                title="Remove account"
                role="button"
                tabindex="-1"
              >
                <X class="w-3.5 h-3.5" />
              </span>
            {/if}
          </button>
        {/each}
      </div>

      <!-- Add account section -->
      <div class="border-t border-gray-100">
        {#if adding}
          <div class="p-3 space-y-2">
            <div class="relative">
              <Mail class="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 pointer-events-none" />
              <input
                type="email"
                bind:value={newEmail}
                placeholder="Email"
                class="w-full pl-8 pr-3 py-1.5 text-xs border border-gray-200 rounded-lg outline-none focus:border-[#8B2635] bg-gray-50 text-gray-900"
              />
            </div>
            <div class="relative">
              <Lock class="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 pointer-events-none" />
              <input
                type={showPassword ? 'text' : 'password'}
                bind:value={newPassword}
                placeholder="Password"
                class="w-full pl-8 pr-8 py-1.5 text-xs border border-gray-200 rounded-lg outline-none focus:border-[#8B2635] bg-gray-50 text-gray-900"
              />
              <button
                type="button"
                onclick={() => (showPassword = !showPassword)}
                class="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-600 transition-colors"
                tabindex="-1"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {#if showPassword}
                  <EyeOff class="w-3.5 h-3.5" />
                {:else}
                  <Eye class="w-3.5 h-3.5" />
                {/if}
              </button>
            </div>
            {#if addError}
              <p class="text-xs text-red-600">{addError}</p>
            {/if}
            <div class="flex gap-1.5">
              <button
                onclick={handleAddAccount}
                disabled={addLoading}
                class="flex-1 py-1.5 text-xs font-semibold text-white rounded-lg hover:opacity-90 disabled:opacity-60"
                style="background: linear-gradient(135deg, #8B2635 0%, #a03040 100%)"
              >
                {addLoading ? 'Adding…' : 'Add & Switch'}
              </button>
              <button
                onclick={() => { adding = false; addError = ''; newEmail = ''; newPassword = ''; }}
                class="px-3 py-1.5 text-xs text-gray-500 hover:text-gray-700 rounded-lg hover:bg-gray-100"
              >
                Cancel
              </button>
            </div>
          </div>
        {:else}
          <button
            onclick={() => { adding = true; addError = ''; }}
            class="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-50 transition-colors"
          >
            <Plus class="w-4 h-4" />
            <span>Add Account</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>
