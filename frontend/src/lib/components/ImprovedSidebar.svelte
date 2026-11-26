<script lang="ts">
  import type { ComponentType } from "svelte";
  import type { Icon } from "lucide-svelte";
  import {
    ShoppingBag,
    Menu,
    ChevronLeft,
    LogOut,
    LayoutDashboard,
    TrendingUp,
    Package,
    FileText,
    Users,
    Store,
    Printer,
    Warehouse,
    ArrowLeftRight,
    Receipt,
    History,
    Activity,
    Archive,
    X,
    CircleHelp,
  } from "lucide-svelte";
  import AccountSwitcher from "./AccountSwitcher.svelte";
  import LogoutDialog from "./LogoutDialog.svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { pb } from "$lib/pb";
  import { fly, slide } from "svelte/transition";

  interface MenuItem {
    label: string;
    icon: ComponentType<Icon>;
    path: string;
  }

  // --- Menu definitions ---
  const billingMenuItems: MenuItem[] = [
    { label: "Billing", icon: Receipt, path: "/billing" },
    { label: "Bill History", icon: History, path: "/billing/history" },
  ];

  const stockMenuItems: MenuItem[] = [
    { label: "Product Management", icon: ShoppingBag, path: "/stock/products" },
    { label: "Stock Management", icon: Package, path: "/stock/inventory" },
    { label: "Warehouse", icon: Warehouse, path: "/stock/warehouse" },
    { label: "Shop Stock", icon: Store, path: "/stock/shops" },
    { label: "Transfers", icon: ArrowLeftRight, path: "/stock/transfers" },
  ];

  const managerMenuItems: MenuItem[] = [
    { label: "Dashboard", icon: LayoutDashboard, path: "/manager" },
    { label: "Sales Analysis", icon: TrendingUp, path: "/manager/sales" },
    { label: "Stock Analysis", icon: Package, path: "/manager/stock" },
    { label: "Shop Overview", icon: Store, path: "/stats/overview" },
    { label: "Reports", icon: FileText, path: "/manager/reports" },
    { label: "Users", icon: Users, path: "/manager/users" },
    { label: "Print Settings", icon: Printer, path: "/manager/print-settings" },
  ];

  const adminMenuItems: MenuItem[] = [
    { label: "Users", icon: Users, path: "/admin/users" },
    { label: "System Logs", icon: Activity, path: "/admin/logs" },
    { label: "Backups", icon: Archive, path: "/admin/backups" },
  ];

  function getMenuItems(role: string): MenuItem[] {
    switch (role) {
      case "pos":
      case "billing":
        return billingMenuItems;
      case "stock_entry":
      case "stock":
        return stockMenuItems;
      case "manager":
        return managerMenuItems;
      case "admin":
        return adminMenuItems;
      default:
        return [];
    }
  }

  function getRoleLabel(role: string): string {
    switch (role) {
      case "pos":
      case "billing":
        return "Billing";
      case "stock_entry":
      case "stock":
        return "Stock Manager";
      case "manager":
        return "Manager";
      case "admin":
        return "Admin";
      default:
        return "";
    }
  }

  // --- State ---
  const role = (pb.authStore.record as any)?.role ?? "";
  const menuItems = getMenuItems(role);
  const roleLabel = getRoleLabel(role);

  let isCollapsed = $state(false);
  let isMobile = $state(false);
  let drawerOpen = $state(false);

  function checkMobile() {
    const mobile = window.innerWidth < 1024;
    isMobile = mobile;
    if (mobile) {
      isCollapsed = true;
      drawerOpen = false;
    }
  }

  onMount(() => {
    checkMobile();
    const mq = window.matchMedia("(max-width: 1023px)");
    const handler = (e: MediaQueryListEvent | MediaQueryList) => {
      const mobile = e.matches;
      isMobile = mobile;
      if (mobile) drawerOpen = false;
    };
    mq.addEventListener("change", handler as (e: MediaQueryListEvent) => void);
    return () =>
      mq.removeEventListener("change", handler as (e: MediaQueryListEvent) => void);
  });

  function toggleSidebar() {
    if (isMobile) {
      drawerOpen = !drawerOpen;
    } else {
      isCollapsed = !isCollapsed;
    }
  }

  function handleNav(path: string) {
    goto(path);
    if (isMobile) drawerOpen = false;
  }

  let showLogoutDialog = $state(false);

  function handleLogout() {
    drawerOpen = false;
    showLogoutDialog = true;
  }
