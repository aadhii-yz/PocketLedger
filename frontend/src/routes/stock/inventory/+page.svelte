<script lang="ts">
  import Card from "$lib/components/Card.svelte";
  import StatCard from "$lib/components/StatCard.svelte";
  import Button from "$lib/components/Button.svelte";
  import DataTable from "$lib/components/DataTable.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    Package,
    Plus,
    AlertTriangle,
    DollarSign,
    Coins,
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
  import { confirmDialog } from "$lib/confirmDialog.svelte";
  import {
    type Location,
    type Vendor,
    type StockBatch,
    StockBatchFormSchema,
    StockAdjustFormSchema,
    VendorFormSchema,
    firstError,
  } from "$lib/schemas";
  import { onMount } from "svelte";

  import { Store, Receipt, Truck, Trash2 } from "lucide-svelte";

  interface StockProduct {
    id: string;
    stockId: string;
    name: string;
    sku: string;
    barcode: string;
    category: string;
    locationId: string;
    locationName: string;
    costPrice: number;
    sellingPrice: number;
    quantity: number;
    lowStockThreshold: number;
  }

  interface BatchLineItem {
    product_id: string;
    product_name: string;
    quantity: string;
  }

  interface BatchDetail {
    id: string;
    batch_number: string;
    vendor_name: string;
    location_name: string;
    note: string;
    item_count: number;
    total_quantity: number;
    created: string;
    items: {
      product_id: string;
      product_name: string;
      sku: string;
      quantity: number;
      created: string;
    }[];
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
  let searchQuery = $state("");
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let saving = $state(false);
  let errorMsg = $state("");

  // Vendors + purchase batches
  let vendors = $state<Vendor[]>([]);
  let batches = $state<StockBatch[]>([]);
  let nextBatchNumber = $state(""); // server-provided auto PUR-… label

  // ── View mode ──────────────────────────────────────────────────────────────
  type ViewMode = "normal" | "products" | "locations" | "reorder" | "batches";
  let viewMode = $state<ViewMode>("normal");

  const viewOptions: { value: ViewMode; label: string; icon: ComponentType<Icon> }[] = [
    { value: "normal", label: "Normal", icon: LayoutList },
    { value: "products", label: "By Product", icon: Package },
    { value: "locations", label: "By Location", icon: Store },
    { value: "reorder", label: "Reorder", icon: AlertTriangle },
    { value: "batches", label: "Batches", icon: Receipt },
  ];

  // ── Low Stock card → reorder view ──────────────────────────────────────────
  function goToReorder() {
    viewMode = "reorder";
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(".current-stock-table")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  // ── Reorder threshold editing ───────────────────────────────────────────────
  let showThresholdModal = $state(false);
  let thresholdModalProduct = $state<{ id: string; name: string; sku: string } | null>(null);
  let thresholdModalLocations = $state<
    { stockId: string; locationName: string; quantity: number; lowStockThreshold: number; low: boolean }[]
  >([]);
  let thresholdModalSelected = $state<string[]>([]);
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

  // ── Batch input modal ───────────────────────────────────────────────────────
  let showBatchModal = $state(false);
  let batchSaving = $state(false);
  let batchError = $state("");
  let batchForm = $state({
    location_id: "",
    vendor_id: "",
    batch_number: "",
    note: "",
    items: [] as BatchLineItem[],
  });
  let batchNumberAuto = $state(true); // false once the user edits the label manually
  let batchRowSearch = $state({ index: 0, query: "", open: false });
  let batchRowSearchInputEl = $state<HTMLInputElement | null>(null);

  // Inline vendor management inside the batch modal
  let showVendorForm = $state(false);
  let vendorForm = $state({ name: "", phone: "", note: "" });
  let vendorSaving = $state(false);
  let vendorError = $state("");
  let showVendorManage = $state(false);
  let vendorManage = $state<{ id: string; name: string; phone: string; note: string } | null>(null);
  let vendorManageSaving = $state(false);
  let vendorManageError = $state("");

  // ── Single-product adjust popup (corrections) ───────────────────────────────
  let showAdjustModal = $state(false);
  let adjustSaving = $state(false);
  let adjustForm = $state({
    productId: "",
    productName: "",
    locationId: "",
    quantity: "",
    type: "purchase",
    note: "",
  });

  // ── Batch detail modal ──────────────────────────────────────────────────────
  let showBatchDetail = $state(false);
  let batchDetail = $state<BatchDetail | null>(null);
  let batchDetailLoading = $state(false);
  let batchDetailError = $state("");

  // ── Data Loading ───────────────────────────────────────────────────────────
  async function loadData() {
    try {
      loading = true;
      const [productRecords, stockRecords, locationRecords, vendorRecords, batchRecords] =
        await Promise.all(
          [
            pb
              .collection("products")
              .getFullList({ filter: "is_active = true", expand: "category", sort: "name" }),
            pb.collection("stock").getFullList({ expand: "product,product.category,location" }),
            pb.collection("locations").getFullList({ sort: "name" }),
            pb.collection("vendors").getFullList({ sort: "name" }),
            customFetch("/stock/batches"),
          ],
        );

      locations = locationRecords.map((l: any) => ({
        id: l.id,
        name: l.name,
        type: l.type,
      }));

      vendors = vendorRecords.map((v: any) => ({
        id: v.id,
        name: v.name,
        phone: v.phone || "",
        address: v.address || "",
        note: v.note || "",
        created: v.created || "",
      }));

      batches = (batchRecords || []).map((b: any) => ({
        id: b.id,
        batch_number: b.batch_number || "",
        vendor: b.vendor || "",
        vendor_name: b.vendor_name || "",
        location: b.location || "",
        location_name: b.location_name || "",
        note: b.note || "",
        item_count: b.item_count || 0,
        total_quantity: b.total_quantity || 0,
        created: b.created || "",
      }));

      const locationMap = new Map(locations.map((l) => [l.id, l.name]));

      // Build one row per (product, location) combination.
      // Soft-deleted products (is_active = false) are hidden everywhere.
      products = (stockRecords as any[])
        .filter((s) => !s.expand?.product || s.expand.product.is_active !== false)
        .map((s: any) => {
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
          costPrice: p?.cost_price || 0,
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
            costPrice: p.cost_price || 0,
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

  // ── Batch input modal ───────────────────────────────────────────────────────
  function todayLabel() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  // Auto-fill the batch label: "{Vendor} - {date}" when a vendor is selected,
  // else the next server-side PUR-{date}-{NNN} number. Manual edits stop
  // auto-fill (same pattern as SKU auto-generation in the products page).
  function syncBatchNumber() {
    if (!batchNumberAuto) return;
    const vendor = vendors.find((v) => v.id === batchForm.vendor_id);
    if (vendor) {
      batchForm.batch_number = `${vendor.name} - ${todayLabel()}`;
    } else if (nextBatchNumber) {
      batchForm.batch_number = nextBatchNumber;
    } else {
      batchForm.batch_number = "";
    }
  }

  async function openBatchModal() {
    batchError = "";
    vendorError = "";
    vendorManageError = "";
    batchForm = {
      location_id: locations[0]?.id || "",
      vendor_id: "",
      batch_number: "",
      note: "",
      items: [{ product_id: "", product_name: "", quantity: "" }],
    };
    batchNumberAuto = true;
    batchRowSearch = { index: 0, query: "", open: false };
    showVendorForm = false;
    showVendorManage = false;
    vendorManage = null;
    showBatchModal = true;
    // Preview the next auto number; the server resolves the authoritative label.
    try {
      const rec = await customFetch("/stock/batches/next-number");
      nextBatchNumber = rec?.batch_number || "";
    } catch {
      nextBatchNumber = "";
    }
    syncBatchNumber();
  }

  function closeBatchModal() {
    showBatchModal = false;
    batchError = "";
    batchRowSearch = { index: 0, query: "", open: false };
  }

  function addBatchItem() {
    batchForm.items = [
      ...batchForm.items,
      { product_id: "", product_name: "", quantity: "" },
    ];
  }

  function removeBatchItem(index: number) {
    batchForm.items = batchForm.items.filter((_, i) => i !== index);
  }

  function focusBatchRow(index: number) {
    batchRowSearch = { index, query: "", open: true };
  }

  function selectBatchItem(product: { id: string; name: string; sku: string; barcode: string }) {
    const items = [...batchForm.items];
    const row = items[batchRowSearch.index];
    if (!row) return;
    items[batchRowSearch.index] = {
      product_id: product.id,
      product_name: product.name,
      quantity: row.quantity || "1",
    };
    batchForm.items = items;
    batchRowSearch = { index: batchRowSearch.index, query: "", open: false };
  }

  function handleBatchScan(barcode: string) {
    const exact = uniqueProducts.find(
      (p) => p.barcode === barcode || p.sku === barcode,
    );
    if (!exact) return;
    selectBatchItem(exact);
  }

  async function handleBatchSubmit(e?: Event) {
    e?.preventDefault();
    const parsed = StockBatchFormSchema.safeParse({
      location_id: batchForm.location_id,
      vendor_id: batchForm.vendor_id || undefined,
      // Auto labels are regenerated server-side; only send a manual override.
      batch_number: batchNumberAuto
        ? undefined
        : batchForm.batch_number.trim() || undefined,
      note: batchForm.note,
      items: batchForm.items.map((i) => ({
        product_id: i.product_id,
        quantity: i.quantity,
      })),
    });
    if (!parsed.success) {
      batchError = firstError(parsed.error);
      return;
    }
    batchSaving = true;
    batchError = "";
    try {
      await customFetch("/stock/batches/create", {
        method: "POST",
        body: JSON.stringify(parsed.data),
      });
      closeBatchModal();
      await loadData();
    } catch (e: any) {
      batchError = e.message || "Failed to create batch";
    } finally {
      batchSaving = false;
    }
  }

  // ── Inline vendor management (inside the batch modal) ───────────────────────
  async function saveNewVendor(e: SubmitEvent) {
    e.preventDefault();
    const parsed = VendorFormSchema.safeParse({
      name: vendorForm.name,
      phone: vendorForm.phone,
      note: vendorForm.note,
    });
    if (!parsed.success) {
      vendorError = firstError(parsed.error);
      return;
    }
    vendorSaving = true;
    vendorError = "";
    try {
      const rec = await customFetch("/vendors", {
        method: "POST",
        body: JSON.stringify(parsed.data),
      });
      vendors = [...vendors, rec as Vendor];
      batchForm.vendor_id = rec.id;
      vendorForm = { name: "", phone: "", note: "" };
      showVendorForm = false;
      syncBatchNumber();
    } catch (e: any) {
      vendorError = e.message || "Failed to save vendor";
    } finally {
      vendorSaving = false;
    }
  }

  async function updateVendor() {
    if (!vendorManage) return;
    const parsed = VendorFormSchema.safeParse({
      name: vendorManage.name,
      phone: vendorManage.phone,
      note: vendorManage.note,
    });
    if (!parsed.success) {
      vendorManageError = firstError(parsed.error);
      return;
    }
    vendorManageSaving = true;
    vendorManageError = "";
    try {
      const rec = await customFetch(`/vendors/${vendorManage.id}`, {
        method: "PATCH",
        body: JSON.stringify(parsed.data),
      });
      vendors = vendors.map((v) => (v.id === rec.id ? (rec as Vendor) : v));
      vendorManage = null;
      syncBatchNumber();
    } catch (e: any) {
      vendorManageError = e.message || "Failed to update vendor";
    } finally {
      vendorManageSaving = false;
    }
  }

  async function deleteVendor(id: string) {
    if (
      !(await confirmDialog(
        "Delete this vendor? Its purchase batches keep the vendor name.",
        { title: "Delete Vendor", confirmText: "Delete Vendor" },
      ))
    )
      return;
    vendorManageError = "";
    try {
      await customFetch(`/vendors/${id}`, { method: "DELETE" });
      vendors = vendors.filter((v) => v.id !== id);
      if (batchForm.vendor_id === id) {
        batchForm.vendor_id = "";
        syncBatchNumber();
      }
    } catch (e: any) {
      vendorManageError = e.message || "Failed to delete vendor";
    }
  }

  // ── Single-product adjust popup (corrections) ───────────────────────────────
  function openAdjustModal(product: StockProduct, e?: Event) {
    e?.stopPropagation();
    adjustForm = {
      productId: product.id,
      productName: product.name,
      locationId: product.locationId || locations[0]?.id || "",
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
          location_id: adjustForm.locationId,
          quantity: parsed.data.quantity,
          type: parsed.data.type,
          note: parsed.data.note || `${parsed.data.type} entry`,
        }),
      });
      const prevProductId = parsed.data.productId;
      closeAdjustModal();
      await loadData();
      if (selectedMovProduct?.id === prevProductId) {
        const refreshed = products.find((p) => p.id === prevProductId);
        if (refreshed) showMovements(refreshed);
      }
    } catch (e: any) {
      errorMsg = e.message || "Failed to adjust stock";
      // Form stays open so the user can correct and retry.
    } finally {
      adjustSaving = false;
    }
  }

  // ── Batch detail modal ──────────────────────────────────────────────────────
  async function openBatchDetail(row: any) {
    if (!row?.id) return;
    showBatchDetail = true;
    batchDetail = null;
    batchDetailError = "";
    batchDetailLoading = true;
    try {
      const rec = await customFetch(`/stock/batches/${row.id}`);
      batchDetail = rec as BatchDetail;
    } catch (e: any) {
      batchDetailError = e.message || "Failed to load batch details";
    } finally {
      batchDetailLoading = false;
    }
  }

  function closeBatchDetail() {
    showBatchDetail = false;
    batchDetail = null;
  }

  // ── Derived ────────────────────────────────────────────────────────────────
  let totalStockCostValue = $derived(
    products.reduce((sum, p) => sum + p.costPrice * p.quantity, 0),
  );

  let totalStockSellingValue = $derived(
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

  // Options for the currently-focused batch line item (excludes already-picked
  // products and the row being edited).
  let batchFilteredOptions = $derived.by(() => {
    const q = batchRowSearch.query.trim().toLowerCase();
    const selectedIds = new Set(
      batchForm.items.map((i) => i.product_id).filter(Boolean),
    );
    const pool = uniqueProducts.filter((p) => !selectedIds.has(p.id));
    if (!q) return pool;
    return pool.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q),
    );
  });

  function handleBatchRowKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      batchRowSearch = { ...batchRowSearch, open: false };
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const q = batchRowSearch.query.trim();
    if (!q) return;
    const exact = uniqueProducts.find((p) => p.barcode === q || p.sku === q);
    if (exact) {
      selectBatchItem(exact);
      return;
    }
    if (batchFilteredOptions.length === 1)
      selectBatchItem(batchFilteredOptions[0]);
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
      if (searchInputEl) {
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
          costPrice: p.costPrice,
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

  let batchesFiltered = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return batches;
    return batches.filter(
      (b) =>
        b.batch_number.toLowerCase().includes(q) ||
        (b.vendor_name || "").toLowerCase().includes(q) ||
        (b.location_name || "").toLowerCase().includes(q),
    );
  });

  let viewRows: any[] = $derived.by(() => {
    switch (viewMode) {
      case "products":
        return productsFiltered;
      case "locations":
        return locationsFiltered;
      case "batches":
        return batchesFiltered;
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
          {
            header: "Reorder At",
            accessor: (r: any) =>
              r.locations.reduce(
                (max: number, l: any) => Math.max(max, l.lowStockThreshold),
                0,
              ),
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
      case "batches":
        return [
          { header: "Batch Number", accessor: "batch_number", sortable: true },
          { header: "Vendor", accessor: "vendor_name", sortable: true },
          { header: "Location", accessor: "location_name", sortable: true },
          { header: "Date", accessor: "created", sortable: true },
          { header: "Items", accessor: "item_count", sortable: true },
          { header: "Qty", accessor: "total_quantity", sortable: true },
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
      case "batches":
        return batchesFiltered;
      default:
        return filteredProducts;
    }
  });

  let baseRowCount = $derived(
    viewMode === "locations"
      ? locations.length
      : viewMode === "batches"
        ? batches.length
        : products.length,
  );

  let emptyText = $derived.by(() => {
    if (searchQuery.trim()) return `No results match "${searchQuery.trim()}"`;
    switch (viewMode) {
      case "locations":
        return "No locations in stock yet.";
      case "reorder":
        return "No stock records found.";
      case "batches":
        return "No purchase batches yet. Use Add Stock to record a vendor delivery.";
      default:
        return "No products in stock yet.";
    }
  });

  // Pagination handled by DataTable component

  // ── Reorder threshold popup ────────────────────────────────────────────────
  function openThresholdModal(row: StockProduct) {
    const locs = products.filter((p) => p.id === row.id && p.stockId !== "");
    if (locs.length === 0) return;
    thresholdModalProduct = { id: row.id, name: row.name, sku: row.sku };
    thresholdModalLocations = locs.map((l) => ({
      stockId: l.stockId,
      locationName: l.locationName,
      quantity: l.quantity,
      lowStockThreshold: l.lowStockThreshold,
      low: l.lowStockThreshold > 0 && l.quantity <= l.lowStockThreshold,
    }));
    // Pre-select every location that already has a reorder level; on save,
    // unselected locations are reset to 0.
    thresholdModalSelected = locs
      .filter((l) => l.lowStockThreshold > 0)
      .map((l) => l.stockId);
    showThresholdModal = true;
    errorMsg = "";
  }

  function toggleThresholdLocation(stockId: string) {
    thresholdModalSelected = thresholdModalSelected.includes(stockId)
      ? thresholdModalSelected.filter((s) => s !== stockId)
      : [...thresholdModalSelected, stockId];
  }

  function closeThresholdModal() {
    showThresholdModal = false;
    thresholdModalProduct = null;
    thresholdModalLocations = [];
    thresholdModalSelected = [];
    errorMsg = "";
  }

  async function saveThreshold() {
    if (!thresholdModalProduct) return;
    if (thresholdModalSelected.length === 0) {
      errorMsg = "Select at least one location";
      return;
    }
    // Empty input means no reorder level (0); anything else must be a
    // non-negative number.
    const valueOf = (loc: (typeof thresholdModalLocations)[number]) => {
      const raw: string | number = loc.lowStockThreshold as string | number;
      if (raw === "" || raw === null || raw === undefined) return 0;
      const value = Number(raw);
      if (Number.isNaN(value) || value < 0) {
        errorMsg = `Reorder level for ${loc.locationName} must be a non-negative number`;
        return null;
      }
      return value;
    };
    // Every location is written: selected ones get their input, unselected
    // ones are reset to 0.
    const values = new Map<string, number>();
    for (const loc of thresholdModalLocations) {
      const value = thresholdModalSelected.includes(loc.stockId)
        ? valueOf(loc)
        : 0;
      if (value === null) return;
      values.set(loc.stockId, value);
    }
    savingThreshold = true;
    errorMsg = "";
    try {
      for (const loc of thresholdModalLocations) {
        await customFetch("/stock/threshold", {
          method: "POST",
          body: JSON.stringify({ stock_id: loc.stockId, low_stock_threshold: values.get(loc.stockId) ?? 0 }),
        });
      }
      for (const loc of thresholdModalLocations) {
        const product = products.find((p) => p.stockId === loc.stockId);
        if (product) product.lowStockThreshold = values.get(loc.stockId) ?? 0;
      }
      closeThresholdModal();
    } catch (e: any) {
      errorMsg = e.message || "Failed to update reorder threshold";
    } finally {
      savingThreshold = false;
    }
  }

  // ── Movement type display ──────────────────────────────────────────────────
  const movementColors: Record<string, string> = {
    purchase: "text-green-600 bg-green-50",
    sale: "text-red-600 bg-red-50",
    adjustment: "text-blue-600 bg-blue-50",
    transfer_in: "text-cyan-600 bg-cyan-50",
    transfer_out: "text-orange-600 bg-orange-50",
    return: "text-purple-600 bg-purple-50",
  };
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<svelte:head>
  <title>Stock Management - My Garments</title>
</svelte:head>

  {#snippet addStockBtn()}
    <Button icon={Plus} onclick={openBatchModal}>Add Stock</Button>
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
      class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6 mb-6 md:mb-8"
    >
      <StatCard
        title="Stock Cost Value"
        value={`₹${totalStockCostValue.toLocaleString("en-IN")}`}
        change="Total inventory"
        icon={Coins}
        trend="neutral"
        delay={0}
      />
      <StatCard
        title="Stock Selling Price Value"
        value={`₹${totalStockSellingValue.toLocaleString("en-IN")}`}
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
        onclick={goToReorder}
      />
    </div>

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
          {:else if column.header === "Reorder At"}
            <div class="flex items-center gap-2">
              <span class="text-sm text-muted-foreground">
                {row.locations.length === 0
                  ? "—"
                  : row.locations
                      .map((l: any) =>
                        l.lowStockThreshold > 0 ? l.lowStockThreshold : "—",
                      )
                      .join(", ")}
              </span>
              {#if canEditThreshold && row.stockId}
                <button
                  onclick={(e) => {
                    e.stopPropagation();
                    openThresholdModal(row);
                  }}
                  class="p-1.5 text-primary hover:bg-primary/10 rounded-lg transition-colors border border-border"
                  title="Edit reorder level"
                >
                  <Edit class="w-3.5 h-3.5" />
                </button>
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
                onclick={(e) => openAdjustModal(row, e)}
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
        {:else if viewMode === "batches"}
          {#if column.header === "Date"}
            <span class="text-xs text-muted-foreground whitespace-nowrap">
              {new Date(row.created).toLocaleString("en-GB", {
                day: "2-digit",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          {:else if column.header === "Vendor"}
            <span>{row.vendor_name || "—"}</span>
          {:else}
            {row[column.accessor] ?? "—"}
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
              onclick={(e) => openAdjustModal(row, e)}
              class="p-2 hover:bg-primary/10 rounded transition-colors"
              title="Adjust stock"
            >
              <Edit class="w-4 h-4 text-primary" />
            </button>
          </div>
        {:else if column.header === "Reorder At"}
          {#if canEditThreshold && row.stockId}
            <div class="flex items-center gap-2">
              <span class="text-sm {row.lowStockThreshold > 0 && row.quantity <= row.lowStockThreshold ? 'text-yellow-600 font-medium' : 'text-muted-foreground'}">
                {row.lowStockThreshold > 0 ? row.lowStockThreshold : "—"}
              </span>
              <button
                onclick={(e) => { e.stopPropagation(); openThresholdModal(row); }}
                class="p-1.5 text-primary hover:bg-primary/10 rounded-lg transition-colors border border-border"
                title="Edit reorder level"
              >
                <Edit class="w-3.5 h-3.5" />
              </button>
            </div>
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
    <Card class="mb-6 md:mb-8 current-stock-table scroll-mt-6">
      <div
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5"
      >
        <h3 class="text-lg md:text-xl">
          Current Stock Levels
          <span
            class="ml-2 inline-flex items-center justify-center min-w-8 h-8 px-2.5 rounded-lg text-base font-bold bg-primary/10 text-primary align-middle"
          >
            {activeRows.length}{searchQuery ? ` of ${baseRowCount}` : ""}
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
          onrowclick={
            viewMode === "locations"
              ? undefined
              : viewMode === "batches"
                ? openBatchDetail
                : showMovements
          }
          sortable
          paginated
          pageSize={pageSize}
        />
      {/if}
    </Card>

    <!-- ═══ Movement History Modal ══════════════════════════════════════════ -->
    {#if selectedMovProduct}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeMovements}
      >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          role="dialog"
          aria-modal="true"
          class="w-full max-w-5xl max-h-[90vh] overflow-y-auto bg-background rounded-xl shadow-2xl"
          onclick={(e) => e.stopPropagation()}
        >
          <div
            class="sticky top-0 bg-background border-b border-border px-5 py-4 flex items-center justify-between z-30"
          >
            <div class="flex items-center gap-2">
              <History class="w-5 h-5 text-primary shrink-0" />
              <div>
                <h3 class="text-lg font-semibold">Movement History</h3>
                <p class="text-sm text-muted-foreground truncate max-w-72">
                  {selectedMovProduct.name}
                  {#if selectedMovProduct.locationName !== "—"}
                    <span
                      class="ml-1 px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-xs"
                      >{selectedMovProduct.locationName}</span
                    >
                  {/if}
                </p>
              </div>
            </div>
            <button
              onclick={closeMovements}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-4 h-4 text-muted-foreground" />
            </button>
          </div>

          <div class="p-5">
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
                  <span class="px-2 py-0.5 rounded text-xs font-medium whitespace-nowrap {movementColors[row.type] || 'bg-gray-50 text-gray-600'}">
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
          </div>
        </div>
      </div>
    {/if}

    <!-- ═══ Batch Input Modal ═══════════════════════════════════════════════ -->
    {#if showBatchModal}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeBatchModal}
      >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          role="dialog"
          aria-modal="true"
          class="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-background rounded-xl shadow-2xl"
          onclick={(e) => e.stopPropagation()}
        >
          <!-- Header -->
          <div
            class="sticky top-0 bg-background border-b border-border px-5 py-4 flex items-center justify-between z-30"
          >
            <div>
              <h3 class="text-lg font-semibold">Add Stock Batch</h3>
              <p class="text-sm text-muted-foreground">
                One purchase, many products — all quantities land together.
              </p>
            </div>
            <button
              onclick={closeBatchModal}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <div class="p-5 space-y-4">
            {#if batchError}
              <div
                class="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
              >
                <AlertCircle class="w-4 h-4 shrink-0" />
                {batchError}
              </div>
            {/if}

            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <!-- Batch label (auto-generated unless edited) -->
              <div class="md:col-span-2">
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="batchNumberInput"
                  >Stock Bill No.</label
                >
                <div class="relative">
                  <input
                    id="batchNumberInput"
                    type="text"
                    bind:value={batchForm.batch_number}
                    oninput={() => (batchNumberAuto = false)}
                    placeholder={
                      batchForm.vendor_id
                        ? `${vendors.find((v) => v.id === batchForm.vendor_id)?.name || "Vendor"} - ${todayLabel()}`
                        : `PUR-${todayLabel()}-001`
                    }
                    class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm font-mono"
                  />
                  {#if batchNumberAuto}
                    <span
                      class="absolute right-3 top-1/2 -translate-y-1/2 text-xs bg-muted px-2 py-0.5 rounded-full"
                    >auto</span
                    >
                  {/if}
                </div>
                <p class="mt-1 text-xs text-muted-foreground">
                  Auto-fills with {batchForm.vendor_id
                    ? "vendor + today's date"
                    : "PUR-{date}-{sequence}"}. Type over it to use your own bill number.
                </p>
              </div>

              <!-- Vendor -->
              <div>
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="vendorSelect"
                  >Vendor</label
                >
                <div class="flex gap-2">
                  <div class="relative flex-1">
                    <Truck
                      class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
                    />
                    <select
                      id="vendorSelect"
                      bind:value={batchForm.vendor_id}
                      onchange={syncBatchNumber}
                      class="w-full pl-9 pr-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                    >
                      <option value="">No vendor (auto number)</option>
                      {#each vendors as v}
                        <option value={v.id}>{v.name}</option>
                      {/each}
                    </select>
                  </div>
                  <button
                    type="button"
                    onclick={() => (showVendorForm = !showVendorForm)}
                    class="px-3 py-2 text-sm border border-border rounded-lg hover:bg-muted transition-colors shrink-0"
                    title="Add vendor"
                  >
                    <Plus class="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onclick={() => (showVendorManage = !showVendorManage)}
                    class="px-3 py-2 text-sm border border-border rounded-lg hover:bg-muted transition-colors shrink-0"
                    title="Manage vendors"
                  >
                    <Truck class="w-4 h-4" />
                  </button>
                </div>

                {#if showVendorForm}
                  <form
                    onsubmit={saveNewVendor}
                    class="mt-2 p-3 border border-border rounded-lg space-y-2 bg-muted/30"
                  >
                    {#if vendorError}
                      <p class="text-xs text-destructive">{vendorError}</p>
                    {/if}
                    <input
                      type="text"
                      bind:value={vendorForm.name}
                      placeholder="Vendor name"
                      class="w-full px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                    />
                    <input
                      type="text"
                      bind:value={vendorForm.phone}
                      placeholder="Phone (optional)"
                      class="w-full px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                    />
                    <input
                      type="text"
                      bind:value={vendorForm.note}
                      placeholder="Notes (optional)"
                      class="w-full px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                    />
                    <div class="flex gap-2">
                      <Button type="submit" disabled={vendorSaving}>
                        {vendorSaving ? "Saving…" : "Add Vendor"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onclick={() => (showVendorForm = false)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                {/if}

                {#if showVendorManage}
                  <div
                    class="mt-2 p-3 border border-border rounded-lg space-y-2 bg-muted/30 max-h-48 overflow-y-auto"
                  >
                    {#if vendorManageError}
                      <p class="text-xs text-destructive">{vendorManageError}</p>
                    {/if}
                    {#each vendors as v}
                      <div class="flex items-center gap-2">
                        {#if vendorManage?.id === v.id}
                          <input
                            type="text"
                            bind:value={vendorManage.name}
                            class="flex-1 min-w-0 px-2 py-1 text-sm bg-input-background border border-border rounded outline-none focus:ring-1 focus:ring-ring"
                          />
                          <input
                            type="text"
                            bind:value={vendorManage.phone}
                            placeholder="Phone"
                            class="w-28 px-2 py-1 text-sm bg-input-background border border-border rounded outline-none focus:ring-1 focus:ring-ring"
                          />
                          <button
                            type="button"
                            onclick={updateVendor}
                            disabled={vendorManageSaving}
                            class="p-1.5 text-green-600 hover:bg-green-50 rounded transition-colors"
                            aria-label="Save vendor"
                          >
                            <Check class="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onclick={() => (vendorManage = null)}
                            class="p-1.5 text-muted-foreground hover:bg-muted rounded transition-colors"
                            aria-label="Cancel"
                          >
                            <X class="w-4 h-4" />
                          </button>
                        {:else}
                          <span class="flex-1 min-w-0 text-sm truncate">
                            {v.name}
                          </span>
                          <span class="text-xs text-muted-foreground">
                            {v.phone || ""}
                          </span>
                          <button
                            type="button"
                            onclick={() =>
                              (vendorManage = {
                                id: v.id,
                                name: v.name,
                                phone: v.phone || "",
                                note: v.note || "",
                              })}
                            class="p-1.5 text-primary hover:bg-primary/10 rounded transition-colors"
                            aria-label="Edit vendor"
                          >
                            <Edit class="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onclick={() => deleteVendor(v.id)}
                            class="p-1.5 text-destructive hover:bg-destructive/10 rounded transition-colors"
                            aria-label="Delete vendor"
                          >
                            <Trash2 class="w-3.5 h-3.5" />
                          </button>
                        {/if}
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>

              <!-- Location -->
              <div>
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="batchLocationSelect"
                  >Location <span class="text-destructive">*</span></label
                >
                <select
                  id="batchLocationSelect"
                  bind:value={batchForm.location_id}
                  class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                >
                  <option value="">Choose a location</option>
                  {#each locations as loc}
                    <option value={loc.id}>{loc.name} ({loc.type})</option>
                  {/each}
                </select>
              </div>

              <!-- Note -->
              <div class="md:col-span-2">
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="batchNoteInput"
                  >Note</label
                >
                <input
                  id="batchNoteInput"
                  type="text"
                  bind:value={batchForm.note}
                  placeholder="Optional note, e.g. Diwali stock"
                  class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                />
              </div>
            </div>

            <!-- Line items -->
            <div class="border border-border rounded-lg">
              <div
                class="px-4 py-2.5 bg-muted/50 border-b border-border text-sm font-medium flex items-center justify-between rounded-t-lg"
              >
                <span>Products</span>
                <span class="text-xs text-muted-foreground font-normal">
                  {batchForm.items.length} item{batchForm.items.length === 1
                    ? ""
                    : "s"} · {
                    batchForm.items
                      .map((i) => Number(i.quantity) || 0)
                      .reduce((a, b) => a + b, 0)
                  } total
                </span>
              </div>

              <div class="divide-y divide-border">
                {#each batchForm.items as item, i (i)}
                  <div class="flex items-center gap-2 px-4 py-2.5">
                    <div class="relative flex-1 min-w-0">
                      {#if item.product_id}
                        <div
                          class="flex items-center gap-2 px-3 py-2 bg-input-background border border-border rounded-lg"
                        >
                          <span class="flex-1 text-sm font-medium truncate"
                            >{item.product_name}</span
                          >
                          <button
                            type="button"
                            onclick={() => {
                              const items = [...batchForm.items];
                              items[i] = {
                                product_id: "",
                                product_name: "",
                                quantity: "",
                              };
                              batchForm.items = items;
                              batchRowSearch = { index: i, query: "", open: false };
                            }}
                            class="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                            aria-label="Clear product"
                          >
                            <X class="w-4 h-4" />
                          </button>
                        </div>
                      {:else}
                        <div class="relative">
                          <Search
                            class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
                          />
                          <input
                            type="text"
                            bind:value={batchRowSearch.query}
                            bind:this={batchRowSearchInputEl}
                            onfocus={() => focusBatchRow(i)}
                            oninput={() =>
                              (batchRowSearch = {
                                ...batchRowSearch,
                                open: true,
                              })}
                            onkeydown={handleBatchRowKeydown}
                            onblur={() =>
                              setTimeout(
                                () =>
                                  (batchRowSearch = {
                                    ...batchRowSearch,
                                    open: false,
                                  }),
                                150,
                              )}
                            placeholder="Search name, SKU or scan barcode…"
                            class="w-full pl-9 pr-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                          />
                          {#if batchRowSearch.index === i && batchRowSearch.open && batchFilteredOptions.length > 0}
                            <div
                              class="absolute z-40 top-full left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-background border border-border rounded-lg shadow-lg"
                            >
                              {#each batchFilteredOptions.slice(0, 20) as p (p.id)}
                                <button
                                  type="button"
                                  onmousedown={() => selectBatchItem(p)}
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
                      {/if}
                    </div>

                    <input
                      type="number"
                      min="1"
                      bind:value={item.quantity}
                      placeholder="Qty"
                      class="w-24 px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-right"
                    />

                    <button
                      type="button"
                      onclick={() => removeBatchItem(i)}
                      disabled={batchForm.items.length === 1}
                      class="p-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded transition-colors disabled:opacity-30 shrink-0"
                      aria-label="Remove item"
                    >
                      <Trash2 class="w-4 h-4" />
                    </button>
                  </div>
                {/each}
              </div>

              <div
                class="px-4 py-2.5 border-t border-border flex items-center justify-between bg-muted/30 rounded-b-lg"
              >
                <Button type="button" variant="outline" onclick={addBatchItem}>
                  <Plus class="w-4 h-4" />
                  Add item
                </Button>
                <BarcodeScanner
                  onScan={handleBatchScan}
                  class="p-2 bg-muted border border-border rounded-lg hover:bg-primary/10 hover:border-primary transition-colors"
                />
              </div>
            </div>

            <div class="flex gap-3 pt-1">
              <Button type="button" onclick={handleBatchSubmit} disabled={batchSaving}>
                {batchSaving ? "Saving…" : "Save Batch"}
              </Button>
              <Button type="button" variant="outline" onclick={closeBatchModal}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      </div>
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

            <div>
              <label
                class="block mb-1.5 text-sm text-muted-foreground"
                for="adjustLocationSelect"
                >Location <span class="text-destructive">*</span></label
              >
              <select
                id="adjustLocationSelect"
                bind:value={adjustForm.locationId}
                class="w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
              >
                {#each locations as loc}
                  <option value={loc.id}>{loc.name} ({loc.type})</option>
                {/each}
              </select>
            </div>

            <div class="grid grid-cols-2 gap-4">
              <div>
                <label
                  class="block mb-1.5 text-sm text-muted-foreground"
                  for="adjustTypeSelect"
                  >Type <span class="text-destructive">*</span></label
                >
                <select
                  id="adjustTypeSelect"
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
                  for="adjustQtyInput"
                  >Quantity <span class="text-destructive">*</span></label
                >
                <input
                  id="adjustQtyInput"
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
                for="adjustNoteInput"
                >Note</label
              >
              <input
                id="adjustNoteInput"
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

    <!-- ═══ Reorder Level Modal ══════════════════════════════════════════════ -->
    {#if showThresholdModal}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeThresholdModal}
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
              <h3 class="text-lg font-semibold">Set Reorder Level</h3>
              <p class="text-sm text-muted-foreground truncate max-w-72">
                {thresholdModalProduct?.name}
                {#if thresholdModalProduct?.sku}
                  <span class="font-mono"> · {thresholdModalProduct.sku}</span>
                {/if}
              </p>
            </div>
            <button
              onclick={closeThresholdModal}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <form
            onsubmit={(e) => {
              e.preventDefault();
              saveThreshold();
            }}
            class="p-5 space-y-4"
          >
            {#if errorMsg}
              <div
                class="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
              >
                <AlertCircle class="w-4 h-4 shrink-0" />
                {errorMsg}
              </div>
            {/if}

            <!-- Locations with per-location reorder inputs -->
            <div>
              <label
                class="block mb-1.5 text-sm text-muted-foreground"
                for="thresholdLocations"
                >Locations <span class="text-destructive">*</span></label
              >
              <div
                id="thresholdLocations"
                class="border border-border rounded-lg overflow-hidden"
              >
                <div
                  class="px-4 py-2 bg-muted/50 border-b border-border text-xs font-medium text-muted-foreground flex items-center gap-3"
                >
                  <span class="w-4 shrink-0"></span>
                  <span class="flex-1">Location</span>
                  <span class="w-12 text-right shrink-0">Qty</span>
                  <span class="w-20 text-right shrink-0">Reorder At</span>
                </div>
                <div class="divide-y divide-border max-h-60 overflow-y-auto">
                  {#each thresholdModalLocations as loc (loc.stockId)}
                    <div class="flex items-center gap-3 px-4 py-2.5">
                      <input
                        type="checkbox"
                        checked={thresholdModalSelected.includes(loc.stockId)}
                        onchange={() => toggleThresholdLocation(loc.stockId)}
                        aria-label={`Select ${loc.locationName}`}
                        class="w-4 h-4 accent-primary shrink-0"
                      />
                      <span class="flex-1 text-sm font-medium truncate"
                        >{loc.locationName}</span
                      >
                      <span
                        class="w-12 text-right text-sm font-semibold shrink-0 {loc.quantity === 0
                          ? 'text-destructive'
                          : loc.low
                            ? 'text-yellow-600'
                            : 'text-green-600'}"
                      >
                        {loc.quantity}
                      </span>
                      <input
                        type="number"
                        bind:value={loc.lowStockThreshold}
                        min="0"
                        placeholder="0"
                        aria-label={`Reorder at for ${loc.locationName}`}
                        class="w-20 px-2 py-1.5 text-sm bg-input-background border border-border rounded outline-none focus:ring-1 focus:ring-ring text-right shrink-0"
                      />
                    </div>
                  {/each}
                </div>
              </div>
              <p class="mt-1.5 text-xs text-muted-foreground">
                {thresholdModalSelected.length} of
                {thresholdModalLocations.length}
                location{thresholdModalLocations.length === 1 ? "" : "s"}
                selected
              </p>
            </div>

            <div class="flex gap-3 pt-1">
              <Button
                type="submit"
                disabled={savingThreshold || thresholdModalSelected.length === 0}
              >
                {savingThreshold ? "Saving…" : "Save"}
              </Button>
              <Button type="button" variant="outline" onclick={closeThresholdModal}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      </div>
    {/if}

    <!-- ═══ Batch Detail Modal ═══════════════════════════════════════════════ -->
    {#if showBatchDetail}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeBatchDetail}
      >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          role="dialog"
          aria-modal="true"
          class="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-background rounded-xl shadow-2xl"
          onclick={(e) => e.stopPropagation()}
        >
          <div
            class="sticky top-0 bg-background border-b border-border px-5 py-4 flex items-center justify-between z-30"
          >
            <div>
              <h3 class="text-lg font-semibold">
                {batchDetail?.batch_number || "Batch"}
              </h3>
              <p class="text-sm text-muted-foreground">
                {batchDetail?.vendor_name || "No vendor"}
                {batchDetail?.location_name
                  ? ` · ${batchDetail.location_name}`
                  : ""}
              </p>
            </div>
            <button
              onclick={closeBatchDetail}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <div class="p-5">
            {#if batchDetailLoading}
              <LoadingSpinner />
            {:else if batchDetailError}
              <div class="text-center py-8 text-destructive">
                <AlertCircle class="w-8 h-8 mx-auto mb-2 opacity-50" />
                <p class="text-sm">{batchDetailError}</p>
              </div>
            {:else if batchDetail}
              <div
                class="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground mb-4"
              >
                <span>
                  Date:
                  <span class="text-foreground font-medium">
                    {new Date(batchDetail.created).toLocaleString("en-GB", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </span>
                <span>
                  Items:
                  <span class="text-foreground font-medium"
                    >{batchDetail.item_count}</span
                  >
                </span>
                <span>
                  Total qty:
                  <span class="text-foreground font-medium"
                    >{batchDetail.total_quantity}</span
                  >
                </span>
                {#if batchDetail.note}
                  <span>
                    Note:
                    <span class="text-foreground font-medium"
                      >{batchDetail.note}</span
                    >
                  </span>
                {/if}
              </div>

              {#snippet batchItemCell(row: any, column: any)}
                {#if column.header === "Qty"}
                  <span class="font-mono font-medium text-green-600"
                    >+{row.quantity}</span
                  >
                {:else}
                  {row[column.accessor]}
                {/if}
              {/snippet}
              <DataTable
                data={batchDetail.items}
                columns={[
                  { header: "Product", accessor: "product_name" },
                  { header: "SKU", accessor: "sku" },
                  { header: "Qty", accessor: "quantity" },
                ]}
                cell={batchItemCell}
              />
            {/if}
          </div>
        </div>
      </div>
    {/if}

