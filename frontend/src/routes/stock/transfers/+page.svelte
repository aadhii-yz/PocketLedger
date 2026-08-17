<script lang="ts">
  import DataTable from "$lib/components/DataTable.svelte";
  import Card from "$lib/components/Card.svelte";
  import Button from "$lib/components/Button.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    Package,
    ShoppingBag,
    Warehouse,
    Store,
    ArrowLeftRight,
    Plus,
    X,
    CheckCircle,
    XCircle,
    AlertCircle,
    Trash2,
    TrendingUp,
    Receipt,
    Search,
    ChevronDown,
    Download,
  } from "lucide-svelte";
  import BarcodeScanner from "$lib/components/BarcodeScanner.svelte";
  import { pb, customFetch } from "$lib/pb";
  import { confirmDialog } from "$lib/confirmDialog.svelte";
  import { TransferFormSchema, type Location, type StockBatch, firstError } from "$lib/schemas";
  import { loadPrintSettings } from "$lib/print";
  import { jsPDF } from "jspdf";
  import { onMount } from "svelte";

  interface TransferItem {
    product_id: string;
    productSearch: string;
    quantity: number;
    note: string;
    /** Purchase quantity from the source bill (0 = manually added row). */
    billQty: number;
  }

  interface Transfer {
    id: string;
    transfer_number: string;
    from_location: string;
    from_location_name: string;
    to_location: string;
    to_location_name: string;
    status: "pending" | "completed" | "cancelled";
    notes: string;
    batch_ids: string[];
    batch_numbers: string[];
    item_count: number;
    created: string;
  }

  interface ProductOption {
    id: string;
    name: string;
    sku: string;
    barcode: string;
  }

  let transfers = $state<Transfer[]>([]);
  let locations = $state<Location[]>([]);
  let productOptions = $state<ProductOption[]>([]);
  let loading = $state(true);
  let errorMsg = $state("");
  let actionMsg = $state("");
  let showCreateForm = $state(false);
  let submitting = $state(false);
  let filterStatus = $state("");

  let formData = $state({
    from_location: "",
    to_location: "",
    notes: "",
  });

  // Stock bills (purchase batches) selectable on the create-transfer modal
  let batches = $state<StockBatch[]>([]);
  let selectedBatchIds = $state<string[]>([]);
  let billDropdownOpen = $state(false);

  // Bills belonging to the selected from-location (all bills when unset).
  let fromLocationBills = $derived(
    formData.from_location
      ? batches.filter((b) => b.location === formData.from_location)
      : batches,
  );

  let selectedBills = $derived(
    batches.filter((b) => selectedBatchIds.includes(b.id)),
  );

  $effect(() => {
    const onDocClick = () => (billDropdownOpen = false);
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  });

  function toggleBill(b: StockBatch) {
    if (selectedBatchIds.includes(b.id)) {
      selectedBatchIds = selectedBatchIds.filter((x) => x !== b.id);
      rebuildItemsFromBills();
      return;
    }
    // A bill implies its location: infer the from-location when unset, and
    // never mix bills from different locations.
    if (formData.from_location === "") {
      formData.from_location = b.location || "";
    }
    if (b.location && b.location !== formData.from_location) return;
    selectedBatchIds = [...selectedBatchIds, b.id];
    rebuildItemsFromBills();
  }

  // When the from-location changes, drop bills that no longer belong to it.
  function handleFromLocationChange() {
    const hadBills = selectedBatchIds.length > 0;
    selectedBatchIds = selectedBatchIds.filter((id) => {
      const bill = batches.find((b) => b.id === id);
      return !!bill && bill.location === formData.from_location;
    });
    if (hadBills) rebuildItemsFromBills();
  }

  // Rebuilds the transfer items from the selected bills' line items. A
  // product appearing in several bills gets the summed quantity. Quantities
  // are capped at the from-location's available stock once that stock has
  // loaded (the clamp effect below catches late-arriving stock).
  async function rebuildItemsFromBills() {
    if (selectedBatchIds.length === 0) {
      formItems = [{ product_id: "", productSearch: "", quantity: 1, note: "", billQty: 0 }];
      return;
    }
    try {
      const details = await Promise.all(
        selectedBatchIds.map((id) => customFetch(`/stock/batches/${id}`)),
      );
      const productMap = new Map<string, { name: string; qty: number }>();
      for (const d of details) {
        for (const it of d?.items || []) {
          const qty = Number(it.quantity) || 0;
          const cur = productMap.get(it.product_id);
          if (cur) cur.qty += qty;
          else productMap.set(it.product_id, { name: it.product_name || "", qty });
        }
      }
      formItems = [...productMap.entries()]
        .filter(([, v]) => v.qty > 0)
        .map(([pid, v]) => ({
          product_id: pid,
          productSearch: v.name,
          quantity: Math.min(v.qty, stockAtLocation.get(pid) ?? v.qty),
          note: "",
          billQty: v.qty,
        }));
    } catch {
      // Keep the current items if bill details fail to load.
    }
  }

  // Clamp bill-driven quantities once the from-location stock has loaded
  // (covers late-arriving stock and zero-stock locations). Manual rows are
  // left alone — their input max already enforces the cap.
  $effect(() => {
    if (loadingStock) return;
    for (const item of formItems) {
      if (!item.product_id || item.billQty <= 0) continue;
      const avail = stockAtLocation.get(item.product_id) ?? 0;
      if (item.quantity > avail) item.quantity = avail;
    }
  });

  // ── Transfer detail modal ───────────────────────────────────────────────────
  interface TransferDetail {
    id: string;
    transfer_number: string;
    from_location_name: string;
    to_location_name: string;
    status: "pending" | "completed" | "cancelled";
    notes: string;
    created: string;
    batch_numbers: string[];
    items: {
      product_id: string;
      product_name: string;
      sku: string;
      selling_price: number;
      quantity: number;
      note: string;
    }[];
  }

  let showTransferDetail = $state(false);
  let transferDetail = $state<TransferDetail | null>(null);
  let transferDetailLoading = $state(false);
  let transferDetailError = $state("");
  let downloadingPdf = $state(false);
  let pdfError = $state("");

  function fmtMoney(n: number): string {
    return (Number(n) || 0).toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function fmtQty(n: number): string {
    return Number.isInteger(n) ? String(n) : (Number(n) || 0).toFixed(2);
  }

  // Downloads an A4 invoice PDF for the transfer. Prices are the products'
  // current selling price (transfer items don't snapshot prices); transfers
  // are stock movements, so the table shows price + qty without a total.
  async function downloadTransferPdf() {
    const d = transferDetail;
    if (!d || downloadingPdf) return;
    downloadingPdf = true;
    pdfError = "";
    try {
      const settings = await loadPrintSettings();
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 15;
      let y = 18;

      // Page border; redrawn on every page added for long transfers.
      const drawPageBorder = () => {
        doc.setDrawColor(180);
        doc.setLineWidth(0.4);
        doc.rect(8, 8, pageW - 16, pageH - 16);
        doc.setLineWidth(0.2);
      };
      drawPageBorder();

      // Shop header
      doc.setFont("helvetica", "bold");
      doc.setFontSize(17);
      doc.text(settings.shop_name || "My Garments", pageW / 2, y, { align: "center" });
      y += 6;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      if (settings.shop_address) {
        doc.text(settings.shop_address, pageW / 2, y, { align: "center" });
        y += 4.5;
      }
      if (settings.shop_phone) {
        doc.text(`Ph: ${settings.shop_phone}`, pageW / 2, y, { align: "center" });
        y += 4.5;
      }
      if (settings.gst_number) {
        doc.text(`GST: ${settings.gst_number}`, pageW / 2, y, { align: "center" });
        y += 4.5;
      }

      // Title + divider
      y += 4;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(13);
      doc.text("STOCK TRANSFER", pageW / 2, y, { align: "center" });
      y += 3.5;
      doc.setDrawColor(180);
      doc.line(margin, y, pageW - margin, y);
      y += 7;

      // Transfer details block
      const statusLabel = d.status.charAt(0).toUpperCase() + d.status.slice(1);
      const dateStr = new Date(d.created).toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      const details: [string, string][] = [
        ["Transfer No", d.transfer_number],
        ["Date", dateStr],
        ["From", d.from_location_name],
        ["To", d.to_location_name],
        ["Status", statusLabel],
      ];
      if (d.notes) details.push(["Notes", d.notes]);
      if (d.batch_numbers.length > 0) details.push(["Stock Bills", d.batch_numbers.join(", ")]);

      const labelW = 38;
      doc.setFontSize(10.5);
      for (const [k, v] of details) {
        doc.setFont("helvetica", "bold");
        doc.text(k, margin, y);
        doc.setFont("helvetica", "normal");
        const lines = doc.splitTextToSize(v || "-", pageW - margin - labelW - margin);
        doc.text(lines, margin + labelW, y);
        y += 5.5 * Math.max(1, lines.length);
      }

      // Items table
      y += 5;
      const colLeft = [margin, margin + 65, margin + 115];
      const priceRight = pageW - margin - 22;
      const qtyRight = pageW - margin;
      doc.setFillColor(240, 240, 240);
      doc.rect(margin, y - 4.5, pageW - 2 * margin, 7, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.text("Product", colLeft[0], y);
      doc.text("SKU", colLeft[1], y);
      doc.text("Selling Price (Rs.)", priceRight, y, { align: "right" });
      doc.text("Qty", qtyRight, y, { align: "right" });
      y += 7;

      if (d.items.length === 0) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(10);
        doc.setTextColor(120);
        doc.text("No items (products were deleted).", margin, y + 4);
        doc.setTextColor(0);
      } else {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        for (const item of d.items) {
          const nameLines = doc.splitTextToSize(item.product_name || "-", 62);
          const lineCount = Math.max(1, nameLines.length);
          const rowH = lineCount * 6 + 3;
          if (y + rowH > 285) {
            doc.addPage();
            drawPageBorder();
            y = 20;
          }
          doc.text(nameLines, colLeft[0], y, { lineHeightFactor: 1.7 });
          doc.text(item.sku || "-", colLeft[1], y);
          doc.text(fmtMoney(item.selling_price ?? 0), priceRight, y, { align: "right" });
          doc.text(fmtQty(item.quantity ?? 0), qtyRight, y, { align: "right" });
          y += rowH;
          // Separator sits in the gap below the row's text (baseline + ~4.5mm),
          // clear of both the descenders above and the next row's ascenders.
          doc.setDrawColor(220);
          doc.line(margin, y - 4.5, pageW - margin, y - 4.5);
        }
        doc.setDrawColor(220);
        doc.line(margin, y - 1, pageW - margin, y - 1);
      }

      doc.save(`${d.transfer_number}.pdf`);
    } catch (e: any) {
      pdfError = e?.message || "Failed to generate PDF";
    } finally {
      downloadingPdf = false;
    }
  }

  let formItems = $state<TransferItem[]>([
    { product_id: "", productSearch: "", quantity: 1, note: "", billQty: 0 },
  ]);
  let openItemDropdown = $state(-1);

  // Track stock records (product_id → quantity) for the selected from-location
  let stockAtLocation = $state<Map<string, number>>(new Map());
  let loadingStock = $state(false);

  // Derive the subset of products that have stock > 0 at the selected from-location
  let availableProducts = $derived(
    formData.from_location
      ? productOptions.filter((p) => (stockAtLocation.get(p.id) ?? 0) > 0)
      : [],
  );

  // When from_location changes, fetch stock records with quantity > 0
  $effect(() => {
    const locId = formData.from_location;
    if (!locId) {
      stockAtLocation = new Map();
      return;
    }
    loadingStock = true;
    pb.collection("stock")
      .getFullList({
        filter: `location = "${locId}" && quantity > 0`,
        fields: "id,product,quantity",
      })
      .then((records: any[]) => {
        const map = new Map<string, number>();
        for (const r of records) {
          map.set(r.product, r.quantity);
        }
        stockAtLocation = map;
      })
      .catch(() => {
        stockAtLocation = new Map();
      })
      .finally(() => {
        loadingStock = false;
      });
  });

  onMount(async () => {
    try {
      const [transferRecords, locationRecords, productRecords, batchRecords] =
        await Promise.all([
          customFetch("/transfers"),
          pb
            .collection("locations")
            .getFullList({ filter: "is_active = true", sort: "name" }),
          pb.collection("products").getFullList({ filter: "is_active = true", sort: "name" }),
          customFetch("/stock/batches"),
        ]);
      transfers = transferRecords;
      locations = locationRecords.map((l: any) => ({
        id: l.id,
        name: l.name,
        type: l.type,
      }));
      productOptions = productRecords.map((p: any) => ({
        id: p.id,
        name: p.name,
        sku: p.sku || "",
        barcode: p.barcode || "",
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
    } catch (e: any) {
      errorMsg = e.message || "Failed to load transfers";
    } finally {
      loading = false;
    }
  });

  async function refreshTransfers() {
    const param = filterStatus ? `?status=${filterStatus}` : "";
    transfers = await customFetch(`/transfers${param}`);
  }

  function addItem() {
    formItems = [...formItems, { product_id: "", productSearch: "", quantity: 1, note: "", billQty: 0 }];
  }

  function removeItem(i: number) {
    formItems = formItems.filter((_, idx) => idx !== i);
    if (openItemDropdown === i) openItemDropdown = -1;
    else if (openItemDropdown > i) openItemDropdown--;
  }

  function selectProductForItem(i: number, p: ProductOption) {
    formItems[i].product_id = p.id;
    formItems[i].productSearch = p.name;
    openItemDropdown = -1;
  }

  // Products the current row may still pick: in stock at the from-location,
  // excluding products already added to other rows.
  function selectablePool(i: number) {
    const selectedIds = new Set(
      formItems.map((it, j) => (j !== i ? it.product_id : "")).filter(Boolean),
    );
    const pool = formData.from_location ? availableProducts : productOptions;
    return pool.filter((p) => !selectedIds.has(p.id));
  }

  function handleItemKeydown(i: number, e: KeyboardEvent) {
    if (e.key === "Escape") { openItemDropdown = -1; return; }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const q = formItems[i].productSearch.trim();
    if (!q) return;
    const searchPool = selectablePool(i);
    const exact = searchPool.find((p) => p.barcode === q || p.sku === q);
    if (exact) { selectProductForItem(i, exact); return; }
    const filtered = searchPool.filter((p) => {
      const ql = q.toLowerCase();
      return (
        p.name.toLowerCase().includes(ql) ||
        p.sku.toLowerCase().includes(ql) ||
        p.barcode.toLowerCase().includes(ql)
      );
    });
    if (filtered.length === 1) selectProductForItem(i, filtered[0]);
  }

  function handleItemBarcodeScan(i: number, barcode: string) {
    const searchPool = selectablePool(i);
    const exact = searchPool.find((p) => p.barcode === barcode || p.sku === barcode);
    if (exact) {
      selectProductForItem(i, exact);
    } else {
      formItems[i].productSearch = barcode;
      openItemDropdown = i;
    }
  }

  function openCreateForm() {
    errorMsg = "";
    actionMsg = "";
    formData = { from_location: "", to_location: "", notes: "" };
    formItems = [{ product_id: "", productSearch: "", quantity: 1, note: "", billQty: 0 }];
    selectedBatchIds = [];
    openItemDropdown = -1;
    showCreateForm = true;
  }

  function closeCreateForm() {
    showCreateForm = false;
    errorMsg = "";
  }

  async function openTransferDetail(row: any) {
    if (!row?.id) return;
    showTransferDetail = true;
    transferDetail = null;
    transferDetailError = "";
    transferDetailLoading = true;
    try {
      transferDetail = await customFetch(`/transfers/${row.id}`);
    } catch (e: any) {
      transferDetailError = e.message || "Failed to load transfer details";
    } finally {
      transferDetailLoading = false;
    }
  }

  function closeTransferDetail() {
    showTransferDetail = false;
    transferDetail = null;
  }

  async function handleCreateTransfer(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = "";
    const parsed = TransferFormSchema.safeParse({
      from_location: formData.from_location,
      to_location: formData.to_location,
      notes: formData.notes || undefined,
      items: formItems.map((item) => ({
        product_id: item.product_id,
        quantity: item.quantity,
        note: item.note || undefined,
      })),
    });
    if (!parsed.success) {
      errorMsg = firstError(parsed.error);
      return;
    }
    submitting = true;
    try {
      await customFetch("/transfers/create", {
        method: "POST",
        body: JSON.stringify({
          from_location: formData.from_location,
          to_location: formData.to_location,
          notes: formData.notes,
          batch_ids: selectedBatchIds,
          items: formItems,
        }),
      });
      formData = { from_location: "", to_location: "", notes: "" };
      formItems = [{ product_id: "", productSearch: "", quantity: 1, note: "", billQty: 0 }];
      openItemDropdown = -1;
      showCreateForm = false;
      actionMsg = "Transfer created successfully.";
      await refreshTransfers();
    } catch (e: any) {
      errorMsg = e.message || "Failed to create transfer";
    } finally {
      submitting = false;
    }
  }

  async function handleComplete(id: string) {
    errorMsg = "";
    actionMsg = "";
    try {
      await customFetch(`/transfers/${id}/complete`, { method: "POST" });
      actionMsg = "Transfer completed. Stock has been moved.";
      await refreshTransfers();
    } catch (e: any) {
      errorMsg = e.message || "Failed to complete transfer";
    }
  }

  async function handleCancel(id: string) {
    if (
      !(await confirmDialog("Cancel this transfer? No stock will be changed.", {
        title: "Cancel Transfer",
        confirmText: "Cancel Transfer",
        danger: false,
      }))
    )
      return;
    errorMsg = "";
    actionMsg = "";
    try {
      await customFetch(`/transfers/${id}/cancel`, { method: "POST" });
      actionMsg = "Transfer cancelled.";
      await refreshTransfers();
    } catch (e: any) {
      errorMsg = e.message || "Failed to cancel transfer";
    }
  }

  // Only empty transfers (all products deleted → items cascade-removed) can
  // be deleted; the backend refuses anything with line items left.
  async function handleDeleteTransfer(id: string) {
    if (
      !(await confirmDialog(
        "Delete this transfer? Its products were deleted, so it has no items left.",
        { title: "Delete Transfer", confirmText: "Delete Transfer" },
      ))
    )
      return;
    errorMsg = "";
    actionMsg = "";
    try {
      await customFetch(`/transfers/${id}/delete`, { method: "POST" });
      actionMsg = "Transfer deleted.";
      await refreshTransfers();
    } catch (e: any) {
      errorMsg = e.message || "Failed to delete transfer";
    }
  }

  let filteredTransfers = $derived(
    filterStatus
      ? transfers.filter((t) => t.status === filterStatus)
      : transfers,
  );

  const statusColors: Record<string, string> = {
    pending: "bg-yellow-100 text-yellow-800 border-yellow-200",
    completed: "bg-green-100 text-green-800 border-green-200",
    cancelled: "bg-gray-100 text-gray-600 border-gray-200",
  };
</script>

<svelte:head>
  <title>Stock Transfers — My Garments</title>
</svelte:head>

  {#snippet createBtn()}
    <Button icon={Plus} onclick={openCreateForm}>New Transfer</Button>
  {/snippet}
    <PageHeader
      title="Stock Transfers"
      subtitle="Move stock between warehouse and shops"
      icon={ArrowLeftRight}
      action={createBtn}
    />

    {#if errorMsg}
      <div
        class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
      >
        <AlertCircle class="w-4 h-4" />{errorMsg}
      </div>
    {/if}
    {#if actionMsg}
      <div
        class="mb-4 p-3 bg-green-50 border border-green-200 rounded-lg text-green-800 text-sm"
      >
        {actionMsg}
      </div>
    {/if}

    {#if showCreateForm}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeCreateForm}
      >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          role="dialog"
          aria-modal="true"
          class="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-background rounded-xl shadow-2xl"
          onclick={(e) => e.stopPropagation()}
        >
          <div
            class="sticky top-0 bg-background border-b border-border px-5 py-4 flex items-center justify-between z-30"
          >
            <div>
              <h3 class="text-lg font-semibold">Create Transfer</h3>
              <p class="text-sm text-muted-foreground">
                Move stock between warehouse and shops
              </p>
            </div>
            <button
              onclick={closeCreateForm}
              class="p-2 hover:bg-muted rounded-lg transition-colors"
              aria-label="Close"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <div class="p-5">
            <form onsubmit={handleCreateTransfer} class="space-y-4">
            {#if errorMsg}
              <div
                class="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
              >
                <AlertCircle class="w-4 h-4 shrink-0" />
                {errorMsg}
              </div>
            {/if}
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="fromLoc"
                >
                  From <span class="text-destructive">*</span>
                </label>
                <select
                  id="fromLoc"
                  bind:value={formData.from_location}
                  onchange={handleFromLocationChange}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                >
                  <option value="">Select source location</option>
                  {#each locations as loc}
                    <option value={loc.id}>{loc.name} ({loc.type})</option>
                  {/each}
                </select>
              </div>
              <div>
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="toLoc"
                >
                  To <span class="text-destructive">*</span>
                </label>
                <select
                  id="toLoc"
                  bind:value={formData.to_location}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                >
                  <option value="">Select destination location</option>
                  {#each locations.filter((l) => l.id !== formData.from_location) as loc}
                    <option value={loc.id}>{loc.name} ({loc.type})</option>
                  {/each}
                </select>
              </div>
              <div class="md:col-span-2">
                <label
                  class="block mb-2 text-sm text-muted-foreground"
                  for="trNotes">Notes</label
                >
                <input
                  id="trNotes"
                  type="text"
                  bind:value={formData.notes}
                  class="w-full px-4 py-3 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
                  placeholder="Optional transfer notes"
                />
              </div>
            </div>

            <!-- Stock bills (optional) -->
            <div>
              <label
                class="block mb-1.5 text-sm text-muted-foreground"
                >Stock Bill No.
                <span class="text-xs italic font-normal">(optional)</span></label
              >
              <div class="relative">
                <button
                  type="button"
                  onclick={(e) => {
                    e.stopPropagation();
                    billDropdownOpen = !billDropdownOpen;
                  }}
                  class="w-full flex items-center justify-between gap-2 px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all text-sm"
                  aria-haspopup="listbox"
                  aria-expanded={billDropdownOpen}
                >
                  {#if selectedBills.length === 0}
                    <span class="text-muted-foreground truncate"
                      >Select stock bills…</span
                    >
                  {:else}
                    <span class="font-mono text-xs truncate"
                      >{selectedBills
                        .map((b) => b.batch_number)
                        .join(", ")}</span
                    >
                  {/if}
                  <ChevronDown
                    class="w-4 h-4 text-muted-foreground shrink-0 transition-transform {billDropdownOpen
                      ? 'rotate-180'
                      : ''}"
                  />
                </button>
                {#if billDropdownOpen}
                  <div
                    class="absolute z-30 top-full left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-background border border-border rounded-lg shadow-lg"
                  >
                    {#if fromLocationBills.length === 0}
                      <div
                        class="p-3 text-sm text-muted-foreground text-center"
                      >
                        {formData.from_location
                          ? "No bills for this location."
                          : "No purchase bills yet."}
                      </div>
                    {:else}
                      {#each fromLocationBills as b (b.id)}
                        <label
                          class="flex items-center gap-2.5 px-3.5 py-2 text-sm hover:bg-muted/60 cursor-pointer border-b border-border last:border-0"
                        >
                          <input
                            type="checkbox"
                            checked={selectedBatchIds.includes(b.id)}
                            onchange={() => toggleBill(b)}
                            class="accent-primary shrink-0"
                          />
                          <span class="font-mono text-xs font-medium"
                            >{b.batch_number}</span
                          >
                          {#if b.vendor_name}
                            <span
                              class="text-muted-foreground text-xs truncate"
                              >{b.vendor_name}</span
                            >
                          {/if}
                        </label>
                      {/each}
                    {/if}
                  </div>
                {/if}
              </div>
              {#if formData.from_location === ""}
                <p class="mt-1 text-xs text-muted-foreground">
                  Selecting a bill sets the from-location to the bill's
                  location.
                </p>
              {/if}
            </div>

            <!-- Items -->
            <div>
              <h4 class="text-sm font-medium text-muted-foreground mb-2">
                Transfer Items
              </h4>
              <div class="space-y-3">
                {#each formItems as item, i (i)}
                  {@const available = item.product_id
                    ? (stockAtLocation.get(item.product_id) ?? 0)
                    : 0}
                  {@const short = item.billQty > 0 && available < item.billQty}
                  <div class="flex gap-2 items-start p-3 bg-muted rounded-lg">
                    <div class="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div class="flex gap-1.5 items-center min-w-0">
                        <div class="relative flex-1 min-w-0">
                          {#if item.product_id}
                            <div class="flex items-center gap-1.5 px-3 py-2 text-sm bg-background border border-border rounded-lg min-w-0">
                              <span
                                class="flex-1 truncate min-w-0 font-medium"
                                title={item.productSearch}
                                >{item.productSearch}</span
                              >
                              <button
                                type="button"
                                onclick={() => { formItems[i].product_id = ""; formItems[i].productSearch = ""; }}
                                class="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                                aria-label="Clear product"
                              >
                                <X class="w-3.5 h-3.5" />
                              </button>
                            </div>
                          {:else}
                            <Search class="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                            <input
                              type="text"
                              bind:value={item.productSearch}
                              onkeydown={(e) => handleItemKeydown(i, e)}
                              oninput={() => (openItemDropdown = i)}
                              onfocus={() => (openItemDropdown = i)}
                              onblur={() => setTimeout(() => { if (openItemDropdown === i) openItemDropdown = -1; }, 150)}
                              placeholder={formData.from_location ? "Search products in stock…" : "Select from-location first…"}
                              disabled={!formData.from_location}
                              class="w-full pl-8 pr-3 py-2 text-sm bg-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring"
                            />
                            {#if openItemDropdown === i}
                              {@const q = item.productSearch.trim().toLowerCase()}
                              {@const searchPool = formData.from_location ? availableProducts : productOptions}
                              {@const selectedIds = new Set(formItems.map((it, j) => (j !== i ? it.product_id : "")).filter(Boolean))}
                              {@const selectable = searchPool.filter((p) => !selectedIds.has(p.id))}
                              {@const opts = q ? selectable.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || p.barcode.toLowerCase().includes(q)) : selectable}
                              {#if opts.length > 0}
                                <div class="absolute z-20 top-full left-0 right-0 mt-1 max-h-40 overflow-y-auto bg-background border border-border rounded-lg shadow-lg">
                                  {#each opts.slice(0, 15) as p (p.id)}
                                    <button
                                      type="button"
                                      onmousedown={() => selectProductForItem(i, p)}
                                      class="w-full text-left px-3 py-2 text-sm hover:bg-muted transition-colors border-b border-border last:border-0"
                                    >
                                      <span class="font-medium">{p.name}</span>
                                      <span class="text-xs text-muted-foreground ml-1">{p.sku}{p.sku && p.barcode ? " • " : ""}{p.barcode}</span>
                                    </button>
                                  {/each}
                                </div>
                              {:else if formData.from_location && loadingStock}
                                <div class="absolute z-20 top-full left-0 right-0 mt-1 bg-background border border-border rounded-lg shadow-lg p-3 text-sm text-muted-foreground text-center">
                                  Loading stock…
                                </div>
                              {:else if formData.from_location && !loadingStock}
                                <div class="absolute z-20 top-full left-0 right-0 mt-1 bg-background border border-border rounded-lg shadow-lg p-3 text-sm text-muted-foreground text-center">
                                  {q
                                    ? "No products match your search."
                                    : selectable.length === 0 && searchPool.length > 0
                                      ? "All in-stock products are already added."
                                      : "No products in stock at this location."}
                                </div>
                              {/if}
                            {/if}
                          {/if}
                        </div>
                        {#if !item.product_id}
                          <BarcodeScanner
                            onScan={(barcode) => handleItemBarcodeScan(i, barcode)}
                            class="p-2 bg-muted border border-border rounded-lg hover:bg-primary/10 hover:border-primary transition-colors"
                            disabled={!formData.from_location}
                          />
                        {/if}
                      </div>
                      <div class="relative">
                        <input
                          type="number"
                          bind:value={item.quantity}
                          min="0.01"
                          step="any"
                          max={available > 0 ? available : undefined}
                          placeholder="Qty"
                          class="w-full px-3 py-2 text-sm bg-background border rounded-lg outline-none focus:ring-2 transition-all {short
                            ? 'border-destructive focus:ring-destructive/40 pr-14'
                            : available > 0
                              ? 'border-border focus:ring-ring pr-14'
                              : 'border-border focus:ring-ring'}"
                          oninput={(e) => {
                            const num = Number(e.currentTarget.value);
                            if (
                              available > 0 &&
                              Number.isFinite(num) &&
                              num > available
                            ) {
                              item.quantity = available;
                            }
                          }}
                        />
                        {#if short}
                          <span
                            class="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-destructive font-medium pointer-events-none whitespace-nowrap"
                          >
                            / {available}
                          </span>
                        {:else if available > 0}
                          <span
                            class="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none whitespace-nowrap"
                          >
                            / {available}
                          </span>
                        {/if}
                      </div>
                      {#if item.billQty > 0 && available < item.billQty}
                        <p class="text-xs text-destructive mt-1">
                          {available === 0
                            ? `Out of stock at this location (bill: ${item.billQty}).`
                            : `Bill has ${item.billQty}, only ${available} available.`}
                        </p>
                      {/if}
                      <input
                        type="text"
                        bind:value={item.note}
                        placeholder="Note (optional)"
                        class="px-3 py-2 text-sm bg-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring"
                      />
                    </div>
                    {#if formItems.length > 1}
                      <button
                        type="button"
                        onclick={() => removeItem(i)}
                        class="p-2 text-destructive hover:bg-destructive/10 rounded transition-colors"
                      >
                        <Trash2 class="w-4 h-4" />
                      </button>
                    {/if}
                  </div>
                {/each}
              </div>

              <div class="mt-3">
                <Button type="button" variant="outline" onclick={addItem}>
                  <Plus class="w-4 h-4" /> Add Item
                </Button>
              </div>
            </div>

            <div class="flex gap-3 pt-1">
              <Button type="submit" disabled={submitting}>
                {submitting ? "Creating…" : "Create Transfer"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onclick={closeCreateForm}
              >
                Cancel
              </Button>
            </div>
            </form>
          </div>
        </div>
      </div>
    {/if}

    <!-- Filter + List -->
    <Card>
      <div
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4"
      >
        <h3 class="text-lg">Transfers ({filteredTransfers.length})</h3>
        <select
          bind:value={filterStatus}
          onchange={() => refreshTransfers()}
          class="px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">All statuses</option>
          <option value="pending">Pending</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {#if loading}
        <LoadingSpinner />
      {:else if filteredTransfers.length === 0}
        <div class="text-center py-12 text-muted-foreground">
          <ArrowLeftRight class="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p class="text-sm">No transfers found.</p>
        </div>
      {:else}
        {#snippet transferCell(row: any, column: any)}
          {#if column.header === "Transfer #"}
            <span class="font-mono font-medium">{row.transfer_number}</span>
          {:else if column.header === "Status"}
            <span
              class="px-2 py-1 rounded-full text-xs font-medium border {statusColors[
                row.status
              ] || ''}"
            >
              {row.status}
            </span>
          {:else if column.header === "Created"}
            <span class="text-muted-foreground">{new Date(row.created).toLocaleDateString("en-GB")}</span>
          {:else if column.header === "Actions"}
            {#if row.item_count === 0}
              <!-- Empty transfer: products were deleted, items cascade-removed -->
              <button
                onclick={(e) => {
                  e.stopPropagation();
                  handleDeleteTransfer(row.id);
                }}
                class="flex items-center gap-1 px-3 py-1.5 text-xs bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors"
                title="Delete (products were deleted — no items left)"
              >
                <Trash2 class="w-3.5 h-3.5" /> Delete
              </button>
            {:else if row.status === "pending"}
              <div class="flex gap-2">
                <button
                  onclick={(e) => {
                    e.stopPropagation();
                    handleComplete(row.id);
                  }}
                  class="flex items-center gap-1 px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors"
                >
                  <CheckCircle class="w-3.5 h-3.5" /> Complete
                </button>
                <button
                  onclick={(e) => {
                    e.stopPropagation();
                    handleCancel(row.id);
                  }}
                  class="flex items-center gap-1 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-muted transition-colors text-muted-foreground"
                >
                  <XCircle class="w-3.5 h-3.5" /> Cancel
                </button>
              </div>
            {:else}
              <span class="text-muted-foreground text-xs">—</span>
            {/if}
          {:else}
            {row[column.accessor]}
          {/if}
        {/snippet}

        <DataTable
          data={filteredTransfers}
          columns={[
            { header: "Transfer #", accessor: "transfer_number", sortable: true },
            { header: "From", accessor: "from_location_name", sortable: true },
            { header: "To", accessor: "to_location_name", sortable: true },
            { header: "Status", accessor: "status", sortable: true },
            { header: "Created", accessor: "created", sortable: true },
            { header: "Actions" },
          ]}
          cell={transferCell}
          onrowclick={openTransferDetail}
          sortable
          paginated
          pageSize={20}
        />
      {/if}
    </Card>

    <!-- ═══ Transfer Detail Modal ════════════════════════════════════════════ -->
    {#if showTransferDetail}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="presentation"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onclick={closeTransferDetail}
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
                {transferDetail?.transfer_number || "Transfer"}
              </h3>
              <p class="text-sm text-muted-foreground">
                {transferDetail?.from_location_name || ""}
                {transferDetail ? " → " : ""}
                {transferDetail?.to_location_name || ""}
              </p>
            </div>
            <div class="flex items-center gap-2">
              {#if transferDetail}
                <Button
                  variant="outline"
                  icon={Download}
                  onclick={downloadTransferPdf}
                  disabled={downloadingPdf}
                  class="px-4 py-2 text-sm"
                >
                  {downloadingPdf ? "Preparing…" : "Download PDF"}
                </Button>
              {/if}
              <button
                onclick={closeTransferDetail}
                class="p-2 hover:bg-muted rounded-lg transition-colors"
                aria-label="Close"
              >
                <X class="w-4 h-4" />
              </button>
            </div>
          </div>

          <div class="p-5">
            {#if transferDetailLoading}
              <LoadingSpinner />
            {:else if transferDetailError}
              <div class="text-center py-8 text-destructive">
                <AlertCircle class="w-8 h-8 mx-auto mb-2 opacity-50" />
                <p class="text-sm">{transferDetailError}</p>
              </div>
            {:else if transferDetail}
              <div
                class="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground mb-4"
              >
                <span>
                  Status:
                  <span
                    class="px-2 py-0.5 ml-1 rounded-full text-xs font-medium border {statusColors[
                      transferDetail.status
                    ] || ''}"
                  >
                    {transferDetail.status}
                  </span>
                </span>
                <span>
                  Date:
                  <span class="text-foreground font-medium">
                    {new Date(transferDetail.created).toLocaleString("en-GB", {
                      day: "2-digit",
                      month: "short",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </span>
                {#if transferDetail.notes}
                  <span>
                    Notes:
                    <span class="text-foreground font-medium"
                      >{transferDetail.notes}</span
                    >
                  </span>
                {/if}
                {#if transferDetail.batch_numbers.length > 0}
                  <span>
                    Stock bills:
                    <span class="text-foreground font-medium font-mono"
                      >{transferDetail.batch_numbers.join(", ")}</span
                    >
                  </span>
                {/if}
              </div>

              {#if pdfError}
                <div
                  class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
                >
                  <AlertCircle class="w-4 h-4 shrink-0" />{pdfError}
                </div>
              {/if}

              {#snippet transferItemCell(row: any, column: any)}
                {#if column.header === "Qty"}
                  <span class="font-mono font-medium">{row.quantity}</span>
                {:else if column.header === "Note"}
                  <span
                    class="text-muted-foreground max-w-40 truncate block"
                    title={row.note}>{row.note || "—"}</span
                  >
                {:else}
                  {row[column.accessor]}
                {/if}
              {/snippet}
              <DataTable
                data={transferDetail.items}
                columns={[
                  { header: "Product", accessor: "product_name" },
                  { header: "SKU", accessor: "sku" },
                  { header: "Qty", accessor: "quantity" },
                  { header: "Note", accessor: "note" },
                ]}
                cell={transferItemCell}
              />
            {/if}
          </div>
        </div>
      </div>
    {/if}

