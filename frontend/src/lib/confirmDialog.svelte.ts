/**
 * HTML-based replacement for the native `confirm()` / `alert()` dialogs.
 *
 * Native JS dialogs are suppressed inside the companion app's WebView
 * (flutter_inappwebview does not surface `window.confirm`/`window.alert`),
 * so delete confirmations and error messages never appeared there.
 *
 * `ConfirmDialog.svelte` (mounted once in the root layout) renders the modal
 * from the module state below; callers just `await` the returned promise.
 */

export interface ConfirmDialogOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  /** Red destructive styling for the confirm button (default true). */
  danger?: boolean;
}

export interface AlertDialogOptions {
  title?: string;
  confirmText?: string;
}

interface ConfirmDialogState {
  open: boolean;
  title: string;
  message: string;
  confirmText: string;
  cancelText: string;
  showCancel: boolean;
  danger: boolean;
}

const confirmState = $state<ConfirmDialogState>({
  open: false,
  title: "",
  message: "",
  confirmText: "Confirm",
  cancelText: "Cancel",
  showCancel: true,
  danger: true,
});

let resolver: ((value: boolean) => void) | null = null;

/** Reactive dialog state — read by the ConfirmDialog component. */
export function getConfirmDialogState() {
  return confirmState;
}

function openDialog(state: Partial<ConfirmDialogState>) {
  // Dismiss any dialog already open; its promise resolves `false`.
  resolver?.(false);
  resolver = null;
  confirmState.open = true;
  confirmState.title = state.title ?? "Are you sure?";
  confirmState.message = state.message ?? "";
  confirmState.confirmText = state.confirmText ?? "Confirm";
  confirmState.cancelText = state.cancelText ?? "Cancel";
  confirmState.showCancel = state.showCancel ?? true;
  confirmState.danger = state.danger ?? true;
}

/** Resolve the current dialog. Called by the ConfirmDialog buttons. */
export function resolveConfirmDialog(value: boolean) {
  confirmState.open = false;
  resolver?.(value);
  resolver = null;
}

/** Awaitable `confirm()` replacement. Resolves `true` only on confirm. */
export function confirmDialog(
  message: string,
  opts: ConfirmDialogOptions = {},
): Promise<boolean> {
  openDialog({
    message,
    title: opts.title,
    confirmText: opts.confirmText,
    cancelText: opts.cancelText,
    danger: opts.danger,
  });
  const { promise, resolve } = Promise.withResolvers<boolean>();
  resolver = resolve;
  return promise;
}

/** Awaitable `alert()` replacement. Resolves on dismiss. */
export function alertDialog(
  message: string,
  opts: AlertDialogOptions = {},
): Promise<void> {
  openDialog({
    message,
    title: opts.title ?? "Notice",
    confirmText: opts.confirmText ?? "OK",
    showCancel: false,
    danger: false,
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  resolver = () => resolve();
  return promise;
}
