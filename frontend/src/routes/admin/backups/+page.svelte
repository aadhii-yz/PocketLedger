<script lang="ts">
  import { onMount } from "svelte";
  import {
    Archive,
    CircleAlert,
    TriangleAlert,
    CircleCheck,
    Download,
    Plus,
    RefreshCw,
    RotateCcw,
    X,
  } from "lucide-svelte";
  import Button from "$lib/components/Button.svelte";
  import Card from "$lib/components/Card.svelte";
  import LoadingSpinner from "$lib/components/LoadingSpinner.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import { customFetch, customFetchRaw } from "$lib/pb";

  interface BackupRecord {
    key: string;
    name: string;
    size: number;
    uploaded: string;
  }

  interface BackupListResponse {
    prefix: string;
    backups: BackupRecord[];
  }

  interface CreateBackupResponse {
    export_key: string;
    export_bytes: number;
  }

  interface RestoreResponse {
    ok: boolean;
    safety_export_key?: string | null;
  }

  let backups = $state<BackupRecord[]>([]);
  let loading = $state(true);
  let creating = $state(false);
  let downloading = $state<string | null>(null);
  let restoring = $state(false);
  let error = $state("");
  let notice = $state("");
  let restoreTarget = $state<BackupRecord | null>(null);
  let restoreConfirm = $state("");

  function messageOf(err: unknown): string {
    return err instanceof Error ? err.message : "Request failed";
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatDate(value: string): string {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));
  }

  async function loadBackups() {
    try {
      loading = true;
      error = "";
      const result = (await customFetch("/backups")) as BackupListResponse;
      backups = result.backups;
    } catch (err) {
      error = messageOf(err);
    } finally {
      loading = false;
    }
  }

  async function createBackup() {
    try {
      creating = true;
      error = "";
      notice = "";
      const result = (await customFetch("/backups", { method: "POST" })) as CreateBackupResponse;
      notice = `Backup created: ${result.export_key} (${formatSize(result.export_bytes)})`;
      await loadBackups();
    } catch (err) {
      error = messageOf(err);
    } finally {
      creating = false;
    }
  }

  async function downloadBackup(backup: BackupRecord) {
    try {
      downloading = backup.key;
      error = "";
      const res = await customFetchRaw(
        `/backups/download?key=${encodeURIComponent(backup.key)}`,
      );
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = backup.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      error = messageOf(err);
    } finally {
      downloading = null;
    }
  }

  function openRestore(backup: BackupRecord) {
    restoreTarget = backup;
    restoreConfirm = "";
    error = "";
    notice = "";
  }

  function closeRestore() {
    if (restoring) return;
    restoreTarget = null;
    restoreConfirm = "";
  }

  async function confirmRestore() {
    if (!restoreTarget || restoreConfirm !== "RESTORE") return;
    try {
      restoring = true;
      error = "";
      notice = "";
      const result = (await customFetch("/backups/restore", {
        method: "POST",
        body: JSON.stringify({ key: restoreTarget.key, confirm: "RESTORE" }),
      })) as RestoreResponse;
      notice = `Restored ${restoreTarget.name}. Safety backup: ${
        result.safety_export_key ?? "not written"
      }`;
      restoreTarget = null;
      restoreConfirm = "";
      await loadBackups();
    } catch (err) {
      error = messageOf(err);
    } finally {
      restoring = false;
    }
  }

  onMount(loadBackups);
</script>

<svelte:head>
  <title>Backups - My Garments</title>
</svelte:head>

