<script lang="ts">
  import Card from "$lib/components/Card.svelte";
  import StatCard from "$lib/components/StatCard.svelte";
  import Button from "$lib/components/Button.svelte";
  import DataTable from "$lib/components/DataTable.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    Package,
    ShoppingBag,
    Warehouse,
    Store,
    ArrowLeftRight,
    AlertTriangle,
    AlertCircle,
    TrendingUp,
    Check,
    Edit,
    X,
    Coins,
    DollarSign,
  } from "lucide-svelte";
  import { pb, customFetch } from "$lib/pb";
  import { StockAdjustFormSchema, firstError } from "$lib/schemas";
  import { onMount } from "svelte";

  interface Shop {
    id: string;
    name: string;
  }

  interface ShopStockRow {
    stockId: string;
    productId: string;
    name: string;
    sku: string;
    barcode: string;
    category: string;
    costPrice: number;
    sellingPrice: number;
    quantity: number;
    lowStockThreshold: number;
  }

  interface LowStockAlert {
    product_id: string;
    product_name: string;
    quantity: number;
    low_stock_threshold: number;
  }

  // ── Reorder threshold editing ───────────────────────────────────────────────
  let editingThreshold = $state<string | null>(null);
  let thresholdEditValue = $state("");
  let savingThreshold = $state(false);
  let userRole = $derived(pb.authStore.record?.role || "");
  let canEditThreshold = $derived(userRole === "admin" || userRole === "manager" || userRole === "stock_entry");

  let shops = $state<Shop[]>([]);
  let selectedShopId = $state("");
  let shopStock = $state<ShopStockRow[]>([]);
  let lowStockAlerts = $state<LowStockAlert[]>([]);
  let loading = $state(true);
  let loadingStock = $state(false);
  let errorMsg = $state("");

  // ── Single-product adjust modal ────────────────────────────────────────────
  let showAdjustModal = $state(false);
  let adjustSaving = $state(false);
  let adjustForm = $state({
    productId: "",
    productName: "",
    quantity: "",
    type: "purchase",
    note: "",
  });

  onMount(async () => {
    try {
      const records = await pb.collection("locations").getFullList({
        filter: "type = 'shop' && is_active = true",
        sort: "name",
      });
      shops = records.map((r: any) => ({ id: r.id, name: r.name }));
      if (shops.length > 0) {
        selectedShopId = shops[0].id;
        await loadShopStock(selectedShopId);
      }
    } catch (e: any) {
      errorMsg = e.message || "Failed to load shops";
    } finally {
      loading = false;
    }
  });

  async function loadShopStock(shopId: string) {
    loadingStock = true;
    errorMsg = "";
    try {
      const [stockRecords, alertsData] = await Promise.all([
        pb.collection("stock").getFullList({
          filter: `location = "${shopId}"`,
          expand: "product,product.category",
        }),
        customFetch(`/stock/alerts?location_id=${shopId}`),
      ]);

      shopStock = (stockRecords as any[])
        .filter((s) => !s.expand?.product || s.expand.product.is_active !== false)
        .map((s: any) => ({
        stockId: s.id,
        productId: s.product,
        name: s.expand?.product?.name || "Unknown",
        sku: s.expand?.product?.sku || "",
        barcode: s.expand?.product?.barcode || "",
        category: s.expand?.product?.expand?.category?.name || "",
        costPrice: s.expand?.product?.cost_price || 0,
        sellingPrice: s.expand?.product?.selling_price || 0,
        quantity: s.quantity as number,
        lowStockThreshold: s.low_stock_threshold as number,
      }));

      lowStockAlerts = alertsData || [];
    } catch (e: any) {
      errorMsg = e.message || "Failed to load shop stock";
    } finally {
      loadingStock = false;
    }
  }

  async function handleShopChange(shopId: string) {
    selectedShopId = shopId;
    await loadShopStock(shopId);
  }

  // ── Single-product adjust modal ────────────────────────────────────────────
  function openAdjust(row: ShopStockRow, e?: Event) {
    e?.stopPropagation();
    adjustForm = {
      productId: row.productId,
      productName: row.name,
      quantity: "",
      type: "purchase",
      note: "",
    };
    showAdjustModal = true;
    errorMsg = "";
  }

  function closeAdjustModal() {
    showAdjustModal = false;
    errorMsg = "";
  }

  async function handleAdjustSubmit(e: SubmitEvent) {
    e.preventDefault();
    const parsed = StockAdjustFormSchema.safeParse({
      productId: adjustForm.productId,
      quantity: adjustForm.quantity,
      type: adjustForm.type,
      note: adjustForm.note,
    });
    if (!parsed.success) {
      errorMsg = firstError(parsed.error);
      return;
    }
    adjustSaving = true;
    errorMsg = "";
    try {
      await customFetch("/stock/adjust", {
        method: "POST",
        body: JSON.stringify({
          product_id: parsed.data.productId,
          location_id: selectedShopId,
          quantity: parsed.data.quantity,
          type: parsed.data.type,
          note: parsed.data.note || `${parsed.data.type} entry`,
        }),
      });
      closeAdjustModal();
      await loadShopStock(selectedShopId);
    } catch (e: any) {
      errorMsg = e.message || "Failed to adjust stock";
      // Form stays open so the user can correct and retry.
    } finally {
      adjustSaving = false;
    }
  }

  // ── Summary cards (per selected shop) ──────────────────────────────────────
  let totalCostValue = $derived(
    shopStock.reduce((s, r) => s + r.costPrice * r.quantity, 0),
  );

  let totalValue = $derived(
    shopStock.reduce((s, r) => s + r.sellingPrice * r.quantity, 0),
  );

  let lowStockCount = $derived(
    shopStock.filter(
      (r) => r.lowStockThreshold > 0 && r.quantity <= r.lowStockThreshold,
    ).length,
  );

  // ── Reorder threshold save ─────────────────────────────────────────────────
  async function saveThreshold(stockId: string) {
    if (!stockId || thresholdEditValue === "") return;
    savingThreshold = true;
    errorMsg = "";
    try {
      await customFetch("/stock/threshold", {
        method: "POST",
        body: JSON.stringify({ stock_id: stockId, low_stock_threshold: Number(thresholdEditValue) }),
      });
      const item = shopStock.find(s => s.stockId === stockId);
      if (item) item.lowStockThreshold = Number(thresholdEditValue);
      editingThreshold = null;
    } catch (e: any) {
      errorMsg = e.message || "Failed to update reorder threshold";
    } finally {
      savingThreshold = false;
    }
  }

  const columns: any[] = [
    { header: "Product", accessor: "name", sortable: true },
    { header: "Category", accessor: "category", sortable: true },
    { header: "SKU", accessor: "sku", sortable: true },
    { header: "Stock", accessor: "quantity", sortable: true },
    { header: "Price", accessor: "sellingPrice", sortable: true },
    { header: "Reorder At", accessor: "lowStockThreshold", sortable: true },
    { header: "Actions" },
  ];
