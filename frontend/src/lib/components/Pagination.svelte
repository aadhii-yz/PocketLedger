<script lang="ts">
  import { ChevronLeft, ChevronRight } from "lucide-svelte";

  interface Props {
    page: number;
    totalPages: number;
    totalItems?: number;
    onpagechange: (page: number) => void;
  }

  let { page, totalPages, totalItems, onpagechange }: Props = $props();

  function getPages(current: number, total: number): (number | string)[] {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const pages: (number | string)[] = [1];
    if (current > 3) pages.push("...");
    for (
      let i = Math.max(2, current - 1);
      i <= Math.min(total - 1, current + 1);
      i++
    ) {
      pages.push(i);
    }
    if (current < total - 2) pages.push("...");
    pages.push(total);
    return pages;
  }
</script>

<div class="flex items-center justify-between px-6 py-4 border-t border-border">
  {#if totalItems !== undefined}
    <span class="text-sm text-muted-foreground">
      Showing {totalItems} {#if totalPages > 1}— page {page} of {totalPages}{/if}
    </span>
  {:else}
    <span></span>
  {/if}
  <div class="flex items-center gap-1">
    <button
      onclick={() => onpagechange(page - 1)}
      disabled={page <= 1}
      class="p-2 rounded-lg hover:bg-muted transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
      aria-label="Previous page"
    >
      <ChevronLeft class="w-4 h-4" />
    </button>
    {#each getPages(page, totalPages) as p}
      {#if p === "..."}
        <span class="px-2 py-1.5 text-sm text-muted-foreground">…</span>
      {:else}
        <button
          onclick={() => onpagechange(p as number)}
          class="px-3 py-1.5 text-sm rounded-lg transition-colors {p === page
            ? 'bg-primary text-primary-foreground'
            : 'hover:bg-muted text-muted-foreground'}"
        >
          {p}
        </button>
      {/if}
    {/each}
    <button
      onclick={() => onpagechange(page + 1)}
      disabled={page >= totalPages}
      class="p-2 rounded-lg hover:bg-muted transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
      aria-label="Next page"
    >
      <ChevronRight class="w-4 h-4" />
    </button>
  </div>
</div>
