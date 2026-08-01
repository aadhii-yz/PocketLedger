<script lang="ts" generics="T">
  import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight } from "lucide-svelte";

  interface Column {
    header: string;
    accessor?: keyof T | ((row: T) => any);
    className?: string;
    sortable?: boolean;
  }

  interface Props {
    data: T[];
    columns: Column[];
    class?: string;
    cell?: import("svelte").Snippet<[T, Column]>;
    empty?: import("svelte").Snippet;
    rowClass?: (row: T) => string;
    /** Client-side pagination: splits data into pages */
    paginated?: boolean;
    pageSize?: number;
    /** Enable click-to-sort on sortable columns */
    sortable?: boolean;
    /** For server-side pagination: external page control */
    externalPage?: number;
    externalTotalPages?: number;
    onpagechange?: (page: number) => void;
    /** Row click handler */
    onrowclick?: (row: T) => void;
  }

  let {
    data,
    columns,
    class: className = "",
    cell,
    empty,
    rowClass,
    paginated = false,
    pageSize = 25,
    sortable = false,
    externalPage,
    externalTotalPages,
    onpagechange,
    onrowclick,
  }: Props = $props();

  // ── Sorting ────────────────────────────────────────────────────────────
  let sortKey = $state<string | null>(null);
  let sortDir = $state<"asc" | "desc">("asc");

  function handleSort(column: Column) {
    if (!sortable || !column.sortable) return;
    const key =
      typeof column.accessor === "function"
        ? column.header
        : String(column.accessor);
    if (sortKey !== key) {
      // First click on a new column: sort ascending.
      sortKey = key;
      sortDir = "asc";
    } else if (sortDir === "asc") {
      // Second click on the same column: sort descending.
      sortDir = "desc";
    } else {
      // Third click on the same column: back to natural order.
      sortKey = null;
      sortDir = "asc";
    }
  }

  let sortedData = $derived.by(() => {
    if (!sortKey || !sortable) return data;
    const col = columns.find((c) => {
      const ck =
        typeof c.accessor === "function" ? c.header : String(c.accessor);
      return ck === sortKey;
    });
    if (!col || !col.accessor) return data;

    return [...data].sort((a, b) => {
      let aVal: any, bVal: any;
      if (typeof col.accessor === "function") {
        aVal = col.accessor(a);
        bVal = col.accessor(b);
      } else {
        aVal = a[col.accessor as keyof T];
        bVal = b[col.accessor as keyof T];
      }
      if (typeof aVal === "number" && typeof bVal === "number") {
        return sortDir === "asc" ? aVal - bVal : bVal - aVal;
      }
      const aStr = String(aVal ?? "");
      const bStr = String(bVal ?? "");
      return sortDir === "asc"
        ? aStr.localeCompare(bStr)
        : bStr.localeCompare(aStr);
    });
  });

  // ── Pagination (client-side) ──────────────────────────────────────────
  let clientPage = $state(1);
  let clientTotalPages = $derived(
    paginated && externalPage === undefined
      ? Math.max(1, Math.ceil(sortedData.length / pageSize))
      : 1,
  );

  $effect(() => {
    if (paginated && externalPage === undefined && clientPage > clientTotalPages) {
      clientPage = Math.max(1, clientTotalPages);
    }
  });

  let displayData = $derived.by(() => {
    if (paginated && externalPage === undefined) {
      const start = (clientPage - 1) * pageSize;
      return sortedData.slice(start, start + pageSize);
    }
    if (paginated && externalPage !== undefined) {
      return sortedData;
    }
    return sortedData;
  });

  let showingFrom = $derived.by(() => {
    if (paginated && externalPage === undefined) {
      return (clientPage - 1) * pageSize + 1;
    }
    return 1;
  });

  let showingTo = $derived.by(() => {
    if (paginated && externalPage === undefined) {
      return Math.min(clientPage * pageSize, sortedData.length);
    }
    return sortedData.length;
  });

  function goToPage(page: number) {
    if (externalPage !== undefined && onpagechange) {
      onpagechange(page);
    } else if (page >= 1 && page <= clientTotalPages) {
      clientPage = page;
    }
  }

  function renderValue(row: T, column: Column) {
    if (!column.accessor) return "";
    if (typeof column.accessor === "function") {
      return column.accessor(row);
    }
    return row[column.accessor as keyof T];
  }

  function sortIndicator(col: Column): string {
    if (!sortable || !col.sortable) return "";
    const key =
      typeof col.accessor === "function"
        ? col.header
        : String(col.accessor);
    if (sortKey !== key) return "";
    return sortDir === "asc" ? " ↑" : " ↓";
  }

  function getPages(current: number, total: number): (number | string)[] {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const pages: (number | string)[] = [1];
    if (current > 3) pages.push("...");
    for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) {
      pages.push(i);
    }
    if (current < total - 2) pages.push("...");
    pages.push(total);
    return pages;
  }
