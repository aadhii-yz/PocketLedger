<script lang="ts">
  import { customFetch, pb } from "$lib/pb";
  import { AlertCircle, RefreshCw, Undo2, X } from "lucide-svelte";
  import { onMount } from "svelte";

  interface BillItem {
    id: string;
    product_name: string;
    quantity: number;
    unit_price: number;
    tax_rate: number;
    discount_percent: number;
    discount_amount: number;
    line_total: number;
  }

  interface Bill {
    id: string;
    bill_number: string;
    subtotal: number;
    tax_total: number;
    discount: number;
    grand_total: number;
    payment_status: string;
    items?: BillItem[];
  }

  interface ReturnRow {
    billItemId: string;
    productName: string;
    unitPrice: number;
    taxRate: number;
    quantity: number;
    returned: number;
    remaining: number;
    lineTotal: number;
    taxAmount: number;
    discountPercent: number;
    selected: boolean;
    returnQty: number;
  }

  interface Props {
    bill: Bill;
    shopName: string;
    onClose: () => void;
    onReturned: (refundTotal: number, billNumber: string) => void;
  }

  let { bill, shopName, onClose, onReturned }: Props = $props();

  let rows = $state<ReturnRow[]>([]);
  let loading = $state(true);
  let saving = $state(false);
  let errorMsg = $state("");
  let note = $state("");

  function round2(v: number) {
    return Math.round(v * 100) / 100;
  }

  // Mirrors the backend refund math: per-line (discounted pre-tax + tax) scaled
  // by the returned fraction, then by grand_total/grossOfBill so a whole-bill
  // discount is allocated proportionally across returned lines.
  const lineDiscountTotal = $derived(
    (bill.items || []).reduce<number>(
      (sum, i) => sum + (i.discount_amount || 0),
      0,
    ),
  );
  const grossOfBill = $derived(
    (bill.subtotal || 0) + (bill.tax_total || 0) - lineDiscountTotal,
  );
  const ratio = $derived(
    grossOfBill > 0 ? Math.min(1, Math.max(0, bill.grand_total / grossOfBill)) : 0,
  );

  const selectedRows = $derived(rows.filter((r) => r.selected && r.returnQty > 0));

  const totalRefund = $derived(
    selectedRows.reduce((sum, r) => {
      const fraction = r.quantity > 0 ? r.returnQty / r.quantity : 0;
      return sum + round2((r.lineTotal + r.taxAmount) * fraction * ratio);
    }, 0),
  );

  onMount(async () => {
    try {
      const records = await pb.collection("bill_return_items").getFullList({
        filter: `bill = "${bill.id}"`,
        sort: "created",
      });
      const returnedByItem = new Map<string, number>();
      for (const rec of records as any[]) {
        returnedByItem.set(
          rec.bill_item,
          (returnedByItem.get(rec.bill_item) || 0) + rec.quantity,
        );
      }
      rows = (bill.items || []).map((i: BillItem) => {
        const returned = returnedByItem.get(i.id) || 0;
        const remaining = Math.max(0, i.quantity - returned);
        const taxRate = i.tax_rate || 0;
        return {
          billItemId: i.id,
          productName: i.product_name,
          unitPrice: i.unit_price,
          taxRate,
          quantity: i.quantity,
          returned,
          remaining,
          lineTotal: i.line_total,
          taxAmount: i.line_total * (taxRate / 100),
          discountPercent: i.discount_percent || 0,
          selected: false,
          returnQty: remaining,
        };
      });
    } catch (e: any) {
      errorMsg = e.message || "Failed to load return history";
    } finally {
      loading = false;
    }
  });

  function rowRefund(r: ReturnRow) {
    const fraction = r.quantity > 0 ? r.returnQty / r.quantity : 0;
    return round2((r.lineTotal + r.taxAmount) * fraction * ratio);
  }

  function updateQty(r: ReturnRow, raw: string, el: HTMLInputElement) {
    const v = parseFloat(raw);
    if (Number.isNaN(v)) {
      // Cleared/invalid input — exclude the row until a valid qty is entered.
      r.returnQty = 0;
      return;
    }
    // Clamp to [1, remaining] and mirror the clamped value back into the
    // input so the user sees what will actually be submitted.
    const clamped = Math.min(Math.max(1, v), Math.max(0, r.remaining));
    r.returnQty = clamped;
    el.value = String(clamped);
  }

  async function confirmReturn() {
    if (selectedRows.length === 0) {
      errorMsg = "Select at least one item to return";
      return;
    }
    saving = true;
    errorMsg = "";
    try {
      const res = await customFetch("/bills/return", {
        method: "POST",
        body: JSON.stringify({
          bill_id: bill.id,
          note: note,
          items: selectedRows.map((r) => ({
            bill_item_id: r.billItemId,
            quantity: r.returnQty,
          })),
        }),
      });
      onReturned(res.refund_total, res.bill_number);
    } catch (e: any) {
      errorMsg = e.message || "Return failed";
    } finally {
      saving = false;
    }
  }
</script>

<div
  role="presentation"
  class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
  onclick={onClose}
