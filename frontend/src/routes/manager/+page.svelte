<script lang="ts">
  import Card from "$lib/components/Card.svelte";
  import StatCard from "$lib/components/StatCard.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import {
    LayoutDashboard,
    TrendingUp,
    Package,
    FileText,
    DollarSign,
    AlertTriangle,
    ShoppingBag,
    ArrowRight,
    Users,
    X,
  } from "lucide-svelte";
  import { customFetch, pb } from "$lib/pb";
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import {
    Chart,
    Title,
    Tooltip,
    Legend,
    LineElement,
    LinearScale,
    PointElement,
    CategoryScale,
    BarElement,
  } from "chart.js";
  import { Line, Bar } from "svelte-chartjs";

  Chart.register(
    Title,
    Tooltip,
    Legend,
    LineElement,
    LinearScale,
    PointElement,
    CategoryScale,
    BarElement,
  );
  import { Store, Printer } from "lucide-svelte";

  interface DashboardStats {
    today_revenue: number;
    week_revenue: number;
    month_revenue: number;
    top_products: Array<{
      product_id: string;
      product_name: string;
      total_qty: number;
      total_rev: number;
    }>;
    payment_methods: Array<{ method: string; total: number; count: number }>;
  }

  interface ShopOption {
    id: string;
    name: string;
  }

  let stats = $state<DashboardStats | null>(null);
  let dailyData = $state<Array<{ date: string; sales: number }>>([]);
  let lowStock = $state<
    Array<{ id: string; name: string; category: string; currentStock: number }>
  >([]);
  let loading = $state(true);
  let shops = $state<ShopOption[]>([]);
  let selectedShopId = $state("");
  let showLowStockModal = $state(false);

  async function fetchDashboardData() {
    const shopParam = selectedShopId ? `?shop_id=${selectedShopId}` : "";
    const stockFilter = selectedShopId ? `location = "${selectedShopId}"` : "";
    // The chart only needs the last 7 local days; bound the fetch to that
    // window (local midnight 6 days ago, expressed in UTC) instead of capping
    // at 200 bills, which silently undercounted busier weeks.
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 6);
    cutoff.setHours(0, 0, 0, 0);
    const createdFrom = `created >= '${cutoff.toISOString().replace("T", " ")}'`;
    const billCond = selectedShopId
      ? `payment_status = 'paid' && shop = "${selectedShopId}" && ${createdFrom}`
      : `payment_status = 'paid' && ${createdFrom}`;
    const [dashStats, billFilter, stockRecords] = await Promise.all([
      customFetch(`/stats/dashboard${shopParam}`),
      pb.collection("bills").getFullList({
        filter: billCond,
        sort: "-created",
      }),
      pb.collection("stock").getFullList({
        expand: "product,product.category",
        filter: stockFilter,
      }),
    ]);

    stats = dashStats;

    const dayMap: Record<string, number> = {};
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = d.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
      });
      dayMap[key] = 0;
    }
    for (const bill of billFilter as any[]) {
      const key = new Date(bill.created).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
      });
      if (key in dayMap) dayMap[key] += bill.grand_total || 0;
    }
    dailyData = Object.entries(dayMap).map(([date, sales]) => ({
      date,
      sales,
    }));

    lowStock = (stockRecords as any[])
      .filter(
        (s) =>
          s.low_stock_threshold > 0 &&
          s.quantity <= s.low_stock_threshold &&
          // Match the server's /stock/alerts query: soft-deleted products are
          // hidden, so their stock rows cannot be acted on and must not count.
          s.expand?.product?.is_active === true,
      )
      .map((s) => ({
        id: s.product,
        name: s.expand?.product?.name || "Unknown",
        category: s.expand?.product?.expand?.category?.name || "",
        currentStock: s.quantity,
      }));
  }

  let initialized = $state(false);

  onMount(async () => {
    try {
      const shopRecords = await pb.collection("locations").getFullList({
        filter: "type = 'shop' && is_active = true",
        sort: "name",
      });
      shops = shopRecords.map((s: any) => ({ id: s.id, name: s.name }));
      await fetchDashboardData();
    } catch (e) {
      console.error("Dashboard load failed", e);
    } finally {
      loading = false;
      initialized = true;
    }
  });

  $effect(() => {
    // Re-fetch whenever selected shop changes (skip initial load).
    if (initialized) {
      fetchDashboardData().catch(console.error);
    }
  });

  let topProductsChart = $derived(
    (stats?.top_products || []).slice(0, 5).map((p) => ({
      name:
        p.product_name.length > 20
          ? p.product_name.substring(0, 20) + "…"
          : p.product_name,
      revenue: Math.round(p.total_rev),
    })),
  );

  let chartDataLine = $derived({
    labels: dailyData.map((d) => d.date),
    datasets: [
      {
        label: "Sales",
        data: dailyData.map((d) => d.sales),
        borderColor: "#8b2635",
        backgroundColor: "rgba(139, 38, 53, 0.1)",
        borderWidth: 2,
        tension: 0.3,
      },
    ],
  });

  let chartDataBar = $derived({
    labels: topProductsChart.map((p) => p.name),
    datasets: [
      {
        label: "Revenue",
        data: topProductsChart.map((p) => p.revenue),
        backgroundColor: "#8b2635",
      },
    ],
  });
</script>

<svelte:head>
  <title>Manager Dashboard - My Garments</title>
