<script lang="ts">
  import Card from "$lib/components/Card.svelte";
  import StatCard from "$lib/components/StatCard.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import DataTable from "$lib/components/DataTable.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    LayoutDashboard,
    TrendingUp,
    Package,
    FileText,
    AlertTriangle,
    Archive,
    CheckCircle,
    Users,
    ShoppingBag,
    DollarSign,
  } from "lucide-svelte";
  import { pb } from "$lib/pb";
  import { onMount } from "svelte";
  import {
    Chart,
    Title,
    Tooltip,
    Legend,
    CategoryScale,
    BarElement,
    ArcElement,
    LinearScale,
  } from "chart.js";
  import { Bar, Pie } from "svelte-chartjs";
  import { Store, Printer } from "lucide-svelte";

  Chart.register(
    Title,
    Tooltip,
    Legend,
    CategoryScale,
    BarElement,
    ArcElement,
    LinearScale,
  );

  const COLORS = ["#8b2635", "#d4af37", "#c9b88d", "#a0522d", "#cd853f"];

  interface StockLevel {
    category: string;
    total: number;
    low: number;
    healthy: number;
  }

  interface LowStockItem {
    id: string;
    name: string;
    category: string;
    currentStock: number;
    reorderLevel: number;
  }

  let stockLevels = $state<StockLevel[]>([]);
  let lowStockItems = $state<LowStockItem[]>([]);
  let totalStockValueAtCost = $state(0);
  let totalStockValueAtSelling = $state(0);
  let loading = $state(true);

  // ── Products table ──
  interface ProductRow {
    id: string;
    name: string;
    sku: string;
    barcode: string;
    category: string;
    costPrice: number;
    sellingPrice: number;
  }
  let productRows = $state<ProductRow[]>([]);

  // ── Stock table with shop filter ──
  interface StockRow {
    id: string;
    productName: string;
    sku: string;
    locationId: string;
    locationName: string;
    quantity: number;
    threshold: number;
    costPrice: number;
    sellingPrice: number;
    costValue: number;
    sellingValue: number;
  }
  let stockRows = $state<StockRow[]>([]);
  let locations = $state<{ id: string; name: string }[]>([]);
  let selectedLocationId = $state("");

  let filteredStockRows = $derived(
    selectedLocationId
      ? stockRows.filter((r) => r.locationId === selectedLocationId)
      : stockRows,
  );

  onMount(() => {
    async function loadData() {
      try {
        const [stockRecords, productRecords, locationRecords] = await Promise.all([
          pb
            .collection("stock")
            .getFullList({ expand: "product,product.category" }),
          pb.collection("products").getFullList({ filter: "is_active = true", expand: "category" }),
          pb.collection("locations").getFullList({ sort: "name" }),
        ]);

        const sellingPriceMap = new Map(
          (productRecords as any[]).map((p) => [p.id, p.selling_price || 0]),
        );
        const costPriceMap = new Map(
          (productRecords as any[]).map((p) => [p.id, p.cost_price || 0]),
        );
        const catNameMap = new Map(
          (productRecords as any[]).map((p) => [
            p.id,
            p.expand?.category?.name || "Uncategorized",
          ]),
        );
        const locationNameMap = new Map(
          (locationRecords as any[]).map((l) => [l.id, l.name]),
        );

        // ── Products table ──
        productRows = (productRecords as any[]).map((p) => ({
          id: p.id,
          name: p.name,
          sku: p.sku,
          barcode: p.barcode || "—",
          category: p.expand?.category?.name || "Uncategorized",
          costPrice: p.cost_price || 0,
          sellingPrice: p.selling_price || 0,
        }));

        // ── Locations for shop filter ──
        locations = (locationRecords as any[]).map((l) => ({
          id: l.id,
          name: l.name,
        }));

        // ── Stock rows ──
        stockRows = (stockRecords as any[])
          .filter(
            (s) => !s.expand?.product || s.expand.product.is_active !== false,
          )
          .map((s) => ({
          id: s.id,
          productName: s.expand?.product?.name || "Unknown",
          sku: s.expand?.product?.sku || "",
          locationId: s.location || "",
          locationName: locationNameMap.get(s.location) || "—",
          quantity: s.quantity || 0,
          threshold: s.low_stock_threshold || 0,
          costPrice: costPriceMap.get(s.product) || 0,
          sellingPrice: sellingPriceMap.get(s.product) || 0,
          costValue: (s.quantity || 0) * (costPriceMap.get(s.product) || 0),
          sellingValue: (s.quantity || 0) * (sellingPriceMap.get(s.product) || 0),
        }));

        // ── Category aggregation (existing logic) ──
        const catMap: Record<string, StockLevel> = {};
        const lowItems: LowStockItem[] = [];
        let stockValueCost = 0;
        let stockValueSelling = 0;

        for (const s of stockRecords as any[]) {
          const catName =
            s.expand?.product?.expand?.category?.name || "Uncategorized";
          const qty: number = s.quantity || 0;
          const threshold: number = s.low_stock_threshold || 0;
          const costPrice = costPriceMap.get(s.product) || 0;
          const sellPrice = sellingPriceMap.get(s.product) || 0;
          stockValueCost += qty * costPrice;
          stockValueSelling += qty * sellPrice;

          if (!catMap[catName])
            catMap[catName] = {
              category: catName,
              total: 0,
              low: 0,
              healthy: 0,
            };
          catMap[catName].total += qty;

          if (threshold > 0 && qty <= threshold) {
            catMap[catName].low += qty;
            lowItems.push({
              id: s.product,
              name: s.expand?.product?.name || "Unknown",
              category: catName,
              currentStock: qty,
              reorderLevel: threshold,
            });
          } else {
            catMap[catName].healthy += qty;
          }
        }

        stockLevels = Object.values(catMap);
        lowStockItems = lowItems.sort(
          (a, b) => a.currentStock - b.currentStock,
        );
        totalStockValueAtCost = stockValueCost;
        totalStockValueAtSelling = stockValueSelling;
      } catch (e) {
        console.error("Stock analysis load failed", e);
      } finally {
        loading = false;
      }
    }
    loadData();
  });

  let totalStock = $derived(stockLevels.reduce((s, c) => s + c.total, 0));
  let totalLowStock = $derived(stockLevels.reduce((s, c) => s + c.low, 0));
  let totalHealthy = $derived(stockLevels.reduce((s, c) => s + c.healthy, 0));

  let pieChartData = $derived({
    labels: stockLevels.map((s) => s.category),
    datasets: [
      {
        data: stockLevels.map((s) => s.total),
        backgroundColor: COLORS,
        borderWidth: 0,
      },
    ],
  });

  let barChartData = $derived({
    labels: stockLevels.map((s) => s.category),
    datasets: [
      {
        label: "Healthy",
        data: stockLevels.map((s) => s.healthy),
        backgroundColor: "#10b981",
      },
      {
        label: "Low Stock",
        data: stockLevels.map((s) => s.low),
        backgroundColor: "#ef4444",
      },
    ],
  });