</script>

<svelte:head>
  <title>Shop Stock — My Garments</title>
</svelte:head>


    <PageHeader
      title="Shop Stock Levels"
      subtitle="View current stock at each shop"
      icon={Store}
    />

    {#if errorMsg}
      <div
        class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
      >
        <AlertCircle class="w-4 h-4" />{errorMsg}
      </div>
    {/if}

    {#if loading}
      <LoadingSpinner />
    {:else if shops.length === 0}
      <Card>
        <div class="text-center py-12 text-muted-foreground">
          <Store class="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p>No active shops found. Create a shop location first.</p>
        </div>
      </Card>
    {:else}
      <!-- Shop selector tabs -->
      <div class="flex gap-2 flex-wrap mb-6">
        {#each shops as shop}
          <button
            onclick={() => handleShopChange(shop.id)}
            class="px-4 py-2 rounded-full text-sm font-medium transition-colors {selectedShopId ===
            shop.id
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:bg-muted/80'}"
          >
            {shop.name}
          </button>
        {/each}
      </div>

      <!-- Summary cards (per selected shop) -->
      <div
        class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6 mb-6"
      >
        <StatCard
          title="Products in Shop"
          value={shopStock.length}
          change="Distinct products"
          icon={Package}
          trend="neutral"
          delay={0}
        />
        <StatCard
          title="Stock Cost Value"
          value={`₹${totalCostValue.toLocaleString("en-IN")}`}
          change="Total inventory"
          icon={Coins}
          trend="neutral"
          delay={0.1}
        />
        <StatCard
          title="Stock Selling Price Value"
          value={`₹${totalValue.toLocaleString("en-IN")}`}
          change="Total inventory"
          icon={DollarSign}
          trend="up"
          delay={0.2}
        />
        <StatCard
          title="Low Stock Items"
          value={lowStockCount}
          change="Need reorder"
          icon={AlertTriangle}
          trend="down"
          delay={0.3}
        />
      </div>

      {#if lowStockAlerts.length > 0}
        <Card class="mb-6 border-yellow-200 bg-yellow-50">
          <div class="flex items-center gap-2 mb-3">
            <AlertTriangle class="w-5 h-5 text-yellow-600" />
            <h3 class="text-yellow-800 font-medium">
              Low Stock Alerts ({lowStockAlerts.length})
            </h3>
          </div>
          <div class="flex flex-wrap gap-2">
            {#each lowStockAlerts as alert}
              <span
                class="px-3 py-1 bg-yellow-100 text-yellow-800 rounded-full text-sm border border-yellow-200"
              >
                {alert.product_name} — {alert.quantity} left (threshold: {alert.low_stock_threshold})
              </span>
            {/each}
          </div>
        </Card>
      {/if}

      <Card>
        <h3 class="text-lg mb-4">
          {shops.find((s) => s.id === selectedShopId)?.name ?? "Shop"} — Stock ({shopStock.length}
          products)
        </h3>
        {#if loadingStock}
          <LoadingSpinner />
        {:else if shopStock.length === 0}
          <div class="text-center py-12 text-muted-foreground">
            <Package class="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p class="text-sm">
              No stock at this shop. Transfer stock from the warehouse.
            </p>
          </div>
        {:else}
          {#snippet cell(row: any, column: any)}
            {#if column.header === "Category"}
              <span class="px-2 py-1 bg-muted rounded text-sm"
                >{row.category}</span
              >
            {:else if column.header === "SKU"}
              <span class="font-mono text-sm">{row.sku}</span>
            {:else if column.header === "Stock"}
              <div class="flex items-center gap-2">
                <span
                  class="font-medium {row.quantity === 0
                    ? 'text-destructive'
                    : row.lowStockThreshold > 0 &&
                        row.quantity <= row.lowStockThreshold
                      ? 'text-yellow-600'
                      : 'text-green-600'}"
                >
                  {row.quantity}
                </span>
                {#if row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold}
                  <AlertTriangle class="w-4 h-4 text-yellow-500" />
                {/if}
              </div>
            {:else if column.header === "Price"}
              <span>₹{row.sellingPrice.toLocaleString()}</span>
            {:else if column.header === "Reorder At"}
              {#if canEditThreshold && row.stockId}
                {#if editingThreshold === row.stockId}
                  <div class="flex items-center gap-1">
                    <input
                      type="number"
                      bind:value={thresholdEditValue}
                      onkeydown={(e) => {
                        if (e.key === "Enter") saveThreshold(row.stockId);
                        if (e.key === "Escape") editingThreshold = null;
                      }}
                      class="w-16 px-2 py-1 text-sm border border-border rounded outline-none focus:ring-1 focus:ring-ring"
                      min="0"
                      autofocus
                    />
                    <button
                      onclick={() => saveThreshold(row.stockId)}
                      disabled={savingThreshold}
                      class="p-1 text-green-600 hover:bg-green-50 rounded transition-colors"
                      aria-label="Save threshold"
                    >
                      <Check class="w-4 h-4" />
                    </button>
                    <button
                      onclick={() => (editingThreshold = null)}
                      class="p-1 text-muted-foreground hover:bg-muted rounded transition-colors"
                      aria-label="Cancel"
                    >
                      <X class="w-4 h-4" />
                    </button>
                  </div>
                {:else}
                  <button
                    onclick={() => { editingThreshold = row.stockId; thresholdEditValue = String(row.lowStockThreshold || 0); }}
                    class="flex items-center gap-1 px-2 py-1 rounded hover:bg-muted transition-colors group"
                  >
                    <span class="text-sm {row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold ? 'text-yellow-600 font-medium' : 'text-muted-foreground'}">
                      {row.lowStockThreshold > 0 ? row.lowStockThreshold : "—"}
                    </span>
                    <Edit class="w-3.5 h-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                  </button>
                {/if}
              {:else}
                <span class="text-sm {row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold ? 'text-yellow-600 font-medium' : 'text-muted-foreground'}">
                  {row.lowStockThreshold > 0 ? row.lowStockThreshold : "—"}
                </span>
              {/if}
            {:else if column.header === "Actions"}
              <div class="flex gap-1">
                <button
                  onclick={(e) => openAdjust(row, e)}
                  class="p-2 hover:bg-primary/10 rounded transition-colors"
                  title="Adjust stock"
                >
                  <Edit class="w-4 h-4 text-primary" />
                </button>
              </div>
            {:else}
              {row[column.accessor]}
            {/if}
          {/snippet}
          <DataTable data={shopStock} {columns} {cell} sortable paginated pageSize={15} />
        {/if}
      </Card>
    {/if}

    <!-- ═══ Single-Product Adjust Modal ══════════════════════════════════════ -->
    {#if showAdjustModal}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeAdjustModal}
      >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          role="dialog"
          aria-modal="true"
          class="w-full max-w-md bg-background rounded-xl shadow-2xl"
          onclick={(e) => e.stopPropagation()}
        >
          <div
            class="flex items-center justify-between px-5 py-4 border-b border-border"
          >
            <div>
              <h3 class="text-lg font-semibold">Adjust Stock</h3>
              <p class="text-sm text-muted-foreground truncate max-w-72">
                {adjustForm.productName}
              </p>
            </div>
            <button
              onclick={closeAdjustModal}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <form onsubmit={handleAdjustSubmit} class="p-5 space-y-4">
            {#if errorMsg}
              <div
                class="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
              >
                <AlertCircle class="w-4 h-4 shrink-0" />
                {errorMsg}
              </div>
            {/if}

            <div class="grid grid-cols-2 gap-4">
              <div>
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="shopAdjustType"
                  >Type <span class="text-destructive">*</span></label
                >
                <select
                  id="shopAdjustType"
                  bind:value={adjustForm.type}
                  class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                >
                  <option value="purchase">Purchase</option>
                  <option value="adjustment">Adjustment</option>
                </select>
              </div>
              <div>
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="shopAdjustQty"
                  >Quantity <span class="text-destructive">*</span></label
                >
                <input
                  id="shopAdjustQty"
                  type="number"
                  bind:value={adjustForm.quantity}
                  placeholder="Positive / negative"
                  class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                />
              </div>
            </div>

            <div>
              <label
                class="block mb-1.5 text-sm text-muted-foreground"
                for="shopAdjustNote"
                >Note</label
              >
              <input
                id="shopAdjustNote"
                type="text"
                bind:value={adjustForm.note}
                placeholder="Optional note"
                class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
              />
            </div>

            <div class="flex gap-3 pt-1">
              <Button type="submit" disabled={adjustSaving}>
                {adjustSaving ? "Saving…" : "Save Adjustment"}
              </Button>
              <Button type="button" variant="outline" onclick={closeAdjustModal}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      </div>
    {/if}

