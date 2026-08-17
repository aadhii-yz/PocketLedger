<script lang="ts">
  import "./layout.css";
  import favicon from "$lib/assets/favicon.svg";
  import OfflineIndicator from "$lib/components/OfflineIndicator.svelte";
  import ConfirmDialog from "$lib/components/ConfirmDialog.svelte";
  import ImprovedSidebar from "$lib/components/ImprovedSidebar.svelte";
  import FluidLayout from "$lib/components/FluidLayout.svelte";
  import { page } from "$app/stores";
  import { getIsAuth } from "$lib/authStore.svelte";

  let { children } = $props();
  const currentPath = $derived($page.url.pathname);
  const showNav = $derived(getIsAuth() && currentPath !== "/");
  const contentMaxWidth = $derived(
    currentPath.startsWith("/billing") ? "full" : "7xl",
  );
</script>

<svelte:head><link rel="icon" href={favicon} /></svelte:head>

{#if showNav}
  <div class="min-h-screen bg-background flex pt-16 no-mobile-pt">
    <ImprovedSidebar />
    <FluidLayout maxWidth={contentMaxWidth}>
      {@render children()}
    </FluidLayout>
  </div>
{:else}
  {@render children()}
{/if}

<OfflineIndicator />
<ConfirmDialog />

<style>
  @media (min-width: 1024px) {
    :global(.no-mobile-pt) {
      padding-top: 0 !important;
    }
  }
</style>