{#snippet actionButtons()}
  <div class="flex gap-2">
    <Button variant="outline" icon={RefreshCw} onclick={loadBackups} disabled={loading || creating}>
      Refresh
    </Button>
    <Button icon={Plus} onclick={createBackup} disabled={creating}>
      {creating ? "Creating…" : "Backup now"}
    </Button>
  </div>
{/snippet}

<PageHeader
  title="Backups"
  subtitle="Create, download and restore encrypted R2 backups"
  icon={Archive}
  action={actionButtons}
/>

{#if error}
  <div class="mb-4 flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm">
    <CircleAlert class="w-4 h-4 shrink-0" />
    <span>{error}</span>
  </div>
{/if}

{#if notice}
  <div class="mb-4 flex items-center gap-2 p-3 bg-green-500/10 border border-green-500/30 rounded-lg text-green-700 text-sm">
    <CircleCheck class="w-4 h-4 shrink-0" />
    <span>{notice}</span>
  </div>
{/if}

<Card class="overflow-hidden">
  {#if loading}
    <LoadingSpinner />
  {:else if backups.length === 0}
    <div class="text-center py-16 text-muted-foreground">
      <Archive class="w-12 h-12 mx-auto mb-4 opacity-30" />
      <p class="font-medium">No backups yet</p>
      <p class="text-sm mt-1">Use “Backup now” or wait for the nightly export.</p>
    </div>
  {:else}
    <div class="flex items-center justify-between mb-4">
      <h3 class="font-semibold">{backups.length} backup{backups.length === 1 ? "" : "s"}</h3>
      <span class="text-xs text-muted-foreground">Newest first</span>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead class="bg-muted/50 border-y border-border">
          <tr>
            <th class="px-4 py-3 text-left">Backup</th>
            <th class="px-4 py-3 text-left w-56">Created</th>
            <th class="px-4 py-3 text-left w-28">Size</th>
            <th class="px-4 py-3 text-right w-56">Actions</th>
          </tr>
        </thead>
        <tbody>
          {#each backups as backup (backup.key)}
            <tr class="border-b border-border last:border-0 hover:bg-muted/30">
              <td class="px-4 py-3">
                <div class="flex items-center gap-3">
                  <div class="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <Archive class="w-4 h-4 text-primary" />
                  </div>
                  <div>
                    <p class="font-medium">{backup.name}</p>
                    <p class="text-xs text-muted-foreground font-mono break-all">{backup.key}</p>
                  </div>
                </div>
              </td>
              <td class="px-4 py-3 text-muted-foreground">{formatDate(backup.uploaded)}</td>
              <td class="px-4 py-3 text-muted-foreground">{formatSize(backup.size)}</td>
              <td class="px-4 py-3">
                <div class="flex items-center justify-end gap-2">
                  <button
                    class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:bg-muted text-xs font-medium disabled:opacity-50"
                    onclick={() => downloadBackup(backup)}
                    disabled={downloading === backup.key}
                  >
                    <Download class="w-3.5 h-3.5" />
                    {downloading === backup.key ? "Downloading…" : "Download"}
                  </button>
                  <button
                    class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-destructive/40 text-destructive hover:bg-destructive/10 text-xs font-medium disabled:opacity-50"
                    onclick={() => openRestore(backup)}
                    disabled={restoring}
                  >
                    <RotateCcw class="w-3.5 h-3.5" />
                    Restore
                  </button>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</Card>

{#if restoreTarget}
  <div class="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
    <div class="bg-background rounded-xl shadow-2xl w-full max-w-lg border border-border">
      <div class="flex items-start gap-3 p-6 border-b border-border">
        <div class="w-10 h-10 rounded-lg bg-destructive/10 flex items-center justify-center shrink-0">
          <TriangleAlert class="w-5 h-5 text-destructive" />
        </div>
        <div class="flex-1">
          <h3 class="font-semibold">Restore this backup?</h3>
          <p class="text-sm text-muted-foreground mt-1">
            This replaces all current data, including users and password hashes.
            Writes made after this backup will be lost. New writes are blocked
            while the restore runs.
          </p>
        </div>
        <button
          class="p-2 hover:bg-muted rounded-lg"
          onclick={closeRestore}
          disabled={restoring}
          aria-label="Close"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="p-6 space-y-4">
        <div class="rounded-lg bg-muted/50 p-3 text-sm">
          <p class="font-medium">{restoreTarget.name}</p>
          <p class="text-xs text-muted-foreground mt-1">
            {formatDate(restoreTarget.uploaded)} · {formatSize(restoreTarget.size)}
          </p>
          <p class="text-xs text-muted-foreground font-mono break-all mt-1">{restoreTarget.key}</p>
        </div>

        <p class="text-sm text-muted-foreground">
          A safety backup of the current database is created first. If you are not
          in the restored backup, you will be logged out.
        </p>

        <label class="block">
          <span class="text-sm font-medium">
            Type <span class="font-mono text-destructive">RESTORE</span> to confirm
          </span>
          <input
            class="mt-2 w-full px-4 py-2.5 bg-input-background border border-border rounded-lg outline-none focus:ring-2 focus:ring-ring"
            bind:value={restoreConfirm}
            disabled={restoring}
            autocomplete="off"
          />
        </label>
      </div>

      <div class="flex justify-end gap-3 p-6 border-t border-border">
        <Button variant="outline" onclick={closeRestore} disabled={restoring}>Cancel</Button>
        <Button
          variant="primary"
          onclick={confirmRestore}
          disabled={restoring || restoreConfirm !== "RESTORE"}
          class="!bg-destructive !text-white hover:!opacity-90"
        >
          {restoring ? "Restoring…" : "Restore backup"}
        </Button>
      </div>
    </div>
  </div>
{/if}
