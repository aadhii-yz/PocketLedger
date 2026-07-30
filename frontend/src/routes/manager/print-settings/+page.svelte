<script lang="ts">
  import Card from "$lib/components/Card.svelte";
  import Button from "$lib/components/Button.svelte";
  import Input from "$lib/components/Input.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    LayoutDashboard,
    TrendingUp,
    Package,
    FileText,
    Users,
    Printer,
    Store,
    Image,
    Upload,
    Trash2,
    CheckCircle,
    AlertCircle,
  } from "lucide-svelte";
  import { pb } from "$lib/pb";
  import { PrintSettingsSchema, firstError } from "$lib/schemas";
  import { listQZPrinters } from "$lib/print";
  import { onMount } from "svelte";

  let loading = $state(true);
  let saving = $state(false);
  let successMsg = $state("");
  let errorMsg = $state("");
  let settingsId = $state("");

  let shopName = $state("");
  let shopAddress = $state("");
  let shopPhone = $state("");
  let gstNumber = $state("");
  let receiptFooter = $state("Thank you for your purchase!");
  let showCustomerInfo = $state(true);
  let showTaxBreakdown = $state(true);
  let barcodeShowSku = $state(true);
  let barcodeShowPrice = $state(true);
  let receiptPrinter = $state("");
  let labelPrinter = $state("");

  // Logo file state
  let logoFilename = $state("");   // stored filename from PocketBase
  let logoUrl = $state("");        // full URL for preview
  let selectedLogoFile = $state<File | null>(null);  // new file to upload
  let removeLogo = $state(false);   // flag to delete the existing logo

  let detectingPrinters = $state(false);
  let detectedPrinters = $state<string[]>([]);

  async function detectPrinters() {
    detectingPrinters = true;
    detectedPrinters = [];
    detectedPrinters = await listQZPrinters();
    detectingPrinters = false;
    if (!detectedPrinters.length) {
      errorMsg = "No printers found. Make sure QZ Tray is running.";
      setTimeout(() => (errorMsg = ""), 4000);
    }
  }

  function onLogoSelected(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    selectedLogoFile = file;
    removeLogo = false;
    // Show immediate preview
    const reader = new FileReader();
    reader.onload = () => { logoUrl = reader.result as string; };
    reader.readAsDataURL(file);
  }

  function clearLogo() {
    selectedLogoFile = null;
    logoUrl = "";
    logoFilename = "";
    removeLogo = true;
  }

  onMount(async () => {
    try {
      const result = await pb.collection("print_settings").getList(1, 1);
      if (result.totalItems > 0) {
        const r = result.items[0];
        settingsId = r.id;
        shopName = r["shop_name"] ?? "";
        shopAddress = r["shop_address"] ?? "";
        shopPhone = r["shop_phone"] ?? "";
        gstNumber = r["gst_number"] ?? "";
        receiptFooter = r["receipt_footer"] ?? "Thank you for your purchase!";
        showCustomerInfo = r["show_customer_info"] !== false;
        showTaxBreakdown = r["show_tax_breakdown"] !== false;
        barcodeShowSku = r["barcode_show_sku"] !== false;
        barcodeShowPrice = r["barcode_show_price"] !== false;
        receiptPrinter = r["receipt_printer"] ?? "";
        labelPrinter = r["label_printer"] ?? "";
        // Logo
        const logo = r["logo"] ?? "";
        if (logo) {
          logoFilename = logo;
          logoUrl = pb.files.getUrl(r, logo, { thumb: "0x100" });
        }
      }
    } catch {
      // no existing settings — defaults are already set
    } finally {
      loading = false;
    }
  });

  async function handleSave() {
    errorMsg = "";
    successMsg = "";
    const parsed = PrintSettingsSchema.safeParse({
      shop_name: shopName,
      shop_address: shopAddress,
      shop_phone: shopPhone,
      gst_number: gstNumber,
      receipt_footer: receiptFooter,
      show_customer_info: showCustomerInfo,
      show_tax_breakdown: showTaxBreakdown,
      barcode_show_sku: barcodeShowSku,
      barcode_show_price: barcodeShowPrice,
      receipt_printer: receiptPrinter,
      label_printer: labelPrinter,
    });
    if (!parsed.success) {
      errorMsg = firstError(parsed.error);
      return;
    }
    saving = true;
    const data = parsed.data as Record<string, any>;
    try {
      // Build FormData if a logo file is selected or removal is requested
      let useFormData = false;
      const fd = new FormData();
      if (selectedLogoFile) {
        fd.append("logo", selectedLogoFile);
        useFormData = true;
      } else if (removeLogo) {
        fd.append("logo", "");
        useFormData = true;
      }
      // Add text fields
      for (const [key, val] of Object.entries(data)) {
        if (key === "logo") continue;
        fd.append(key, String(val));
      }

      if (settingsId) {
        if (useFormData) {
          await pb.collection("print_settings").update(settingsId, fd);
        } else {
          await pb.collection("print_settings").update(settingsId, data);
        }
      } else {
        const rec = useFormData
          ? await pb.collection("print_settings").create(fd)
          : await pb.collection("print_settings").create(data);
        settingsId = rec.id;
        if (rec["logo"]) {
          logoFilename = rec["logo"];
          logoUrl = pb.files.getUrl(rec, rec["logo"], { thumb: "0x100" });
        }
      }

      // Reset logo selection state after save
      selectedLogoFile = null;
      removeLogo = false;

      successMsg = "Print settings saved.";
      setTimeout(() => (successMsg = ""), 3000);
    } catch (e: any) {
      errorMsg = e.message || "Failed to save settings";
    } finally {
      saving = false;
    }
  }

  // Derived preview values (live as user types)
  let previewDate = $derived(
    new Date().toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
  );
