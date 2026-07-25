<script lang="ts">
  interface Props {
    value: number;
    onchange: (value: number) => void;
  }

  let { value, onchange }: Props = $props();
</script>

<div class="flex items-center gap-2 text-sm">
  <span class="text-muted-foreground shrink-0">Rows:</span>
  <select
    value={value}
    onchange={(e) => onchange(Number((e.target as HTMLSelectElement).value))}
    class="px-2 py-1 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring text-sm"
  >
    <option value={10}>10</option>
    <option value={20}>20</option>
    <option value={50}>50</option>
    <option value={100}>100</option>
    <option value={0}>All</option>
  </select>
</div>
