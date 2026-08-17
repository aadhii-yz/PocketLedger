<script lang="ts">
  import { AlertTriangle, Info } from "lucide-svelte";
  import { fade } from "svelte/transition";
  import {
    getConfirmDialogState,
    resolveConfirmDialog,
  } from "$lib/confirmDialog.svelte";

  const state = getConfirmDialogState();

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && state.open) resolveConfirmDialog(false);
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if state.open}
  <div
    class="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4"
    onclick={() => resolveConfirmDialog(false)}
    transition:fade={{ duration: 150 }}
    role="presentation"
  >
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="bg-background rounded-xl shadow-xl w-full max-w-sm p-5 space-y-4"
      onclick={(e) => e.stopPropagation()}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-message"
    >
      <div class="flex items-start gap-3">
        {#if state.danger}
          <div class="p-2 rounded-full bg-destructive/10 shrink-0">
            <AlertTriangle class="w-5 h-5 text-destructive" />
          </div>
        {:else}
          <div class="p-2 rounded-full bg-primary/10 shrink-0">
            <Info class="w-5 h-5 text-primary" />
          </div>
        {/if}
        <div class="min-w-0">
          <h2 id="confirm-dialog-title" class="text-base font-semibold">
            {state.title}
          </h2>
          <p
            id="confirm-dialog-message"
            class="text-sm text-muted-foreground mt-1 break-words"
          >
            {state.message}
          </p>
        </div>
      </div>

      <div class="flex justify-end gap-2 pt-1">
        {#if state.showCancel}
          <button
            autofocus={true}
            onclick={() => resolveConfirmDialog(false)}
            class="px-4 py-2 text-sm font-medium rounded-lg border border-border hover:bg-muted transition-colors"
          >
            {state.cancelText}
          </button>
        {/if}
        <button
          autofocus={!state.showCancel}
          onclick={() => resolveConfirmDialog(true)}
          class={
            state.danger
              ? "px-4 py-2 text-sm font-medium text-white bg-destructive rounded-lg hover:opacity-90 transition-opacity"
              : "px-4 py-2 text-sm font-medium text-primary-foreground bg-primary rounded-lg hover:opacity-90 transition-opacity"
          }
        >
          {state.confirmText}
        </button>
      </div>
    </div>
  </div>
{/if}