</script>

<!-- Desktop sidebar -->
{#if !isMobile}
  <!-- Toggle button -->
  <button
    onclick={toggleSidebar}
    class="fixed top-4 left-4 z-50 p-3 bg-sidebar text-sidebar-foreground rounded-xl shadow-lg hover:shadow-xl transition-all hover:scale-105 active:scale-95"
    title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
  >
    {#if isCollapsed}
      <Menu class="w-6 h-6" />
    {:else}
      <ChevronLeft class="w-6 h-6" />
    {/if}
  </button>

  <aside
    class="fixed left-0 top-0 h-screen bg-sidebar text-sidebar-foreground border-r border-sidebar-border z-40 overflow-hidden transition-all duration-300 ease-in-out"
    style="width: {isCollapsed ? '80px' : '260px'};"
  >
    <div class="flex flex-col h-full pt-20 pb-6">
      <!-- Logo/Brand -->
      <div class="px-4 mb-8">
        <div class="flex items-center gap-3">
          <div
            class="w-10 h-10 bg-sidebar-primary rounded-lg flex items-center justify-center shrink-0"
          >
            <ShoppingBag class="w-6 h-6 text-sidebar-primary-foreground" />
          </div>
          {#if !isCollapsed}
            <div
              transition:slide={{ axis: "x", duration: 200 }}
              class="overflow-hidden"
            >
              <h1 class="text-lg font-semibold whitespace-nowrap">My Garments</h1>
              <p class="text-xs text-sidebar-foreground/60 capitalize whitespace-nowrap">
                {roleLabel}
              </p>
            </div>
          {/if}
        </div>
      </div>

      {#if !isCollapsed}
        <!-- Account Switcher -->
        <div class="px-3 mb-3">
          <AccountSwitcher />
        </div>
      {/if}

      <!-- Navigation -->
      <nav class="flex-1 px-3 space-y-1 overflow-y-auto">
        {#each menuItems as item}
          {@const active = page.url.pathname === item.path}
          <button
            onclick={() => handleNav(item.path)}
            class="w-full flex items-center gap-3 px-3 py-3 rounded-lg transition-all hover:translate-x-0.5 {active
              ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-sm'
              : 'hover:bg-sidebar-accent/50 text-sidebar-foreground'} {isCollapsed
              ? 'justify-center'
              : ''}"
            title={isCollapsed ? item.label : undefined}
          >
            <item.icon class="w-5 h-5 shrink-0" />
            {#if !isCollapsed}
              <span
                transition:slide={{ axis: "x", duration: 200 }}
                class="overflow-hidden whitespace-nowrap"
              >
                {item.label}
              </span>
            {/if}
          </button>
        {/each}
      </nav>

      <!-- Help & Logout -->
      <div class="px-3 mt-auto space-y-1">
        <a
          href="https://aadhii-yz.github.io/PocketLedger/"
          target="_blank"
          rel="noopener noreferrer"
          class="w-full flex items-center gap-3 px-3 py-3 rounded-lg text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground transition-all {isCollapsed
            ? 'justify-center'
            : ''}"
          title={isCollapsed ? "Help & Documentation" : undefined}
        >
          <CircleHelp class="w-5 h-5 shrink-0" />
          {#if !isCollapsed}
            <span
              transition:slide={{ axis: "x", duration: 200 }}
              class="overflow-hidden whitespace-nowrap"
            >
              Help
            </span>
          {/if}
        </a>
        {#if !isCollapsed}
          <button
            onclick={handleLogout}
            class="w-full flex items-center gap-3 px-3 py-3 rounded-lg bg-destructive text-destructive-foreground hover:opacity-90 transition-all hover:scale-[1.02]"
          >
            <LogOut class="w-5 h-5 shrink-0" />
            <span
              transition:slide={{ axis: "x", duration: 200 }}
              class="overflow-hidden whitespace-nowrap"
            >
              Logout
            </span>
          </button>
        {/if}
      </div>
    </div>
  </aside>

  <!-- Spacer for flex layout -->
  <div
    class="shrink-0"
    style="width: {isCollapsed ? '80px' : '260px'};"
  ></div>

<!-- Mobile top bar + drawer -->
{:else}
  <nav
    class="fixed top-0 left-0 right-0 h-16 z-50 bg-sidebar text-sidebar-foreground border-b border-sidebar-border flex items-center px-4 shadow-lg"
  >
    <button
      onclick={toggleSidebar}
      class="p-2 hover:bg-sidebar-accent/50 rounded-lg transition-colors"
      aria-label={drawerOpen ? "Close menu" : "Open menu"}
    >
      {#if drawerOpen}
        <X class="w-6 h-6" />
      {:else}
        <Menu class="w-6 h-6" />
      {/if}
    </button>

    <div class="flex items-center gap-2 ml-3">
      <div
        class="w-8 h-8 bg-sidebar-primary rounded-lg flex items-center justify-center shrink-0"
      >
        <ShoppingBag class="w-4 h-4 text-sidebar-primary-foreground" />
      </div>
      <div>
        <p class="text-sm font-semibold leading-tight">My Garments</p>
        <p class="text-[10px] text-sidebar-foreground/60 capitalize leading-tight">
          {roleLabel}
        </p>
      </div>
    </div>

    <div class="ml-auto flex items-center gap-1">
      <a
        href="https://aadhii-yz.github.io/PocketLedger/"
        target="_blank"
        rel="noopener noreferrer"
        class="p-2 hover:bg-sidebar-accent/50 rounded-lg transition-colors text-sidebar-foreground/70 hover:text-sidebar-foreground"
        aria-label="Help & Documentation"
      >
        <CircleHelp class="w-5 h-5" />
      </a>
    </div>
  </nav>

  <!-- Drawer overlay + panel -->
  {#if drawerOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="fixed inset-0 z-30 bg-black/30"
      role="presentation"
      onclick={() => (drawerOpen = false)}
    ></div>

    <div
      transition:fly={{ y: -20, duration: 200 }}
      class="fixed top-16 left-0 right-0 z-40 bg-sidebar text-sidebar-foreground border-b border-sidebar-border shadow-2xl max-h-[calc(100vh-4rem)] overflow-y-auto"
    >
      <nav class="p-3 space-y-1">
        {#each menuItems as item}
          {@const active = page.url.pathname === item.path}
          <button
            onclick={() => handleNav(item.path)}
            class="w-full flex items-center gap-3 px-3 py-3 rounded-lg transition-all {active
              ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-sm'
              : 'hover:bg-sidebar-accent/50 text-sidebar-foreground'}"
          >
            <item.icon class="w-5 h-5 shrink-0" />
            <span>{item.label}</span>
          </button>
        {/each}
        <div class="pt-3 mt-2 border-t border-sidebar-border space-y-1">
          <div class="-mx-3">
            <AccountSwitcher dropUp />
          </div>
          <button
            onclick={handleLogout}
            class="w-full flex items-center gap-3 px-3 py-3 rounded-lg bg-destructive text-destructive-foreground hover:opacity-90 transition-all"
          >
            <LogOut class="w-5 h-5 shrink-0" />
            <span>Logout</span>
          </button>
        </div>
      </nav>
    </div>
  {/if}
{/if}

{#if showLogoutDialog}
  <LogoutDialog onclose={() => (showLogoutDialog = false)} />
{/if}
