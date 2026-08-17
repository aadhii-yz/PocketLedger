<script lang="ts">
  import { AlertCircle, Receipt, Trash2, X } from "lucide-svelte";
  import { customFetch, pb } from "$lib/pb";
  import { confirmDialog } from "$lib/confirmDialog.svelte";
  import { fade } from "svelte/transition";

  interface BillRow {
    id: string;
    bill_number: string;
    shop_name?: string;
    customer_name: string;
    grand_total: number;
    payment_method: string;
    payment_status: string;
    created: string;
  }

  interface BillItem {
    product_name: string;
    quantity: number;
    unit_price: number;
    tax_rate: number;
    line_total: number;
  }

  interface BillReturn {
    id: string;
    created: string;
    note: string;
    refund_total: number;
    items: {
      product_name: string;
      quantity: number;
      refund_amount: number;
    }[];
  }

  let {
    bill,
    onclose,
    ondeleted,
    canDelete = false,
  }: {
    bill: BillRow | null;
    onclose: () => void;
    ondeleted?: () => void;
    canDelete?: boolean;
  } = $props();

  let items = $state<BillItem[]>([]);
  let returns = $state<BillReturn[]>([]);
  let subtotal = $state(0);
  let taxTotal = $state(0);
  let discount = $state(0);
  let customerPhone = $state("");
  let notes = $state("");
  let shopName = $state("");
  let loading = $state(false);
  let deleting = $state(false);
  let loadError = $state("");

  const totalRefunded = $derived(
    returns.reduce((sum, r) => sum + (r.refund_total || 0), 0),
  );

  function formatDate(d: string) {
    return new Date(d).toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  $effect(() => {
    const id = bill?.id;
    if (!id) return;
    loading = true;
    loadError = "";
    items = [];
    returns = [];
    (async () => {
      try {
        const [billRecord, itemRecords, returnRecords, returnItemRecords] =
          await Promise.all([
            pb.collection("bills").getOne(id, { expand: "shop" }),
            pb.collection("bill_items").getFullList({ filter: `bill = "${id}"` }),
            pb
              .collection("bill_returns")
              .getFullList({ filter: `bill = "${id}"`, sort: "-created" }),
            pb
              .collection("bill_return_items")
              .getFullList({ filter: `bill = "${id}"`, sort: "created" }),
          ]);
        const rec = billRecord as any;
        subtotal = rec.subtotal || 0;
        taxTotal = rec.tax_total || 0;
        discount = rec.discount || 0;
        customerPhone = rec.customer_phone || "";
        notes = rec.notes || "";
        shopName =
          bill?.shop_name || rec.expand?.shop?.name || "";
        items = (itemRecords as any[]).map((i) => ({
          product_name: i.product_name,
          quantity: i.quantity,
          unit_price: i.unit_price,
          tax_rate: i.tax_rate || 0,
          line_total: i.line_total,
        }));
        // Group return line items under their return header.
        const byReturn = new Map<string, BillReturn>();
        for (const r of returnRecords as any[]) {
          byReturn.set(r.id, {
            id: r.id,
            created: r.created,
            note: r.note || "",
            refund_total: r.refund_total || 0,
            items: [],
          });
        }
        for (const ri of returnItemRecords as any[]) {
          const parent = byReturn.get(ri.bill_return);
          if (!parent) continue;
          parent.items.push({
            product_name: ri.product_name,
            quantity: ri.quantity,
            refund_amount: ri.refund_amount || 0,
          });
        }
        returns = [...byReturn.values()];
      } catch (e: any) {
        loadError = e.message || "Failed to load bill details";
      } finally {
        loading = false;
      }
    })();
  });

  async function handleDelete() {
    if (!bill) return;
    if (
      !(await confirmDialog(
        "Are you sure you want to delete this bill? This action cannot be undone. Stock will be restored.",
        { title: "Delete Bill", confirmText: "Delete Bill" },
      ))
    )
      return;
    deleting = true;
    try {
      await customFetch(`/bills/delete/${bill.id}`, { method: "POST" });
      onclose();
      ondeleted?.();
    } catch (e: any) {
      loadError = "Failed to delete bill: " + e.message;
    } finally {
      deleting = false;
    }
  }
</script>

{#if bill}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
    onclick={onclose}
    transition:fade={{ duration: 150 }}
  >
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="bg-background rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
      onclick={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
    >
      <!-- Header -->
      <div
        class="sticky top-0 bg-background border-b border-border px-4 py-3 flex items-center justify-between z-10"
      >
        <div class="flex items-center gap-2">
          <Receipt class="w-5 h-5 text-primary" />
          <div>
            <h2 class="text-lg font-semibold">{bill.bill_number}</h2>
            <p class="text-sm text-muted-foreground">{shopName || "—"}</p>
          </div>
        </div>
        <button
          onclick={onclose}
          class="p-2 hover:bg-muted rounded-lg transition-colors"
          aria-label="Close"
        >
          <X class="w-5 h-5" />
        </button>
      </div>

      <div class="p-4 space-y-4">
        {#if loadError}
          <div
            class="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
          >
            <AlertCircle class="w-4 h-4 shrink-0" />
            {loadError}
          </div>
        {/if}

        <!-- Customer Info -->
        <div class="grid grid-cols-2 gap-4 text-sm">
          <div>
            <p class="text-muted-foreground text-xs uppercase tracking-wide">Customer</p>
            <p class="font-medium">{bill.customer_name || "—"}</p>
          </div>
          <div>
            <p class="text-muted-foreground text-xs uppercase tracking-wide">Phone</p>
            <p class="font-medium">{customerPhone || "—"}</p>
          </div>
          <div>
            <p class="text-muted-foreground text-xs uppercase tracking-wide">Date</p>
            <p class="font-medium">{formatDate(bill.created)}</p>
          </div>
          <div>
            <p class="text-muted-foreground text-xs uppercase tracking-wide">Payment</p>
            <p class="font-medium capitalize">{bill.payment_method}</p>
          </div>
        </div>

        <!-- Items Table -->
        <div>
          <p class="text-muted-foreground text-xs uppercase tracking-wide mb-2">Items</p>
          {#if loading}
            <p class="text-center py-6 text-sm text-muted-foreground">Loading items…</p>
          {:else}
            <div class="overflow-x-auto border border-border rounded-lg">
              <table class="w-full text-sm">
                <thead class="bg-muted">
                  <tr>
                    <th class="text-left px-4 py-2">Product</th>
                    <th class="text-right px-4 py-2">Qty</th>
                    <th class="text-right px-4 py-2">Rate</th>
                    <th class="text-right px-4 py-2">GST</th>
                    <th class="text-right px-4 py-2">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {#each items as item}
                    <tr class="border-t border-border">
                      <td class="px-4 py-2">{item.product_name}</td>
                      <td class="text-right px-4 py-2">{item.quantity}</td>
                      <td class="text-right px-4 py-2">₹{item.unit_price.toLocaleString()}</td>
                      <td class="text-right px-4 py-2">{item.tax_rate}%</td>
                      <td class="text-right px-4 py-2 font-medium">₹{item.line_total.toLocaleString()}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>

            <!-- Totals -->
            <div class="ml-auto w-full sm:w-64 mt-2 space-y-1 text-sm">
              <div class="flex justify-between">
                <span class="text-muted-foreground">Subtotal</span>
                <span>₹{subtotal.toLocaleString()}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-muted-foreground">GST</span>
                <span>₹{taxTotal.toLocaleString()}</span>
              </div>
              {#if discount > 0}
                <div class="flex justify-between">
                  <span class="text-muted-foreground">Discount</span>
                  <span class="text-destructive">-₹{discount.toLocaleString()}</span>
                </div>
              {/if}
              {#if totalRefunded > 0}
                <div class="flex justify-between">
                  <span class="text-muted-foreground">Refunded</span>
                  <span class="text-destructive">-₹{totalRefunded.toLocaleString()}</span>
                </div>
              {/if}
              <div class="flex justify-between font-bold text-sm border-t border-border pt-1">
                <span>Grand Total</span>
                <span class="text-primary">₹{bill.grand_total.toLocaleString()}</span>
              </div>
              {#if totalRefunded > 0}
                <div class="flex justify-between text-xs text-muted-foreground">
                  <span>Net paid</span>
                  <span>₹{Math.max(0, bill.grand_total - totalRefunded).toLocaleString()}</span>
                </div>
              {/if}
            </div>
          {/if}
        </div>

        <!-- Returns -->
        {#if returns.length > 0}
          <div>
            <p class="text-muted-foreground text-xs uppercase tracking-wide mb-2">
              Returns ({returns.length})
            </p>
            <div class="space-y-3">
              {#each returns as ret}
                <div class="border border-red-200 rounded-lg overflow-hidden">
                  <div
                    class="flex items-center justify-between px-4 py-2 bg-red-50 text-sm"
                  >
                    <span class="font-medium">
                      Returned {formatDate(ret.created)}
                    </span>
                    <span class="font-semibold text-destructive">
                      -₹{ret.refund_total.toLocaleString()}
                    </span>
                  </div>
                  {#if ret.items.length > 0}
                    <div class="divide-y divide-border">
                      {#each ret.items as ri}
                        <div class="flex items-center justify-between px-4 py-2 text-sm">
                          <span class="min-w-0 truncate pr-2">{ri.product_name}</span>
                          <span class="text-muted-foreground whitespace-nowrap">
                            {ri.quantity} × ₹{ri.refund_amount.toLocaleString()}
                          </span>
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if ret.note}
                    <p class="px-4 py-2 text-xs text-muted-foreground border-t border-border bg-muted/30">
                      {ret.note}
                    </p>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        {/if}

        <!-- Notes -->
        {#if notes}
          <div>
            <p class="text-muted-foreground text-xs uppercase tracking-wide mb-1">Notes</p>
            <p class="text-sm bg-muted rounded-lg px-4 py-2">{notes}</p>
          </div>
        {/if}

        <!-- Actions -->
        {#if canDelete}
          <div class="flex justify-end gap-2 pt-3 border-t border-border">
            <button
              onclick={handleDelete}
              disabled={deleting}
              class="flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-destructive text-destructive-foreground rounded-lg hover:opacity-90 disabled:opacity-50 transition-all"
            >
              <Trash2 class="w-4 h-4" />
              {deleting ? "Deleting…" : "Delete Bill"}
            </button>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}
