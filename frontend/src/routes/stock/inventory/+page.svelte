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
    Plus,
    TrendingUp,
    AlertTriangle,
    DollarSign,
    Search,
    X,
    AlertCircle,
    History,
    Check,
    Edit,
    LayoutList,
    CheckCircle2,
  } from "lucide-svelte";
  import type { ComponentType } from "svelte";
  import type { Icon } from "lucide-svelte";
  import BarcodeScanner from "$lib/components/BarcodeScanner.svelte";
  import { pb, customFetch } from "$lib/pb";
  import { type Location } from "$lib/schemas";
  import { onMount } from "svelte";
  import { slide, fade } from "svelte/transition";

  import { ArrowLeftRight, Store, Warehouse, Receipt } from "lucide-svelte";

  interface StockProduct {
    id: string;
    stockId: string;
    name: string;
    sku: string;
    barcode: string;
    category: string;
    locationId: string;
    locationName: string;
    sellingPrice: number;
    quantity: number;
    lowStockThreshold: number;
  }

  interface StockEntry {
    productId: string;
    productName: string;
    quantity: number;
    note: string;
    date: string;
  }

  interface MovementRow {
    id: string;
    type: string;
    quantity: number;
    location: string;
    reference: string;
    note: string;
    created: string;
  }

  interface ProductAggRow extends StockProduct {
    totalQuantity: number;
    locationCount: number;
    isLow: boolean;
    locations: {
      locationName: string;
      quantity: number;
      lowStockThreshold: number;
      low: boolean;
    }[];
  }

  interface LocationAggRow {
    id: string;
    name: string;
    type: string;
    productCount: number;
    totalUnits: number;
    totalValue: number;
    lowCount: number;
  }

  // ── State ──────────────────────────────────────────────────────────────────
  let products = $state<StockProduct[]>([]);
  let loading = $state(true);
  let stockEntries = $state<StockEntry[]>([]);
  let showAddForm = $state(false);
  let searchQuery = $state("");
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let productSearch = $state("");
  let productSearchInputEl = $state<HTMLInputElement | null>(null);
  let showProductDropdown = $state(false);
  let saving = $state(false);
  let errorMsg = $state("");

  // ── View mode ──────────────────────────────────────────────────────────────
  type ViewMode = "normal" | "products" | "locations" | "reorder";
  let viewMode = $state<ViewMode>("normal");

  const viewOptions: { value: ViewMode; label: string; icon: ComponentType<Icon> }[] = [
    { value: "normal", label: "Normal", icon: LayoutList },
    { value: "products", label: "By Product", icon: Package },
    { value: "locations", label: "By Location", icon: Store },
    { value: "reorder", label: "Reorder", icon: AlertTriangle },
  ];

  // ── Reorder threshold editing ───────────────────────────────────────────────
  let editingThreshold = $state<string | null>(null);
  let thresholdEditValue = $state("");
  let savingThreshold = $state(false);
  let userRole = $derived(pb.authStore.record?.role || "");
  let canEditThreshold = $derived(userRole === "admin" || userRole === "manager" || userRole === "stock_entry");

  let locations = $state<Location[]>([]);
  // Pagination handled by DataTable component
  const pageSize = 15;

  // ── Movement history ───────────────────────────────────────────────────────
  let selectedMovProduct = $state<{ id: string; name: string; locationName: string } | null>(null);
  let movements = $state<MovementRow[]>([]);
  let movementsLoading = $state(false);
  let movementsError = $state("");

  let formData = $state({
    productId: "",
    locationId: "",
    quantity: "",
    note: "",
    type: "purchase",
    lowStockThreshold: "",
  });

  // ── Data Loading ───────────────────────────────────────────────────────────
  async function loadData() {
    try {
      loading = true;
      const [productRecords, stockRecords, locationRecords] = await Promise.all(
        [
          pb
            .collection("products")
            .getFullList({ expand: "category", sort: "name" }),
          pb.collection("stock").getFullList({ expand: "product,product.category,location" }),
          pb.collection("locations").getFullList({ sort: "name" }),
        ],
      );

      locations = locationRecords.map((l: any) => ({
        id: l.id,
        name: l.name,
        type: l.type,
      }));

      const locationMap = new Map(locations.map((l) => [l.id, l.name]));

      // Build one row per (product, location) combination.
      products = stockRecords.map((s: any) => {
        const p = s.expand?.product;
        return {
          id: p?.id || s.product,
          stockId: s.id,
          name: p?.name || "Unknown",
          sku: p?.sku || "",
          barcode: p?.barcode || "",
          category: p?.expand?.category?.name || "",
          locationId: s.location,
          locationName: locationMap.get(s.location) || s.location,
          sellingPrice: p?.selling_price || 0,
          quantity: s.quantity as number,
          lowStockThreshold: s.low_stock_threshold as number,
        };
      });

      // Also include products with no stock record at any location.
      const stockedProductIds = new Set(products.map((p) => p.id));
      for (const p of productRecords) {
        if (!stockedProductIds.has(p.id)) {
          products.push({
            id: p.id,
            stockId: "",
            name: p.name,
            sku: p.sku || "",
            barcode: p.barcode || "",
            category: p.expand?.category?.name || "",
            locationId: "",
            locationName: "—",
            sellingPrice: p.selling_price || 0,
            quantity: 0,
            lowStockThreshold: 0,
          });
        }
      }
    } catch {
      errorMsg = "Failed to load stock data";
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    loadData();
  });

  // ── Movement History ───────────────────────────────────────────────────────
  async function showMovements(product: StockProduct) {
    if (!product.id) return;
    selectedMovProduct = { id: product.id, name: product.name, locationName: product.locationName };
    movements = [];
    movementsError = "";
    movementsLoading = true;
    try {
      const records = await customFetch(`/stock/movements?product_id=${product.id}`);
      movements = (records || []).map((m: any) => ({
        id: m.id,
        type: m.type || "",
        quantity: m.quantity || 0,
        location: m.location_name || m.location || "—",
        reference: m.reference || "",
        note: m.note || "",
        created: m.created || "",
      }));
    } catch (e: any) {
      movements = [];
      movementsError = e?.message || "Failed to load movement history";
    } finally {
      movementsLoading = false;
    }
  }

  function closeMovements() {
    selectedMovProduct = null;
    movements = [];
  }

  // ── Form Helpers ───────────────────────────────────────────────────────────
  function closeForm() {
    formData = {
      productId: "",
      locationId: "",
      quantity: "",
      note: "",
      type: "purchase",
      lowStockThreshold: "",
    };
    productSearch = "";
    showProductDropdown = false;
    showAddForm = false;
    errorMsg = "";
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!formData.productId) {
      errorMsg = "Please select a product.";
      return;
    }
    saving = true;
    errorMsg = "";
    try {
      await customFetch("/stock/adjust", {
        method: "POST",
        body: JSON.stringify({
          product_id: formData.productId,
          location_id: formData.locationId,
          quantity: Number(formData.quantity),
          type: formData.type,
          note: formData.note || `${formData.type} entry`,
        }),
      });

      const product = products.find((p) => p.id === formData.productId);
      const newEntry: StockEntry = {
        productId: formData.productId,
        productName: product?.name || "",
        quantity: Number(formData.quantity),
        note: formData.note || `${formData.type} entry`,
        date: new Date().toISOString().split("T")[0],
      };

      stockEntries = [newEntry, ...stockEntries];

      // Capture before closeForm() clears them.
      const prevProductId = formData.productId;
      const prevLocationId = formData.locationId;
      const thresholdStr = formData.lowStockThreshold;

      closeForm();
      // Resync from server: the adjust may have created a new (product,
      // location) stock row, so a local id-only patch can't be trusted.
      await loadData();

      // ── Save low stock threshold if a value was entered ─────────────────
      if (thresholdStr !== "" && prevProductId && prevLocationId) {
        const thresholdVal = Number(thresholdStr);
        if (thresholdVal >= 0) {
          const updatedStock = products.find(
            (p) => p.id === prevProductId && p.locationId === prevLocationId,
          );
          if (updatedStock?.stockId) {
            await customFetch("/stock/threshold", {
              method: "POST",
              body: JSON.stringify({
                stock_id: updatedStock.stockId,
                low_stock_threshold: thresholdVal,
              }),
            });
          }
        }
      }

      // Also refresh movement history if it's showing this product.
      if (selectedMovProduct?.id === prevProductId) {
        const refreshed = products.find((p) => p.id === prevProductId);
        if (refreshed) showMovements(refreshed);
      }
    } catch (e: any) {
      errorMsg = e.message || "Failed to adjust stock";
      // No error: form is NOT reset — user can correct and retry
    } finally {
      saving = false;
    }
  }

  // ── Derived ────────────────────────────────────────────────────────────────
  let totalStockValue = $derived(
    products.reduce((sum, p) => sum + p.sellingPrice * p.quantity, 0),
  );

  let lowStockCount = $derived(
    products.filter(
      (p) => p.lowStockThreshold > 0 && p.quantity <= p.lowStockThreshold,
    ).length,
  );

  let uniqueProducts = $derived.by(() => {
    const seen = new Set<string>();
    return products.filter((p) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  });

  let filteredProductOptions = $derived.by(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return [];
    return uniqueProducts.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q),
    );
  });

  function selectProduct(p: {
    id: string;
    name: string;
    sku: string;
    barcode: string;
  }) {
    formData.productId = p.id;
    productSearch = p.name;
    showProductDropdown = false;
  }

  function handleProductSearchKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      showProductDropdown = false;
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const q = productSearch.trim();
    if (!q) return;
    const exact = uniqueProducts.find((p) => p.barcode === q || p.sku === q);
    if (exact) {
      selectProduct(exact);
      return;
    }
    if (filteredProductOptions.length === 1)
      selectProduct(filteredProductOptions[0]);
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    const isInputFocused =
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT";
    if (
      !isInputFocused &&
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !loading
    ) {
      e.preventDefault();
      if (showAddForm && !formData.productId && productSearchInputEl) {
        productSearch += e.key;
        showProductDropdown = true;
        productSearchInputEl.focus();
      } else if (searchInputEl) {
        searchQuery += e.key;
        searchInputEl.focus();
      }
    }
  }

  let filteredProducts = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q),
    );
  });

  // ── View mode derived data ────────────────────────────────────────────────
  // One row per product: quantity summed across all locations, with a
  // per-location breakdown for the Locations column.
  let productAggRows = $derived.by(() => {
    const map = new Map<string, ProductAggRow>();
    for (const p of products) {
      let agg = map.get(p.id);
      if (!agg) {
        agg = {
          id: p.id,
          stockId: "",
          name: p.name,
          sku: p.sku,
          barcode: p.barcode,
          category: p.category,
          locationId: "",
          locationName: "—",
          sellingPrice: p.sellingPrice,
          quantity: 0,
          totalQuantity: 0,
          lowStockThreshold: 0,
          locationCount: 0,
          isLow: false,
          locations: [],
        };
        map.set(p.id, agg);
      }
      agg.quantity += p.quantity;
      agg.totalQuantity = agg.quantity;
      if (!p.locationId) continue;
      agg.locationCount++;
      if (agg.stockId === "") agg.stockId = p.stockId;
      if (agg.locationId === "") {
        agg.locationId = p.locationId;
        agg.lowStockThreshold = p.lowStockThreshold;
      }
      const low = p.lowStockThreshold > 0 && p.quantity <= p.lowStockThreshold;
      if (low) agg.isLow = true;
      agg.locations.push({
        locationName: p.locationName,
        quantity: p.quantity,
        lowStockThreshold: p.lowStockThreshold,
        low,
      });
    }
    return [...map.values()];
  });

  // One row per location: number of products, total units, total value.
  let locationAggRows = $derived.by(() => {
    const map = new Map<string, LocationAggRow>();
    for (const p of products) {
      if (!p.locationId) continue;
      let row = map.get(p.locationId);
      if (!row) {
        const loc = locations.find((l) => l.id === p.locationId);
        row = {
          id: p.locationId,
          name: p.locationName,
          type: loc?.type || "",
          productCount: 0,
          totalUnits: 0,
          totalValue: 0,
          lowCount: 0,
        };
        map.set(p.locationId, row);
      }
      row.productCount++;
      row.totalUnits += p.quantity;
      row.totalValue += p.sellingPrice * p.quantity;
      if (p.lowStockThreshold > 0 && p.quantity <= p.lowStockThreshold) {
        row.lowCount++;
      }
    }
    return [...map.values()];
  });

  let productsFiltered = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return productAggRows;
    return productAggRows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.barcode.toLowerCase().includes(q),
    );
  });

  let locationsFiltered = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return locationAggRows;
    return locationAggRows.filter(
      (r) => r.name.toLowerCase().includes(q) || r.type.toLowerCase().includes(q),
    );
  });

  function isLowStock(p: StockProduct) {
    return p.lowStockThreshold > 0 && p.quantity <= p.lowStockThreshold;
  }

  let needsReorderRows = $derived(filteredProducts.filter(isLowStock));
  let healthyRows = $derived(filteredProducts.filter((p) => !isLowStock(p)));

  let viewRows: any[] = $derived.by(() => {
    switch (viewMode) {
      case "products":
        return productsFiltered;
      case "locations":
        return locationsFiltered;
      default:
        return filteredProducts;
    }
  });

  let viewColumns: any[] = $derived.by(() => {
    switch (viewMode) {
      case "products":
        return [
          { header: "Product Name", accessor: "name", sortable: true },
          { header: "Category", accessor: "category", sortable: true },
          { header: "SKU", accessor: "sku", sortable: true },
          { header: "Total Stock", accessor: "totalQuantity", sortable: true },
          {
            header: "Locations",
            accessor: (r: any) =>
              r.locations.map((l: any) => `${l.locationName}:${l.quantity}`).join(", "),
            sortable: true,
          },
          { header: "Price", accessor: "sellingPrice", sortable: true },
          { header: "Actions" },
        ];
      case "locations":
        return [
          { header: "Location", accessor: "name", sortable: true },
          { header: "Type", accessor: "type", sortable: true },
          { header: "Products", accessor: "productCount", sortable: true },
          { header: "Total Units", accessor: "totalUnits", sortable: true },
          { header: "Stock Value", accessor: "totalValue", sortable: true },
          { header: "Low Items", accessor: "lowCount", sortable: true },
        ];
      default:
        return [
          { header: "Product Name", accessor: "name", sortable: true },
          { header: "Location", accessor: "locationName", sortable: true },
          { header: "Category", accessor: "category", sortable: true },
          { header: "SKU", accessor: "sku", sortable: true },
          { header: "Stock", accessor: "quantity", sortable: true },
          { header: "Price", accessor: "sellingPrice", sortable: true },
          { header: "Reorder At", accessor: "lowStockThreshold", sortable: true },
          { header: "Actions" },
        ];
    }
  });

  let activeRows = $derived.by(() => {
    switch (viewMode) {
      case "products":
        return productsFiltered;
      case "locations":
        return locationsFiltered;
      case "reorder":
        return [...needsReorderRows, ...healthyRows];
      default:
        return filteredProducts;
    }
  });

  let baseRowCount = $derived(
    viewMode === "locations" ? locations.length : products.length,
  );

  let emptyText = $derived.by(() => {
    if (searchQuery.trim()) return `No results match "${searchQuery.trim()}"`;
    switch (viewMode) {
      case "locations":
        return "No locations in stock yet.";
      case "reorder":
        return "No stock records found.";
      default:
        return "No products in stock yet.";
    }
  });

  // Pagination handled by DataTable component

  let selectedProduct = $derived(
    products.find((p) => p.id === formData.productId),
  );

  function handleBarcodeScan(barcode: string) {
    const exact = uniqueProducts.find(
      (p) => p.barcode === barcode || p.sku === barcode,
    );
    if (exact) {
      selectProduct(exact);
    } else {
      productSearch = barcode;
      showProductDropdown = true;
    }
  }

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
      const product = products.find(p => p.stockId === stockId);
      if (product) product.lowStockThreshold = Number(thresholdEditValue);
      editingThreshold = null;
    } catch (e: any) {
      errorMsg = e.message || "Failed to update reorder threshold";
    } finally {
      savingThreshold = false;
    }
  }

  // ── Open add stock form with product pre-filled ───────────────────────────
  function openStockFormForProduct(product: StockProduct, e?: Event) {
    e?.stopPropagation();
    formData.productId = product.id;
    formData.locationId = product.locationId || locations[0]?.id || "";
    formData.quantity = "";
    formData.type = "purchase";
    formData.note = "";
    formData.lowStockThreshold = product.lowStockThreshold > 0 ? String(product.lowStockThreshold) : "";
    productSearch = product.name;
    showProductDropdown = false;
    showAddForm = true;
    errorMsg = "";
    // Scroll to the form after a tick for the transition
    setTimeout(() => {
      document.querySelector(".add-stock-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  }

  // ── Movement type display ──────────────────────────────────────────────────
  const movementColors: Record<string, string> = {
    purchase: "text-green-600 bg-green-50",
    sale: "text-red-600 bg-red-50",
    adjustment: "text-blue-600 bg-blue-50",
    transfer_in: "text-cyan-600 bg-cyan-50",
    transfer_out: "text-orange-600 bg-orange-50",
  };
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<svelte:head>
  <title>Stock Management - My Garments</title>
</svelte:head>

  {#snippet addStockBtn()}
    <Button
      icon={showAddForm ? X : Plus}
      onclick={() => {
        if (showAddForm) {
          closeForm();
        } else {
          showAddForm = true;
        }
      }}
    >
      {showAddForm ? "Cancel" : "Add Stock"}
    </Button>
  {/snippet}
    <PageHeader
      title="Stock Management"
      subtitle="Manage inventory quantities"
      icon={Package}
      action={addStockBtn}
    />

    {#if errorMsg}
      <div
        class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
      >
        <AlertCircle class="w-4 h-4" />
        {errorMsg}
      </div>
    {/if}

    <!-- Summary Cards -->
    <div
      class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6 mb-6 md:mb-8"
    >
      <StatCard
        title="Total Products"
        value={products.length}
        change="In catalog"
        icon={Package}
        trend="neutral"
        delay={0}
      />
      <StatCard
        title="Stock Value"
        value={`₹${(totalStockValue / 1000).toFixed(0)}K`}
        change="Total inventory"
        icon={DollarSign}
        trend="up"
        delay={0.1}
      />
      <StatCard
        title="Low Stock Items"
        value={lowStockCount}
        change="Need reorder"
        icon={AlertTriangle}
        trend="down"
        delay={0.2}
      />
      <StatCard
        title="Stock Entries"
        value={stockEntries.length}
        change="This session"
        icon={TrendingUp}
        trend="neutral"
        delay={0.3}
      />
    </div>

    <!-- Add Stock Form -->
    {#if showAddForm}
      <div transition:slide={{ duration: 300 }} class="add-stock-form">
        <Card class="mb-6 md:mb-8">
          <h3 class="mb-6 text-lg md:text-xl">Add Stock Entry</h3>
          <form onsubmit={handleSubmit} class="space-y-4">
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <!-- Product Select -->
              <div class="relative w-full mb-6">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="productSelect"
                >
                  Select Product <span class="text-destructive">*</span>
                </label>
                {#if formData.productId}
                  <div
                    class="flex items-center gap-2 px-4 py-3 bg-input-background border border-border rounded-lg"
                  >
                    <span class="flex-1 text-sm font-medium truncate"
                      >{productSearch}</span
                    >
                    <button
                      type="button"
                      onclick={() => {
                        formData.productId = "";
                        productSearch = "";
                        setTimeout(() => productSearchInputEl?.focus(), 50);
                      }}
                      class="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                      aria-label="Clear product"
                    >
                      <X class="w-4 h-4" />
                    </button>
                  </div>
                {:else}
                  <div class="flex gap-2 items-center">
                    <div class="relative flex-1">
                      <Search
                        class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
                      />
                      <input
                        id="productSelect"
                        type="text"
                        bind:value={productSearch}
                        bind:this={productSearchInputEl}
                        onkeydown={handleProductSearchKeydown}
                        oninput={() => (showProductDropdown = true)}
                        onfocus={() => {
                          if (productSearch.trim()) showProductDropdown = true;
                        }}
                        onblur={() =>
                          setTimeout(() => (showProductDropdown = false), 150)}
                        placeholder="Search by name, SKU or scan barcode…"
                        class="w-full pl-9 pr-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                      />
                      {#if showProductDropdown && filteredProductOptions.length > 0}
                        <div
                          class="absolute z-20 top-full left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-background border border-border rounded-lg shadow-lg"
                        >
                          {#each filteredProductOptions.slice(0, 20) as p (p.id)}
                            <button
                              type="button"
                              onmousedown={() => selectProduct(p)}
                              class="w-full text-left px-4 py-2.5 text-sm hover:bg-muted transition-colors border-b border-border last:border-0"
                            >
                              <span class="font-medium">{p.name}</span>
                              <span class="text-xs text-muted-foreground ml-2"
                                >{p.sku}{p.sku && p.barcode
                                  ? " • "
                                  : ""}{p.barcode}</span
                              >
                            </button>
                          {/each}
                        </div>
                      {/if}
                    </div>
                    <BarcodeScanner
                      onScan={handleBarcodeScan}
                      class="p-3 bg-muted border border-border rounded-lg hover:bg-primary/10 hover:border-primary transition-colors"
                    />
                  </div>
                {/if}
              </div>

              <!-- Location Select -->
              <div class="relative w-full mb-6">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="locationSelect"
                >
                  Location <span class="text-destructive">*</span>
                </label>
                <select
                  id="locationSelect"
                  bind:value={formData.locationId}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                  required
                >
                  <option value="">Choose a location</option>
                  {#each locations as loc}
                    <option value={loc.id}>{loc.name} ({loc.type})</option>
                  {/each}
                </select>
              </div>

              <!-- Type Select -->
              <div class="relative w-full mb-6">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="typeSelect"
                >
                  Type <span class="text-destructive">*</span>
                </label>
                <select
                  id="typeSelect"
                  bind:value={formData.type}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                  required
                >
                  <option value="purchase">Purchase</option>
                  <option value="adjustment">Adjustment</option>
                </select>
              </div>

              <!-- Quantity -->
              <div class="relative w-full mb-6">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="qtyInput"
                >
                  Quantity <span class="text-destructive">*</span>
                </label>
                <input
                  id="qtyInput"
                  type="number"
                  bind:value={formData.quantity}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                  placeholder="Positive to add, negative to remove"
                  required
                />
              </div>

              <!-- Low Stock Threshold -->
              <div class="relative w-full mb-6">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="thresholdInput"
                >
                  Low Stock Alert
                </label>
                <input
                  id="thresholdInput"
                  type="number"
                  min="0"
                  bind:value={formData.lowStockThreshold}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                  placeholder="0"
                />
              </div>

              <!-- Note -->
              <div class="relative w-full mb-6">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="noteInput">Note</label
                >
                <input
                  id="noteInput"
                  type="text"
                  bind:value={formData.note}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                  placeholder="Optional note"
                />
              </div>
            </div>

            <!-- Stock Entry Summary Preview -->
            {#if selectedProduct && formData.quantity}
              <div transition:slide={{ duration: 200 }}>
                <Card class="bg-blue-50 border-blue-200">
                  <div class="flex items-center justify-between">
                    <div>
                      <p class="text-sm text-blue-700 mb-1">
                        Stock Entry Summary
                      </p>
                      <p class="font-medium">{selectedProduct.name}</p>
                      <p class="text-sm text-blue-600">
                        Current stock: {selectedProduct.quantity} units
                      </p>
                    </div>
                    <div class="text-right">
                      <p class="text-sm text-blue-700">After Adjustment</p>
                      <p class="text-2xl font-medium text-blue-900">
                        {selectedProduct.quantity + Number(formData.quantity)} units
                      </p>
                    </div>
                  </div>
                </Card>
              </div>
            {/if}

            <div class="flex gap-3">
              <Button type="submit" disabled={saving}
                >{saving ? "Saving…" : "Add Stock Entry"}</Button
              >
              <Button type="button" variant="outline" onclick={closeForm}
                >Cancel</Button
              >
            </div>
          </form>
        </Card>
      </div>
    {/if}

      {#snippet inventoryCell(row: any, column: any)}
        {#if viewMode === "products"}
          {#if column.header === "Total Stock"}
            <div class="flex items-center gap-2">
              <span
                class="font-medium {row.isLow
                  ? 'text-yellow-600'
                  : row.quantity === 0
                    ? 'text-destructive'
                    : 'text-green-600'}"
              >
                {row.quantity}
              </span>
              {#if row.isLow}
                <AlertTriangle class="w-4 h-4 text-yellow-500" />
              {/if}
              {#if row.locationCount > 0}
                <span class="text-xs text-muted-foreground">
                  ({row.locationCount} loc)
                </span>
              {/if}
            </div>
          {:else if column.header === "Locations"}
            <div class="flex flex-wrap gap-1.5">
              {#if row.locations.length === 0}
                <span class="text-xs text-muted-foreground">—</span>
              {:else}
                {#each row.locations as loc (loc.locationName)}
                  <span
                    title="Qty: {loc.quantity}{loc.lowStockThreshold > 0
                      ? ` · Reorder at ${loc.lowStockThreshold}`
                      : ""}"
                    class="px-2 py-0.5 rounded text-xs font-medium {loc.low
                      ? 'bg-yellow-50 text-yellow-700'
                      : loc.quantity === 0
                        ? 'bg-red-50 text-red-600'
                        : 'bg-muted text-foreground'}"
                  >
                    {loc.locationName}: {loc.quantity}
                  </span>
                {/each}
              {/if}
            </div>
          {:else if column.header === "Category"}
            <span class="px-2 py-1 bg-muted rounded text-sm">{row.category}</span>
          {:else if column.header === "SKU"}
            <span class="font-mono text-sm">{row.sku}</span>
          {:else if column.header === "Price"}
            <span>₹{row.sellingPrice.toLocaleString()}</span>
          {:else if column.header === "Actions"}
            <div class="flex gap-1">
              <button
                onclick={(e) => openStockFormForProduct(row, e)}
                class="p-2 hover:bg-primary/10 rounded transition-colors"
                title="Adjust stock"
              >
                <Edit class="w-4 h-4 text-primary" />
              </button>
            </div>
          {:else}
            {row[column.accessor]}
          {/if}
        {:else if viewMode === "locations"}
          {#if column.header === "Type"}
            <span class="px-2 py-1 bg-blue-50 text-blue-700 rounded text-sm">{row.type}</span>
          {:else if column.header === "Stock Value"}
            <span>₹{row.totalValue.toLocaleString()}</span>
          {:else if column.header === "Low Items"}
            {#if row.lowCount > 0}
              <span class="px-2 py-1 bg-yellow-50 text-yellow-700 rounded text-sm">
                {row.lowCount} need reorder
              </span>
            {:else}
              <span class="text-muted-foreground">—</span>
            {/if}
          {:else}
            {row[column.accessor]}
          {/if}
        {:else if column.header === "Location"}
          <span class="px-2 py-1 bg-blue-50 text-blue-700 rounded text-sm">{row.locationName}</span>
        {:else if column.header === "Category"}
          <span class="px-2 py-1 bg-muted rounded text-sm">{row.category}</span>
        {:else if column.header === "SKU"}
          <span class="font-mono text-sm">{row.sku}</span>
        {:else if column.header === "Stock"}
          <div class="flex items-center gap-2">
            <span
              class="font-medium {row.quantity === 0
                ? 'text-destructive'
                : row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold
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
        {:else if column.header === "Actions"}
          <div class="flex gap-1">
            <button
              onclick={(e) => openStockFormForProduct(row, e)}
              class="p-2 hover:bg-primary/10 rounded transition-colors"
              title="Adjust stock"
            >
              <Edit class="w-4 h-4 text-primary" />
            </button>
          </div>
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
              <div class="flex items-center gap-2">
                <span class="text-sm {row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold ? 'text-yellow-600 font-medium' : 'text-muted-foreground'}">
                  {row.lowStockThreshold > 0 ? row.lowStockThreshold : "—"}
                </span>
                <button
                  onclick={() => { editingThreshold = row.stockId; thresholdEditValue = String(row.lowStockThreshold || 0); }}
                  class="p-1.5 text-primary hover:bg-primary/10 rounded-lg transition-colors border border-border"
                  title="Edit low stock threshold"
                >
                  <Edit class="w-3.5 h-3.5" />
                </button>
              </div>
            {/if}
          {:else}
            <span class="text-sm {row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold ? 'text-yellow-600 font-medium' : 'text-muted-foreground'}">
              {row.lowStockThreshold > 0 ? row.lowStockThreshold : "—"}
            </span>
          {/if}
        {:else}
          {row[column.accessor]}
        {/if}
      {/snippet}

    <!-- Current Stock Levels Table -->
    <Card class="mb-6 md:mb-8">
      <div
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5"
      >
        <h3 class="text-lg md:text-xl">
          Current Stock Levels
          <span class="ml-2 text-sm font-normal text-muted-foreground">
            ({activeRows.length}{searchQuery
              ? ` of ${baseRowCount}`
              : ""})
          </span>
        </h3>

        <div
          class="flex flex-col md:flex-row items-stretch md:items-center gap-3 w-full md:w-auto"
        >
          <!-- View selector -->
          <div
            class="flex items-center gap-1 p-1 bg-muted/60 border border-border rounded-full overflow-x-auto shrink-0"
          >
            {#each viewOptions as { value: optValue, label: optLabel, icon: OptIcon } (optValue)}
              <button
                type="button"
                onclick={() => (viewMode = optValue)}
                class="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm whitespace-nowrap transition-colors {viewMode === optValue
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground hover:bg-background'}"
                title={optLabel}
              >
                <OptIcon class="w-3.5 h-3.5" />
                {optLabel}
              </button>
            {/each}
          </div>

          <!-- Search -->
          <div class="relative w-full sm:w-72">
            <Search
              class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
            />
            <input
              type="text"
              bind:value={searchQuery}
              bind:this={searchInputEl}
              placeholder="Search by product name…"
              class="w-full pl-9 pr-9 py-2 text-sm border border-border rounded-full bg-muted/40 outline-none focus:ring-2 focus:ring-ring transition-all"
            />
            {#if searchQuery}
              <button
                onclick={() => { searchQuery = ""; }}
                class="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
              >
                <X class="w-3.5 h-3.5" />
              </button>
            {/if}
          </div>
        </div>
      </div>



      {#if loading}
        <LoadingSpinner />
      {:else if activeRows.length === 0}
        <div class="text-center py-12 text-muted-foreground">
          <Package class="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p class="text-sm">{emptyText}</p>
        </div>
      {:else if viewMode === "reorder"}
        {#if needsReorderRows.length > 0}
          <div class="mb-6">
            <div class="flex items-center gap-2 mb-3">
              <AlertTriangle class="w-4 h-4 text-yellow-500" />
              <h4 class="font-medium text-yellow-700">
                Needs Reorder ({needsReorderRows.length})
              </h4>
            </div>
            <DataTable
              data={needsReorderRows}
              columns={viewColumns}
              cell={inventoryCell}
              onrowclick={showMovements}
              sortable
              paginated
              pageSize={pageSize}
            />
          </div>
        {/if}
        <div>
          <div class="flex items-center gap-2 mb-3">
            <CheckCircle2 class="w-4 h-4 text-green-600" />
            <h4 class="font-medium text-green-700">
              Stocked ({healthyRows.length})
            </h4>
          </div>
          <DataTable
            data={healthyRows}
            columns={viewColumns}
            cell={inventoryCell}
            onrowclick={showMovements}
            sortable
            paginated
            pageSize={pageSize}
          />
        </div>
      {:else}
        <!-- Table with clickable rows -->

        <DataTable
          data={viewRows}
          columns={viewColumns}
          cell={inventoryCell}
          onrowclick={viewMode === "locations" ? undefined : showMovements}
          sortable
          paginated
          pageSize={pageSize}
        />
      {/if}
    </Card>

    <!-- Movement History Panel -->
    {#if selectedMovProduct}
      <div transition:slide={{ duration: 300 }}>
        <Card class="mb-6 border-primary/20">
          <div class="flex items-center justify-between mb-4">
            <div class="flex items-center gap-2">
              <History class="w-5 h-5 text-primary" />
              <h3 class="text-lg font-medium">
                Movement History — {selectedMovProduct.name}
              </h3>
              {#if selectedMovProduct.locationName !== "—"}
                <span class="px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-xs">{selectedMovProduct.locationName}</span>
              {/if}
            </div>
            <button
              onclick={closeMovements}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
            >
              <X class="w-4 h-4 text-muted-foreground" />
            </button>
          </div>

          {#if movementsLoading}
            <LoadingSpinner />
          {:else if movementsError}
            <div class="text-center py-8 text-destructive">
              <History class="w-8 h-8 mx-auto mb-2 opacity-50" />
              <p class="text-sm">{movementsError}</p>
            </div>
          {:else if movements.length === 0}
            <div class="text-center py-8 text-muted-foreground">
              <History class="w-8 h-8 mx-auto mb-2 opacity-30" />
              <p class="text-sm">No movements recorded for this product.</p>
            </div>
          {:else}
            {#snippet movCell(row: any, column: any)}
              {#if column.header === "Date"}
                <span class="text-xs text-muted-foreground whitespace-nowrap">
                  {new Date(row.created).toLocaleString("en-GB", {
                    day: "2-digit", month: "short", year: "numeric",
                    hour: "2-digit", minute: "2-digit"
                  })}
                </span>
              {:else if column.header === "Type"}
                <span class="px-2 py-0.5 rounded text-xs font-medium {movementColors[row.type] || 'bg-gray-50 text-gray-600'}">
                  {row.type.replace(/_/g, " ")}
                </span>
              {:else if column.header === "Qty"}
                <span class="font-mono font-medium {row.quantity > 0 ? 'text-green-600' : row.quantity < 0 ? 'text-red-600' : ''}">
                  {row.quantity > 0 ? "+" : ""}{row.quantity}
                </span>
              {:else if column.header === "Note"}
                <span class="text-muted-foreground max-w-40 truncate block" title={row.note}>{row.note}</span>
              {:else}
                {row[column.accessor]}
              {/if}
            {/snippet}
            <DataTable
              data={movements}
              columns={[
                { header: "Date", accessor: "created", sortable: true },
                { header: "Type", accessor: "type", sortable: true },
                { header: "Qty", accessor: "quantity", sortable: true },
                { header: "Location", accessor: "location", sortable: true },
                { header: "Reference", accessor: "reference", sortable: true },
                { header: "Note", accessor: "note" },
              ]}
              cell={movCell}
              sortable
            />
          {/if}
        </Card>
      </div>
    {/if}

