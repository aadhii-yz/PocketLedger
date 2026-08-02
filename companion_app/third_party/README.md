# Vendored: flutter_inappwebview_windows

Pinned copy of `flutter_inappwebview_windows` **0.7.0-beta.3** (the Windows
implementation of `flutter_inappwebview`), vendored so we can carry two local
patches that are **not merged upstream** and not in any published release.

Referenced from `companion_app/pubspec.yaml` via:

```yaml
dependency_overrides:
  flutter_inappwebview_windows:
    path: third_party/flutter_inappwebview_windows
```

## Patches applied (on top of 0.7.0-beta.3)

### 1. Minimize/restore platform-view geometry sync — upstream PR #2790
- `windows/platform_util.cpp` / `.h`
- `lib/src/platform_util.dart`
- `lib/src/in_app_webview/custom_platform_view.dart`

Fixes: after minimizing the app window, a stale WebView2 composited surface
keeps intercepting mouse clicks on the desktop (the "click-blocking overlay
after minimize" bug). The plugin previously synced platform-view geometry only
on `WM_MOVING`/`WM_EXITSIZEMOVE`; this adds `WM_SIZE`
(`SIZE_MINIMIZED`/`SIZE_RESTORED`/`SIZE_MAXIMIZED`) handling that emits
`onWindowMinimize`/`onWindowRestore` and forces a surface/position re-report.

### 2. Touchpad scroll fix — scroll hunks of upstream PR #2786
- `lib/src/in_app_webview/custom_platform_view.dart`
- `windows/in_app_webview/in_app_webview.cpp` / `.h`

Fixes: two-finger touchpad scrolling in the WebView is frozen/janky while the
mouse wheel works. Root cause: the plugin converted touchpad pan deltas
(per-frame fractional logical pixels) into single synthetic
`COREWEBVIEW2_MOUSE_EVENT_KIND_WHEEL` events, and the `static_cast<short>`
truncated sub-pixel deltas to 0. Fix: touchpad pan gestures are now forwarded
as simulated touch input (WebView2 scrolls touch pixel-perfectly), and
mouse-wheel deltas are accumulated natively with a proper px→WHEEL_DELTA
scale so nothing truncates to 0.

Only the scroll-relevant hunks of PR #2786 were taken — NOT the rest of that
PR (version bumps, example churn, userData-folder changes, formatting).

## Upstream references
- Issue: https://github.com/pichillilorenzo/flutter_inappwebview/issues/2789 (minimize overlay)
- PR: https://github.com/pichillilorenzo/flutter_inappwebview/pull/2790 (minimize fix)
- Issues: https://github.com/pichillilorenzo/flutter_inappwebview/issues/2503 / #2511 (touchpad scroll)
- PR: https://github.com/pichillilorenzo/flutter_inappwebview/pull/2786 (scroll + userData fix)

## Sync / upgrade instructions
1. When a new `flutter_inappwebview_windows` release contains both fixes (or
   when the project decides to bump the beta), diff this copy against the new
   version: `diff -r third_party/flutter_inappwebview_windows <new-version-dir>`.
2. Confirm the two patches above are no longer needed (check the upstream
   changelog), then delete this directory and the `dependency_overrides` block
   from `companion_app/pubspec.yaml`.
3. Bump `flutter_inappwebview` in `pubspec.yaml` as usual and rebuild.

## Notes
- Package is Windows-only; Android/Linux builds resolve the platform
  implementation from `flutter_inappwebview_android` / `_linux` and are
  unaffected by this vendored copy.
- CI: the workflow runs `flutter create . --no-pub` then
  `git checkout -- lib/ pubspec.yaml` — this committed directory survives both.
- Do not run `dart pub upgrade` blindly on this folder; treat it as frozen at
  the pinned version plus the two patches.