</script>

<svelte:head>
  <title>Stock Analysis - My Garments</title>
</svelte:head>


    {#if loading}
      <LoadingSpinner />
    {:else}
      <PageHeader
        title="Stock Analysis"
        subtitle="Inventory levels and stock monitoring"
        icon={Package}
      />

      <div
        class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 md:gap-6 mb-6 md:mb-8"
      >
        <StatCard
          title="Total Items"
          value={totalStock}
          change="All categories"
          icon={Archive}
          trend="neutral"
          delay={0}
        />
        <StatCard
          title="Healthy Stock"
          value={totalHealthy}
          change={totalStock
            ? `${Math.round((totalHealthy / totalStock) * 100)}% of total`
            : "—"}
          icon={CheckCircle}
          trend="up"
          delay={0.1}
        />
        <StatCard
          title="Low Stock"
          value={totalLowStock}
          change="Need reorder"
          icon={AlertTriangle}
          trend="down"
          delay={0.2}
        />
        <StatCard
          title="Value (Cost)"
          value={`₹${(totalStockValueAtCost / 1000).toFixed(1)}K`}
          change="At cost price"
          icon={Package}
          trend="neutral"
          delay={0.3}
        />
        <StatCard
          title="Value (Selling)"
          value={`₹${(totalStockValueAtSelling / 1000).toFixed(1)}K`}
          change="At selling price"
          icon={TrendingUp}
          trend="neutral"
          delay={0.35}
        />
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6 mb-6 md:mb-8">
        <Card>
          <h3 class="mb-4 text-lg md:text-xl">
            Stock Distribution by Category
          </h3>
          {#if stockLevels.length === 0}
            <p class="text-center py-8 text-muted-foreground">No stock data</p>
          {:else}
            <div
              style="position: relative; height: 280px; width: 100%; display: flex; justify-content: center;"
            >
              <Pie
                data={pieChartData}
                options={{ responsive: true, maintainAspectRatio: false }}
              />
            </div>
          {/if}
        </Card>

        <Card>
          <h3 class="mb-4 text-lg md:text-xl">Stock Health by Category</h3>
          {#if stockLevels.length === 0}
            <p class="text-center py-8 text-muted-foreground">No stock data</p>
          {:else}
            <div style="position: relative; height: 280px; width: 100%;">
              <Bar
                data={barChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: {
                    x: { stacked: true },
                    y: { stacked: true },
                  },
                }}
              />
            </div>
          {/if}
        </Card>
      </div>

      <Card class="mb-6 md:mb-8">
        <h3 class="mb-4 text-lg md:text-xl">Category Stock Overview</h3>
        {#if stockLevels.length === 0}
          <p class="text-center py-8 text-muted-foreground">No stock data</p>
        {:else}
          <div class="overflow-x-auto">
            {#snippet overviewCell(row: any, column: any)}
              {#if column.header === "Total Stock"}
                <span class="font-medium">{row.total} units</span>
              {:else if column.header === "Healthy"}
                <span class="text-green-600 font-medium"
                  >{row.healthy} units</span
                >
              {:else if column.header === "Low Stock"}
                <span
                  class={row.low > 0
                    ? "text-destructive font-medium"
                    : "text-muted-foreground"}>{row.low} units</span
                >
              {:else if column.header === "Health %"}
                {@const pct = row.total
                  ? Math.round((row.healthy / row.total) * 100)
                  : 100}
                <div class="flex items-center gap-2">
                  <div class="w-24 h-2 bg-muted rounded-full overflow-hidden">
                    <div
                      class="h-full {pct > 80
                        ? 'bg-green-600'
                        : pct > 50
                          ? 'bg-yellow-500'
                          : 'bg-red-600'}"
                      style="width: {pct}%"
                    ></div>
                  </div>
                  <span class="text-sm font-medium">{pct}%</span>
                </div>
              {:else}
                {row[column.accessor]}
              {/if}
            {/snippet}

            <DataTable
              data={stockLevels}
              columns={[
                { header: "Category", accessor: "category", sortable: true },
                { header: "Total Stock", accessor: "total", sortable: true },
                { header: "Healthy", accessor: "healthy", sortable: true },
                { header: "Low Stock", accessor: "low", sortable: true },
                { header: "Health %", accessor: () => "" },
              ]}
              cell={overviewCell}
              sortable
            />
          </div>
        {/if}
      </Card>

      <Card>
        <div class="flex items-center gap-2 mb-4">
          <AlertTriangle class="w-5 h-5 text-destructive" />
          <h3 class="text-lg md:text-xl">Critical Low Stock Items</h3>
        </div>
        {#if lowStockItems.length === 0}
          <p class="text-center py-8 text-green-600 font-medium">
            ✓ All items are adequately stocked
          </p>
        {:else}
          <div class="overflow-x-auto">
            {#snippet lowCell(row: any, column: any)}
              {#if column.header === "Current Stock"}
                <span class="text-destructive font-medium"
                  >{row.currentStock} units</span
                >
              {:else if column.header === "Reorder Level"}
                <span>{row.reorderLevel} units</span>
              {:else if column.header === "Priority"}
                {@const ratio = row.currentStock / row.reorderLevel}
                {@const priority =
                  ratio <= 0.3 ? "Critical" : ratio <= 0.6 ? "High" : "Medium"}
                {@const color =
                  priority === "Critical"
                    ? "bg-red-100 text-red-700"
                    : priority === "High"
                      ? "bg-yellow-100 text-yellow-700"
                      : "bg-blue-100 text-blue-700"}
                <span class="px-2 py-1 rounded text-xs font-medium {color}"
                  >{priority}</span
                >
              {:else}
                {row[column.accessor]}
              {/if}
            {/snippet}

            <DataTable
              data={lowStockItems}
              columns={[
                { header: "Product Name", accessor: "name", sortable: true },
                { header: "Category", accessor: "category", sortable: true },
                { header: "Current Stock", accessor: "currentStock", sortable: true },
                { header: "Reorder Level", accessor: "reorderLevel", sortable: true },
                { header: "Priority", accessor: () => "" },
              ]}
              cell={lowCell}
              sortable
            />
          </div>
        {/if}
      </Card>

      <!-- Products Table -->
      <Card class="mt-6 mb-6 md:mb-8">
        <div class="flex items-center gap-2 mb-4">
          <ShoppingBag class="w-5 h-5 text-primary" />
          <h3 class="text-lg md:text-xl">All Products</h3>
        </div>
        {#if productRows.length === 0}
          <p class="text-center py-8 text-muted-foreground">No products found</p>
        {:else}
          {#snippet prodCell(row: any, column: any)}
            {#if column.header === "Cost Price"}
              <span>₹{row.costPrice.toLocaleString()}</span>
            {:else if column.header === "Selling Price"}
              <span class="font-medium">₹{row.sellingPrice.toLocaleString()}</span>
            {:else}
              {row[column.accessor]}
            {/if}
          {/snippet}
          <DataTable
            data={productRows}
            columns={[
              { header: "Name", accessor: "name", sortable: true },
              { header: "SKU", accessor: "sku", sortable: true },
              { header: "Barcode", accessor: "barcode", sortable: true },
              { header: "Category", accessor: "category", sortable: true },
              { header: "Cost Price", accessor: "costPrice", sortable: true },
              { header: "Selling Price", accessor: "sellingPrice", sortable: true },
            ]}
            cell={prodCell}
            sortable
            paginated
            pageSize={15}
          />
        {/if}
      </Card>

      <!-- All Stock Table with Shop Filter -->
      <Card class="mb-6 md:mb-8">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div class="flex items-center gap-2">
            <Package class="w-5 h-5 text-primary" />
            <h3 class="text-lg md:text-xl">All Stock by Location</h3>
          </div>
          {#if locations.length > 0}
            <div class="flex items-center gap-2">
              <label class="text-sm text-muted-foreground whitespace-nowrap" for="locFilter">Filter:</label>
              <select
                id="locFilter"
                bind:value={selectedLocationId}
                class="px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
              >
                <option value="">All Locations</option>
                {#each locations as loc}
                  <option value={loc.id}>{loc.name}</option>
                {/each}
              </select>
            </div>
          {/if}
        </div>

        {#if stockRows.length === 0}
          <p class="text-center py-8 text-muted-foreground">No stock records found</p>
        {:else}
          {#snippet stockCell(row: any, column: any)}
            {#if column.header === "Quantity"}
              <span class="font-medium {row.quantity <= row.threshold && row.threshold > 0 ? 'text-destructive' : ''}">
                {row.quantity}
              </span>
            {:else if column.header === "Threshold"}
              <span>{row.threshold}</span>
            {:else if column.header === "Value (Cost)"}
              <span>₹{row.costValue.toLocaleString()}</span>
            {:else if column.header === "Value (Selling)"}
              <span class="font-medium">₹{row.sellingValue.toLocaleString()}</span>
            {:else}
              {row[column.accessor]}
            {/if}
          {/snippet}
          <DataTable
            data={filteredStockRows}
            columns={[
              { header: "Product", accessor: "productName", sortable: true },
              { header: "SKU", accessor: "sku", sortable: true },
              { header: "Location", accessor: "locationName", sortable: true },
              { header: "Quantity", accessor: "quantity", sortable: true },
              { header: "Threshold", accessor: "threshold", sortable: true },
              { header: "Value (Cost)", accessor: "costValue", sortable: true },
              { header: "Value (Selling)", accessor: "sellingValue", sortable: true },
            ]}
            cell={stockCell}
            sortable
            paginated
            pageSize={15}
          />
        {/if}
      </Card>
    {/if}