</script>


    <PageHeader
      title="Print Settings"
      subtitle="Configure receipt settings and printer names for QZ Tray"
    />

    {#if loading}
      <div class="flex justify-center py-12">
        <LoadingSpinner />
      </div>
    {:else}
      <div class="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <!-- Settings Form -->
        <div class="space-y-6">
          <!-- Shop / Business Info -->
          <Card>
            <div class="p-6 space-y-4">
              <h2 class="font-semibold text-lg">Business Information</h2>
              <p class="text-sm text-muted-foreground">
                Shown on receipts and barcode labels.
              </p>

              <div>
                <label class="block text-sm font-medium mb-1" for="shop-name"
                  >Shop / Business Name</label
                >
                <Input
                  id="shop-name"
                  bind:value={shopName}
                  placeholder="My Store"
                />
              </div>

              <div>
                <label class="block text-sm font-medium mb-1" for="shop-address"
                  >Address</label
                >
                <Input
                  id="shop-address"
                  bind:value={shopAddress}
                  placeholder="123 Main St, City"
                />
              </div>

              <div>
                <label class="block text-sm font-medium mb-1" for="shop-phone"
                  >Phone</label
                >
                <Input
                  id="shop-phone"
                  bind:value={shopPhone}
                  placeholder="9876543210"
                />
              </div>

              <div>
                <label class="block text-sm font-medium mb-1" for="gst-number"
                  >GST Number <span class="text-muted-foreground font-normal">(optional)</span></label
                >
                <Input
                  id="gst-number"
                  bind:value={gstNumber}
                  placeholder="29ABCDE1234F1Z5"
                />
              </div>
            </div>
          </Card>

          <!-- Receipt Options -->
          <Card>
            <div class="p-6 space-y-4">
              <h2 class="font-semibold text-lg">Receipt Options</h2>

              <div>
                <label class="block text-sm font-medium mb-1" for="receipt-footer"
                  >Footer Text</label
                >
                <Input
                  id="receipt-footer"
                  bind:value={receiptFooter}
                  placeholder="Thank you for your purchase!"
                />
              </div>

              <label class="flex items-center gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  bind:checked={showCustomerInfo}
                  class="w-4 h-4 accent-primary"
                />
                <span class="text-sm font-medium">Show customer name &amp; phone on receipt</span>
              </label>

              <label class="flex items-center gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  bind:checked={showTaxBreakdown}
                  class="w-4 h-4 accent-primary"
                />
                <span class="text-sm font-medium">Show subtotal / GST breakdown on receipt</span>
              </label>
            </div>
          </Card>

          <!-- Barcode Label Options -->
          <Card>
            <div class="p-6 space-y-4">
              <h2 class="font-semibold text-lg">Barcode Label Options</h2>

              <label class="flex items-center gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  bind:checked={barcodeShowPrice}
                  class="w-4 h-4 accent-primary"
                />
                <span class="text-sm font-medium">Show selling price on label</span>
              </label>

              <label class="flex items-center gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  bind:checked={barcodeShowSku}
                  class="w-4 h-4 accent-primary"
                />
                <span class="text-sm font-medium">Show SKU on label</span>
              </label>


            </div>
          </Card>

          <!-- Logo Upload -->
          <Card>
            <div class="p-6 space-y-4">
              <h2 class="font-semibold text-lg">Print Logo</h2>
              <p class="text-sm text-muted-foreground">
                Upload a monochrome BMP image to print as a logo on receipts and barcode labels.
                Best results with a small BMP (max 200×100 px, 1-bit monochrome).
              </p>

              <div class="flex items-start gap-4">
                {#if logoUrl}
                  <div class="shrink-0">
                    <img
                      src={logoUrl}
                      alt="Logo preview"
                      class="border border-border rounded max-w-[120px] max-h-[60px] object-contain"
                    />
                  </div>
                {/if}
                <div class="flex-1 space-y-2">
                  <label class="block">
                    <span class="sr-only">Choose logo image</span>
                    <input
                      type="file"
                      accept=".bmp,image/bmp,image/x-ms-bmp"
                      onchange={onLogoSelected}
                      class="block w-full text-sm text-muted-foreground
                        file:mr-4 file:py-2 file:px-4
                        file:rounded-lg file:border-0
                        file:text-sm file:font-semibold
                        file:bg-primary/10 file:text-primary
                        hover:file:bg-primary/20
                        file:cursor-pointer cursor-pointer"
                    />
                  </label>
                  {#if logoUrl && !selectedLogoFile}
                    <Button onclick={clearLogo} variant="outline" class="text-sm">
                      <Trash2 class="w-4 h-4 mr-1" />
                      Remove Logo
                    </Button>
                  {/if}
                </div>
              </div>

              {#if selectedLogoFile}
                <div class="flex items-center gap-2 p-2 bg-blue-50 border border-blue-200 rounded-lg text-blue-800 text-sm">
                  <Upload class="w-4 h-4 shrink-0" />
                  New logo selected: {selectedLogoFile.name}
                  ({(selectedLogoFile.size / 1024).toFixed(1)} KB)
                </div>
              {/if}
            </div>
          </Card>

          <!-- QZ Tray Printer Configuration -->
          <Card>
            <div class="p-6 space-y-4">
              <div class="flex items-start justify-between gap-4">
                <div>
                  <h2 class="font-semibold text-lg">Printer Configuration</h2>
                  <p class="text-sm text-muted-foreground mt-0.5">
                    Requires <a href="https://qz.io" target="_blank" class="underline">QZ Tray</a> installed on this device for silent printing.
                    Leave blank to use the browser print dialog instead.
                  </p>
                </div>
                <Button
                  onclick={detectPrinters}
                  disabled={detectingPrinters}
                  class="shrink-0 text-sm"
                >
                  {detectingPrinters ? "Detecting…" : "Detect Printers"}
                </Button>
              </div>

              {#if detectedPrinters.length > 0}
                <datalist id="printer-list">
                  {#each detectedPrinters as p}
                    <option value={p}></option>
                  {/each}
                </datalist>
                <p class="text-xs text-muted-foreground">
                  Found {detectedPrinters.length} printer{detectedPrinters.length !== 1 ? "s" : ""}. Click a field and type to autocomplete.
                </p>
              {/if}

              <div>
                <label class="block text-sm font-medium mb-1" for="receipt-printer">
                  Receipt Printer (TVS RP 3200 Lite)
                </label>
                <Input
                  id="receipt-printer"
                  bind:value={receiptPrinter}
                  placeholder="Exact printer name from QZ Tray"
                  list="printer-list"
                />
              </div>

              <div>
                <label class="block text-sm font-medium mb-1" for="label-printer">
                  Label / Barcode Printer (TVS LP 46 Neo)
                </label>
                <Input
                  id="label-printer"
                  bind:value={labelPrinter}
                  placeholder="Exact printer name from QZ Tray"
                  list="printer-list"
                />
              </div>
            </div>
          </Card>

          <!-- Feedback & Save -->
          {#if successMsg}
            <div
              class="flex items-center gap-2 p-3 bg-green-50 border border-green-200 rounded-lg text-green-800 text-sm"
            >
              <CheckCircle class="w-4 h-4 shrink-0" />
              {successMsg}
            </div>
          {/if}
          {#if errorMsg}
            <div
              class="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"
            >
              <AlertCircle class="w-4 h-4 shrink-0" />
              {errorMsg}
            </div>
          {/if}

          <Button
            onclick={handleSave}
            disabled={saving}
            class="w-full"
          >
            {saving ? "Saving…" : "Save Settings"}
          </Button>
        </div>

        <!-- Live Preview -->
        <div class="space-y-6">
          <!-- Receipt Preview -->
          <Card>
            <div class="p-6">
              <h2 class="font-semibold text-lg mb-4">Receipt Preview (80mm)</h2>
              <div
                class="mx-auto bg-white border border-dashed border-gray-300 rounded p-3 text-xs font-mono"
                style="width: 260px; color: #000;"
              >
                {#if logoUrl}
                  <div class="flex justify-center mb-1">
                    <img src={logoUrl} alt="Logo" class="max-h-[30px] object-contain" />
                  </div>
                {/if}
                {#if shopName}
                  <p class="text-center font-bold text-sm">{shopName}</p>
                {:else}
                  <p class="text-center font-bold text-sm text-gray-400">SHOP NAME</p>
                {/if}
                {#if shopAddress}
                  <p class="text-center">{shopAddress}</p>
                {/if}
                {#if shopPhone}
                  <p class="text-center">Ph: {shopPhone}</p>
                {/if}
                {#if gstNumber}
                  <p class="text-center">GST: {gstNumber}</p>
                {/if}
                <p class="border-t border-dashed border-gray-400 mt-1 pt-1">
                  Date: {previewDate}
                </p>
                <p>Bill No: INV-0001</p>
                <div class="border-t border-dashed border-gray-400 mt-1 pt-1">
                  <div class="flex justify-between">
                    <span>Item</span>
                    <span>Qty Rate Amt</span>
                  </div>
                  <div class="flex justify-between">
                    <span>Sample Product</span>
                    <span>2 50.00 100.00</span>
                  </div>
                </div>
                {#if showTaxBreakdown}
                  <div class="border-t border-dashed border-gray-400 mt-1 pt-1">
                    <div class="flex justify-between">
                      <span>Subtotal</span><span>₹100.00</span>
                    </div>
                    <div class="flex justify-between">
                      <span>GST</span><span>₹18.00</span>
                    </div>
                  </div>
                {/if}
                <div
                  class="border-t border-gray-600 mt-1 pt-1 font-bold flex justify-between"
                >
                  <span>TOTAL</span><span>₹118.00</span>
                </div>
                <div class="border-t border-dashed border-gray-400 mt-1 pt-1">
                  <p>Payment: CASH</p>
                  {#if showCustomerInfo}
                    <p class="text-gray-400">Customer: John / 9876543210</p>
                  {/if}
                </div>
                {#if receiptFooter}
                  <p
                    class="border-t border-dashed border-gray-400 mt-1 pt-1 text-center"
                  >
                    {receiptFooter}
                  </p>
                {/if}
              </div>
            </div>
          </Card>

          <!-- Barcode Label Preview -->
          <Card>
            <div class="p-6">
              <h2 class="font-semibold text-lg mb-4">Barcode Label Preview</h2>
              <div
                class="mx-auto bg-white border border-gray-300 rounded p-3 text-center"
                style="width: 200px;"
              >
                {#if logoUrl}
                  <div class="flex justify-center mb-1">
                    <img src={logoUrl} alt="Logo" class="max-h-[24px] object-contain" />
                  </div>
                {/if}
              {#if shopName}
                  <p class="text-xs font-bold mb-1">{shopName}</p>
                {:else}
                  <p class="text-xs font-bold text-gray-400 mb-1">SHOP NAME</p>
                {/if}
                <!-- Simulated barcode bars -->
                <div
                  class="mx-auto mb-1 flex items-end gap-px"
                  style="height: 36px; width: 140px;"
                  aria-label="Barcode preview"
                >
                  {#each [3,1,2,1,3,1,2,3,1,2,1,3,2,1,3,2,1,2,3,1,2,1,2,3,1,2,1,3,2,1] as w, i}
                    <div
                      style="width: {w}px; height: {i % 3 === 0 ? '100%' : '85%'}; background: #000;"
                    ></div>
                  {/each}
                </div>
                <p class="text-xs font-mono mb-1">0000000042</p>
                <p class="text-xs font-bold">Sample Product</p>
                {#if barcodeShowPrice}
                  <p class="text-sm font-bold">₹200.00</p>
                {/if}
                {#if barcodeShowSku}
                  <p class="text-xs text-gray-500">SKU: CAT-PRD-0001</p>
                {/if}
              </div>
            </div>
          </Card>
        </div>
      </div>
    {/if}