</svelte:head>


    {#if loading}
      <LoadingSpinner />
    {:else}
      <div
        class="mb-6 md:mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4"
      >
        <div>
          <h1 class="text-2xl md:text-3xl lg:text-4xl">Manager Dashboard</h1>
          <p class="text-muted-foreground text-sm md:text-base">
            Business insights and analytics
          </p>
        </div>
        {#if shops.length > 0}
          <div class="flex items-center gap-2">
            <label
              class="text-sm text-muted-foreground whitespace-nowrap"
              for="shopFilter">Filter by shop:</label
            >
            <select
              id="shopFilter"
              bind:value={selectedShopId}
              class="px-3 py-2 text-sm bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring transition-all"
            >
              <option value="">All Shops</option>
              {#each shops as shop}
                <option value={shop.id}>{shop.name}</option>
              {/each}
            </select>
          </div>
        {/if}
      </div>

      <!-- Summary Cards -->
      <div
        class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6 mb-6 md:mb-8"
      >
        <div
          onclick={() => goto("/manager/sales")}
          class="cursor-pointer"
          aria-hidden="true"
        >
          <StatCard
            title="Today's Revenue"
            value={`₹${(stats?.today_revenue || 0).toLocaleString()}`}
            change="Paid bills today"
            icon={DollarSign}
            trend="up"
            delay={0}
          />
        </div>
        <div
          onclick={() => goto("/manager/sales")}
          class="cursor-pointer"
          aria-hidden="true"
        >
          <StatCard
            title="Week Revenue"
            value={`₹${(stats?.week_revenue || 0).toLocaleString()}`}
            change="Last 7 days"
            icon={TrendingUp}
            trend="up"
            delay={0.1}
          />
        </div>
        <div
          onclick={() => goto("/manager/sales")}
          class="cursor-pointer"
          aria-hidden="true"
        >
          <StatCard
            title="Month Revenue"
            value={`₹${(stats?.month_revenue || 0).toLocaleString()}`}
            change="This month"
            icon={ShoppingBag}
            trend="neutral"
            delay={0.2}
          />
        </div>
        <div
          onclick={() => (showLowStockModal = true)}
          class="cursor-pointer"
          aria-hidden="true"
        >
          <StatCard
            title="Low Stock Alerts"
            value={lowStock.length}
            change="Items need reorder"
            icon={AlertTriangle}
            trend="down"
            delay={0.3}
          />
        </div>
      </div>

      <!-- Charts -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6 mb-6 md:mb-8">
        <Card>
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg md:text-xl">Daily Sales (Last 7 Days)</h3>
            <button
              onclick={() => goto("/manager/sales")}
              class="text-primary hover:underline flex items-center gap-1 text-sm"
            >
              View Details <ArrowRight class="w-4 h-4" />
            </button>
          </div>
          <div style="position: relative; height: 250px; width: 100%;">
            <Line
              data={chartDataLine}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
              }}
            />
          </div>
        </Card>

        <Card>
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg md:text-xl">Top Products (This Month)</h3>
            <button
              onclick={() => goto("/manager/sales")}
              class="text-primary hover:underline flex items-center gap-1 text-sm"
            >
              View Details <ArrowRight class="w-4 h-4" />
            </button>
          </div>
          <div style="position: relative; height: 250px; width: 100%;">
            <Bar
              data={chartDataBar}
              options={{
                indexAxis: "y",
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
              }}
            />
          </div>
        </Card>
      </div>

    {/if}

    {#if showLowStockModal}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        class="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
        onclick={() => (showLowStockModal = false)}
        role="presentation"
      >
        <div
          class="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden"
          onclick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label="Low Stock Alerts"
        >
          <div class="px-5 pt-5 pb-3 border-b border-gray-100 flex items-start justify-between">
            <div>
              <h2 class="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <AlertTriangle class="w-5 h-5 text-destructive" />
                Low Stock Alerts
              </h2>
              <p class="text-sm text-gray-500 mt-0.5">
                {lowStock.length} {lowStock.length === 1 ? "item" : "items"} need reorder
              </p>
            </div>
            <button
              onclick={() => (showLowStockModal = false)}
              class="p-1 rounded-lg hover:bg-gray-100 transition-colors"
              aria-label="Close"
            >
              <X class="w-5 h-5 text-gray-500" />
            </button>
          </div>

          <div class="px-2 py-2 max-h-96 overflow-y-auto">
            {#if lowStock.length === 0}
              <p class="text-sm text-gray-400 text-center py-8">
                All items are adequately stocked
              </p>
            {:else}
              {#each lowStock as product (product.id)}
                <div
                  class="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-gray-50 transition-colors"
                >
                  <div class="flex-1 min-w-0">
                    <p class="text-sm font-medium text-gray-900 truncate">
                      {product.name}
                    </p>
                    {#if product.category}
                      <p class="text-xs text-gray-500 truncate">{product.category}</p>
                    {/if}
                  </div>
                  <span class="text-sm font-medium text-destructive whitespace-nowrap">
                    {product.currentStock} units left
                  </span>
                </div>
              {/each}
            {/if}
          </div>

          <div class="px-5 py-4 border-t border-gray-100">
            <button
              onclick={() => goto("/manager/stock")}
              class="w-full py-2.5 text-sm font-semibold text-white rounded-xl hover:opacity-90 transition-all"
              style="background: linear-gradient(135deg, #8B2635 0%, #a03040 100%)"
            >
              Manage Stock
            </button>
          </div>
        </div>
      </div>
    {/if}

