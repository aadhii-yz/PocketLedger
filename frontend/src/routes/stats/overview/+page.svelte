<script lang="ts">
  import Card from "$lib/components/Card.svelte";
  import Button from "$lib/components/Button.svelte";
  import Input from "$lib/components/Input.svelte";
  import StatCard from "$lib/components/StatCard.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    LayoutDashboard,
    TrendingUp,
    Package,
    FileText,
    Users,
    Store,
    DollarSign,
    ArrowRight,
    AlertCircle,
    Warehouse,
    ArrowLeftRight,
    ShoppingBag,
    Plus,
    X,
    Receipt,
    Printer,
    Trash2,
  } from "lucide-svelte";
  import DataTable from "$lib/components/DataTable.svelte";
  import RowsPerPageSelector from "$lib/components/RowsPerPageSelector.svelte";
  import { customFetch, pb } from "$lib/pb";
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { slide, fade } from "svelte/transition";

  const role = (pb.authStore.record as any)?.role ?? "";
  const canManageShops = role === "admin" || role === "manager";
  const isManager = role === "manager" || role === "admin";

  interface ShopStats {
    id: string;
    name: string;
    today_revenue: number;
    month_revenue: number;
  }

  interface GlobalStats {
    today_revenue: number;
    week_revenue: number;
    month_revenue: number;
  }

  interface Bill {
    id: string;
    bill_number: string;
    shop_name: string;
    customer_name: string;
    grand_total: number;
    payment_method: string;
    payment_status: string;
    created: string;
  }

  let globalStats = $state<GlobalStats | null>(null);
  let shopStats = $state<ShopStats[]>([]);
  let loading = $state(true);
  let errorMsg = $state("");

  let bills = $state<Bill[]>([]);
  let billsPage = $state(1);
  let billsTotalPages = $state(1);
  let billsLoading = $state(false);
  let billsPerPage = $state(10);

  let showAddForm = $state(false);
  let saving = $state(false);
  let formError = $state("");
  let formData = $state({ name: "", address: "", phone: "" });

  // ── Bill Detail Modal ──
  interface BillDetail extends Bill {
    items: Array<{
      product_name: string;
      quantity: number;
      unit_price: number;
      tax_rate: number;
      line_total: number;
    }>;
    subtotal: number;
    tax_total: number;
    discount: number;
    customer_phone: string;
    notes: string;
  }
  let selectedBill = $state<BillDetail | null>(null);
  let showBillModal = $state(false);
  let billItemsLoading = $state(false);
  let deletingBill = $state(false);

  async function loadBills(pageNum = 1) {
    billsLoading = true;
    try {
      const mapBill = (b: any) => ({
        id: b.id,
        bill_number: b.bill_number,
        shop_name: b.expand?.shop?.name || "—",
        customer_name: b.customer_name || "—",
        grand_total: b.grand_total,
        payment_method: b.payment_method,
        payment_status: b.payment_status,
        created: b.created,
      });
      if (billsPerPage === 0) {
        const result = await pb
          .collection("bills")
          .getFullList({ sort: "-created", expand: "shop" });
        bills = result.map(mapBill);
        billsTotalPages = 1;
        billsPage = 1;
      } else {
        const result = await pb
          .collection("bills")
          .getList(pageNum, billsPerPage, {
            sort: "-created",
            expand: "shop",
          });
        bills = result.items.map(mapBill);
        billsTotalPages = result.totalPages;
        billsPage = pageNum;
      }
    } catch (e: any) {
      console.error("Failed to load bills", e);
    } finally {
      billsLoading = false;
    }
  }

  const statusColors: Record<string, string> = {
    paid: "bg-green-100 text-green-800",
    pending: "bg-yellow-100 text-yellow-800",
    partial: "bg-blue-100 text-blue-800",
  };

  function formatDate(d: string) {
    return new Date(d).toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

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

  async function loadData() {
    try {
      const [aggregateStats, shopRecords] = await Promise.all([
        customFetch("/stats/dashboard"),
        pb.collection("locations").getFullList({
          filter: "type = 'shop' && is_active = true",
          sort: "name",
        }),
      ]);

      globalStats = {
        today_revenue: aggregateStats.today_revenue,
        week_revenue: aggregateStats.week_revenue,
        month_revenue: aggregateStats.month_revenue,
      };

      const perShop = await Promise.all(
        shopRecords.map(async (shop: any) => {
          try {
            const s = await customFetch(`/stats/dashboard?shop_id=${shop.id}`);
            return {
              id: shop.id,
              name: shop.name,
              today_revenue: s.today_revenue,
              month_revenue: s.month_revenue,
            };
          } catch {
            return {
              id: shop.id,
              name: shop.name,
              today_revenue: 0,
              month_revenue: 0,
            };
          }
        }),
      );
      shopStats = perShop;
    } catch (e: any) {
      errorMsg = e.message || "Failed to load stats";
    } finally {
      loading = false;
    }
  }

  async function openBillDetail(bill: Bill) {
    billItemsLoading = true;
    try {
      const [billRecord, items] = await Promise.all([
        pb.collection("bills").getOne(bill.id),
        pb.collection("bill_items").getFullList({
          filter: `bill = "${bill.id}"`,
        }),
      ]);
      selectedBill = {
        ...bill,
        items: (items as any[]).map((i) => ({
          product_name: i.product_name,
          quantity: i.quantity,
          unit_price: i.unit_price,
          tax_rate: i.tax_rate || 0,
          line_total: i.line_total,
        })),
        subtotal: (billRecord as any).subtotal || 0,
        tax_total: (billRecord as any).tax_total || 0,
        discount: (billRecord as any).discount || 0,
        customer_phone: (billRecord as any).customer_phone || "",
        notes: (billRecord as any).notes || "",
      };
      showBillModal = true;
    } catch (e: any) {
      errorMsg = "Failed to load bill details: " + e.message;
    } finally {
      billItemsLoading = false;
    }
  }

  function closeBillModal() {
    showBillModal = false;
    selectedBill = null;
  }

  async function handleDeleteBill(id: string) {
    if (!confirm("Are you sure you want to delete this bill? This action cannot be undone. Stock will be restored.")) return;
    deletingBill = true;
    try {
      await customFetch(`/bills/delete/${id}`, { method: "POST" });
      closeBillModal();
      await loadBills(billsPage);
    } catch (e: any) {
      errorMsg = "Failed to delete bill: " + e.message;
    } finally {
      deletingBill = false;
    }
  }

  onMount(async () => {
    await loadData();
    await loadBills();
  });

  async function handleAddShop(e: SubmitEvent) {
    e.preventDefault();
    saving = true;
    formError = "";
    try {
      await customFetch("/locations", {
        method: "POST",
        body: JSON.stringify({
          name: formData.name.trim(),
          type: "shop",
          address: formData.address.trim(),
          phone: formData.phone.trim(),
        }),
      });
      formData = { name: "", address: "", phone: "" };
      showAddForm = false;
      loading = true;
      await loadData();
    } catch (e: any) {
      formError = e.message || "Failed to create shop";
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head>
  <title>Shop Overview — My Garments</title>
</svelte:head>


    <div class="flex items-start justify-between mb-6">
      <div>
        <h1 class="text-2xl md:text-3xl lg:text-4xl">Shop Overview</h1>
        <p class="text-muted-foreground text-sm md:text-base">
          All-shop aggregate stats and per-shop comparison
        </p>
      </div>
      {#if canManageShops}
        <Button
          variant={showAddForm ? "outline" : "primary"}
          icon={showAddForm ? X : Plus}
          onclick={() => {
            showAddForm = !showAddForm;
            formError = "";
            formData = { name: "", address: "", phone: "" };
          }}
        >
          {showAddForm ? "Cancel" : "Add Shop"}
        </Button>
      {/if}
    </div>

    {#if canManageShops && showAddForm}
      <div transition:slide={{ duration: 300 }} class="mb-6">
        <Card>
          <h3 class="text-base font-medium mb-4">New Shop</h3>
          {#if formError}
            <div
              class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
            >
              <AlertCircle class="w-4 h-4" />{formError}
            </div>
          {/if}
          <form onsubmit={handleAddShop} class="space-y-2">
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Input label="Shop Name" bind:value={formData.name} required />
              <Input label="Address" bind:value={formData.address} />
              <Input label="Phone" bind:value={formData.phone} />
            </div>
            <div class="flex justify-end pt-2">
              <Button type="submit" disabled={saving}>
                {saving ? "Creating…" : "Create Shop"}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    {/if}

    {#if errorMsg}
      <div
        class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
      >
        <AlertCircle class="w-4 h-4" />{errorMsg}
      </div>
    {/if}

    {#if loading}
      <LoadingSpinner />
    {:else}
      <!-- Aggregate summary -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
        <StatCard
          title="Today (All Shops)"
          value={`₹${(globalStats?.today_revenue || 0).toLocaleString()}`}
          change="Paid bills today"
          icon={DollarSign}
          trend="up"
          delay={0}
        />
        <StatCard
          title="This Week"
          value={`₹${(globalStats?.week_revenue || 0).toLocaleString()}`}
          change="Last 7 days"
          icon={TrendingUp}
          trend="up"
          delay={0.1}
        />
        <StatCard
          title="This Month"
          value={`₹${(globalStats?.month_revenue || 0).toLocaleString()}`}
          change="Current month"
          icon={DollarSign}
          trend="up"
          delay={0.2}
        />
      </div>

      <!-- Per-shop comparison -->
      <Card>
        <h3 class="text-lg mb-4">Per-Shop Breakdown</h3>
        {#if shopStats.length === 0}
          <div class="text-center py-8 text-muted-foreground">
            <Store class="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p class="text-sm">
              No shops found.{canManageShops
                ? ' Use "Add Shop" to create one.'
                : ""}
            </p>
          </div>
        {:else}
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {#each shopStats as shop (shop.id)}
              <button
                onclick={() => goto(`/stats/${shop.id}`)}
                class="p-4 border border-border rounded-xl text-left hover:border-primary/50 hover:shadow-md transition-all group"
              >
                <div class="flex items-center justify-between mb-3">
                  <div class="flex items-center gap-2">
                    <Store class="w-5 h-5 text-primary" />
                    <span class="font-medium">{shop.name}</span>
                  </div>
                  <ArrowRight
                    class="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors"
                  />
                </div>
                <div class="space-y-1">
                  <div class="flex justify-between text-sm">
                    <span class="text-muted-foreground">Today</span>
                    <span class="font-medium text-primary"
                      >₹{shop.today_revenue.toLocaleString()}</span
                    >
                  </div>
                  <div class="flex justify-between text-sm">
                    <span class="text-muted-foreground">This Month</span>
                    <span class="font-medium"
                      >₹{shop.month_revenue.toLocaleString()}</span
                    >
                  </div>
                </div>
              </button>
            {/each}
          </div>
        {/if}
      </Card>
    {/if}

    <!-- All Bills -->
    <Card class="mt-6">
      <div class="flex items-center justify-between mb-4">
        <div class="flex items-center gap-2">
          <Receipt class="w-5 h-5 text-primary" />
          <h3 class="text-lg">All Bills</h3>
        </div>
        {#if bills.length > 0 && billsTotalPages > 1}
          <RowsPerPageSelector
            value={billsPerPage}
            onchange={(v) => {
              billsPerPage = v;
              loadBills(1);
            }}
          />
        {/if}
      </div>

      {#if billsLoading}
        <div class="text-center py-10 text-muted-foreground text-sm">
          Loading bills…
        </div>
      {:else if bills.length === 0}
        <div class="text-center py-10">
          <Receipt class="w-12 h-12 mx-auto mb-3 opacity-20" />
          <p class="text-muted-foreground text-sm">No bills found</p>
        </div>
      {:else}
        {#snippet billCell(row: any, column: any)}
          {#if column.header === "Total"}
            <span class="font-semibold text-primary">₹{Math.round(row.grand_total).toLocaleString()}</span>
          {:else if column.header === "Payment"}
            <span class="capitalize text-muted-foreground">{row.payment_method}</span>
          {:else if column.header === "Status"}
            <span class="px-2 py-0.5 rounded-full text-xs font-medium {statusColors[row.payment_status] || 'bg-muted text-muted-foreground'}">
              {row.payment_status}
            </span>
          {:else if column.header === "Date"}
            <span class="whitespace-nowrap">{formatDate(row.created)}</span>
          {:else}
            {row[column.accessor]}
          {/if}
        {/snippet}

        <DataTable
          data={bills}
          columns={[
            { header: "Bill #", accessor: "bill_number", sortable: true },
            { header: "Shop", accessor: "shop_name", sortable: true },
            { header: "Customer", accessor: "customer_name", sortable: true },
            { header: "Date", accessor: "created", sortable: true },
            { header: "Total", accessor: "grand_total", sortable: true },
            { header: "Payment", accessor: "payment_method", sortable: true },
            { header: "Status", accessor: "payment_status", sortable: true },
          ]}
          cell={billCell}
          sortable
          paginated
          externalPage={billsPage}
          externalTotalPages={billsTotalPages}
          onpagechange={(p) => loadBills(p)}
          onrowclick={openBillDetail}
        />
      {/if}
    </Card>

    <!-- Bill Detail Modal -->
    {#if showBillModal && selectedBill}
      <div
        class="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
        onclick={closeBillModal}
        transition:fade={{ duration: 150 }}
      >
        <div
          class="bg-background rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
          onclick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
        >
          <!-- Header -->
          <div class="sticky top-0 bg-background border-b border-border px-4 py-3 flex items-center justify-between z-10">
            <div class="flex items-center gap-2">
              <Receipt class="w-5 h-5 text-primary" />
              <div>
                <h2 class="text-lg font-semibold">{selectedBill.bill_number}</h2>
                <p class="text-sm text-muted-foreground">{selectedBill.shop_name}</p>
              </div>
            </div>
            <button
              onclick={closeBillModal}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-5 h-5" />
            </button>
          </div>

          <div class="p-4 space-y-4">
            <!-- Customer Info -->
            <div class="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p class="text-muted-foreground text-xs uppercase tracking-wide">Customer</p>
                <p class="font-medium">{selectedBill.customer_name || "—"}</p>
              </div>
              <div>
                <p class="text-muted-foreground text-xs uppercase tracking-wide">Phone</p>
                <p class="font-medium">{selectedBill.customer_phone || "—"}</p>
              </div>
              <div>
                <p class="text-muted-foreground text-xs uppercase tracking-wide">Date</p>
                <p class="font-medium">{formatDate(selectedBill.created)}</p>
              </div>
              <div>
                <p class="text-muted-foreground text-xs uppercase tracking-wide">Payment</p>
                <p class="font-medium capitalize">{selectedBill.payment_method}</p>
              </div>
            </div>

            <!-- Items Table -->
            <div>
              <p class="text-muted-foreground text-xs uppercase tracking-wide mb-2">Items</p>
              {#if billItemsLoading}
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
                      {#each selectedBill.items as item}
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
                    <span>₹{(selectedBill.subtotal || 0).toLocaleString()}</span>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-muted-foreground">GST</span>
                    <span>₹{(selectedBill.tax_total || 0).toLocaleString()}</span>
                  </div>
                  {#if selectedBill.discount > 0}
                    <div class="flex justify-between">
                      <span class="text-muted-foreground">Discount</span>
                      <span class="text-destructive">-₹{selectedBill.discount.toLocaleString()}</span>
                    </div>
                  {/if}
                  <div class="flex justify-between font-bold text-sm border-t border-border pt-1">
                    <span>Grand Total</span>
                    <span class="text-primary">₹{selectedBill.grand_total.toLocaleString()}</span>
                  </div>
                </div>
              {/if}
            </div>

            <!-- Notes -->
            {#if selectedBill.notes}
              <div>
                <p class="text-muted-foreground text-xs uppercase tracking-wide mb-1">Notes</p>
                <p class="text-sm bg-muted rounded-lg px-4 py-2">{selectedBill.notes}</p>
              </div>
            {/if}

            <!-- Actions -->
            {#if isManager}
              {@const billId = selectedBill!.id}
              <div class="flex justify-end gap-2 pt-3 border-t border-border">
                <button
                  onclick={() => handleDeleteBill(billId)}
                  disabled={deletingBill}
                  class="flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-destructive text-destructive-foreground rounded-lg hover:opacity-90 disabled:opacity-50 transition-all"
                >
                  <Trash2 class="w-4 h-4" />
                  {deletingBill ? "Deleting…" : "Delete Bill"}
                </button>
              </div>
            {/if}
          </div>
        </div>
      </div>
    {/if}