>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    role="dialog"
    aria-modal="true"
    tabindex="-1"
    class="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-background rounded-xl shadow-2xl"
    onclick={(e) => e.stopPropagation()}
  >
    <div
      class="sticky top-0 bg-background border-b border-border px-5 py-4 flex items-center justify-between z-30"
    >
      <div class="flex items-center gap-2">
        <Undo2 class="w-5 h-5 text-primary shrink-0" />
        <div>
          <h3 class="text-lg font-semibold">Return Items — {bill.bill_number}</h3>
          <p class="text-sm text-muted-foreground truncate max-w-72">{shopName}</p>
        </div>
      </div>
      <button
        onclick={onClose}
        class="p-2 hover:bg-muted rounded-lg transition-colors"
        aria-label="Close"
      >
        <X class="w-4 h-4 text-muted-foreground" />
      </button>
    </div>

    <div class="p-5">
      {#if loading}
        <div class="flex items-center justify-center py-12 gap-2 text-muted-foreground">
          <RefreshCw class="w-5 h-5 animate-spin" />
          Loading bill items…
        </div>
      {:else if rows.length === 0}
        <div class="text-center py-12 text-muted-foreground">
          This bill has no returnable items.
        </div>
      {:else}
        <p class="text-sm text-muted-foreground mb-3">
          Select the products to return. Stock is restored to {shopName} and the
          refund amount is deducted from its revenue.
        </p>

        {#if errorMsg}
          <div
            class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
          >
            <AlertCircle class="w-4 h-4 shrink-0" />
            {errorMsg}
          </div>
        {/if}

        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-muted-foreground text-xs">
                <th class="text-left pb-2 font-medium w-8"></th>
                <th class="text-left pb-2 font-medium">Product</th>
                <th class="text-center pb-2 font-medium">Sold / Returned</th>
                <th class="text-center pb-2 font-medium">Qty to Return</th>
                <th class="text-right pb-2 font-medium">Refund</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              {#each rows as row (row.billItemId)}
                <tr class="{row.remaining === 0 ? 'opacity-50' : ''}">
                  <td class="py-2 pr-2">
                    <input
                      type="checkbox"
                      class="accent-primary w-4 h-4"
                      disabled={row.remaining === 0}
                      checked={row.selected}
                      onchange={(e) => (row.selected = (e.target as HTMLInputElement).checked)}
                    />
                  </td>
                  <td class="py-2 pr-2">
                    <p class="font-medium">{row.productName}</p>
                    <p class="text-xs text-muted-foreground">
                      ₹{row.unitPrice.toLocaleString()}
                      {#if row.taxRate > 0}+{row.taxRate}% tax{/if}
                      {#if row.discountPercent > 0} · -{row.discountPercent}%{/if}
                    </p>
                  </td>
                  <td class="py-2 text-center text-sm">
                    {#if row.returned > 0}
                      <span class="text-xs px-1.5 py-0.5 rounded-full bg-muted">
                        {row.returned} returned
                      </span>
                      <span class="block text-xs text-muted-foreground">
                        {row.remaining} left of {row.quantity}
                      </span>
                    {:else}
                      <span class="text-muted-foreground">{row.quantity}</span>
                    {/if}
                  </td>
                  <td class="py-2 text-center">
                    <input
                      type="number"
                      min={1}
                      max={row.remaining}
                      value={row.returnQty}
                      disabled={!row.selected || row.remaining === 0}
                      oninput={(e) =>
                        updateQty(
                          row,
                          (e.target as HTMLInputElement).value,
                          e.target as HTMLInputElement,
                        )}
                      class="w-20 px-2 py-1 text-center bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring text-sm disabled:opacity-40"
                    />
                  </td>
                  <td class="py-2 text-right font-medium whitespace-nowrap">
                    ₹{Math.round(rowRefund(row)).toLocaleString()}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>

        <div class="mt-4 pt-3 border-t border-border">
          <label class="block text-xs text-muted-foreground mb-1" for="returnNote"
            >Note (optional)</label
          >
          <input
            id="returnNote"
            type="text"
            bind:value={note}
            placeholder="Reason for return…"
            class="w-full px-3 py-2 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring text-sm"
          />
        </div>

        <div class="mt-4 pt-3 border-t border-border flex items-center justify-between gap-3">
          <div>
            <p class="text-sm text-muted-foreground">Total Refund</p>
            <p class="text-xl font-bold text-primary">
              ₹{Math.round(totalRefund).toLocaleString()}
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button
              onclick={onClose}
              disabled={saving}
              class="px-4 py-2 rounded-lg border border-border text-sm hover:bg-muted transition-colors disabled:opacity-40"
            >Cancel</button>
            <button
              onclick={confirmReturn}
              disabled={saving || selectedRows.length === 0}
              class="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-40"
            >
              {#if saving}
                <RefreshCw class="w-4 h-4 animate-spin" />
              {:else}
                <Undo2 class="w-4 h-4" />
              {/if}
              Confirm Return
            </button>
          </div>
        </div>
      {/if}
    </div>
  </div>
</div>