</script>

<div class="overflow-x-auto {className}">
  <table class="w-full">
    <thead class="bg-muted border-b border-border sticky top-0 z-10">
      <tr>
        {#each columns as column}
          <th
            scope="col"
            class="px-6 py-3 text-left {column.sortable && sortable
              ? 'cursor-pointer select-none hover:bg-muted/80'
              : ''} {column.className || ''}"
            onclick={column.sortable && sortable ? () => handleSort(column) : undefined}
            role={column.sortable && sortable ? "button" : undefined as any}
            tabindex={column.sortable && sortable ? "0" : undefined as any}
            onkeydown={column.sortable && sortable
              ? (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleSort(column); } }
              : undefined}
          >
            {column.header}
            {#if sortable}
              <span class="text-xs text-muted-foreground">{sortIndicator(column)}</span>
            {/if}
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each displayData as row}
        <tr
          class="border-b border-border hover:bg-muted/50 transition-colors {rowClass ? rowClass(row) : ''} {onrowclick ? 'cursor-pointer' : ''}"
          onclick={onrowclick ? () => onrowclick(row) : undefined}
        >
          {#each columns as column}
            <td class="px-6 py-4 {column.className || ''}">
              {#if cell}
                {@render cell(row, column)}
              {:else}
                {renderValue(row, column)}
              {/if}
            </td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
  {#if displayData.length === 0}
    {#if empty}
      {@render empty()}
    {:else}
      <div class="text-center py-12 text-muted-foreground">No data available</div>
    {/if}
  {/if}
</div>

{#if paginated && displayData.length > 0}
  {@const total = externalPage !== undefined ? (externalTotalPages ?? 1) : clientTotalPages}
  {@const current = externalPage !== undefined ? (externalPage ?? 1) : clientPage}
  {#if total > 1}
    <div class="flex items-center justify-between px-6 py-4 border-t border-border">
      <span class="text-sm text-muted-foreground">
        {#if externalPage !== undefined}
          Page {current} of {total}
        {:else}
          Showing {showingFrom}–{showingTo} of {sortedData.length}
        {/if}
      </span>
      <div class="flex items-center gap-1">
        <button
          onclick={() => goToPage(current - 1)}
          disabled={current <= 1}
          class="p-2 rounded-lg hover:bg-muted transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          aria-label="Previous page"
        >
          <ChevronLeft class="w-4 h-4" />
        </button>
        {#each getPages(current, total) as p}
          {#if p === "..."}
            <span class="px-2 py-1.5 text-sm text-muted-foreground">…</span>
          {:else}
            <button
              onclick={() => goToPage(p as number)}
              class="px-3 py-1.5 text-sm rounded-lg transition-colors {p === current
                ? 'bg-primary text-primary-foreground'
                : 'hover:bg-muted text-muted-foreground'}"
            >
              {p}
            </button>
          {/if}
        {/each}
        <button
          onclick={() => goToPage(current + 1)}
          disabled={current >= total}
          class="p-2 rounded-lg hover:bg-muted transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          aria-label="Next page"
        >
          <ChevronRight class="w-4 h-4" />
        </button>
      </div>
    </div>
  {/if}
{/if}
