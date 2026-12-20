# Changelog

All notable changes to **Springy Cursor** are documented in this file.

## 0.3.0 - 2026-12-19

### Added
- External same-origin injection (`springy-cursor.js` alongside `workbench.html`), keeping VS Code's native `Content-Security-Policy` intact.
- `springyCursor.hideNativeCursor` setting (default `true`), allowing users to keep the native cursor visible under the animated trail.
- State tracking per extension parent directory (`~/.springy-cursor-state/<hash>.json`, overridable via `SPRINGY_STATE_DIR`) and ancestor path lookup for reliable, conflict-free uninstall cleanup on macOS, Linux, and Windows.
- 15-second delayed post-startup recheck to recover from background updater races.
- Unit tests for pure runtime physics, presets, and color helpers (`test/runtime.test.js`).
- Marketplace metadata (`homepage`, `bugs`, `galleryBanner`) in `package.json`.
- `hideNativeCursor` toggle in `playground/index.html`.

### Changed
- `syncChecksum` now performs surgical regex replacement in `product.json` instead of re-serializing the entire JSON file.
- `springyCursor.leadingSnapFactor` minimum lowered from `0.01` to `0` so leading corners can snap instantaneously.
- Configuration changes only rewrite `springy-cursor.js` (leaving `workbench.html` and `product.json` untouched), are debounced by `400ms`, and deduplicate `Reload Window` prompts.
- Theme cursor colors refresh on theme/class/focus/config changes and `<head>` `<style>` updates instead of calling `getComputedStyle` every animation frame.
- `Cursor.draw` applies opacity via `ctx.globalAlpha`, supporting all valid CSS color formats (`#hex`, `rgb/rgba`, `hsl/hsla`, `oklch`, named colors, etc.).
- `treeObserver` skips noisy non-editor subtrees (`.xterm`, `.notifications-toasts`) and throttles general container scans to `50ms`.

### Fixed
- Upgrading from v0.2.x inline patches restores `.springy-pristine` (including CSP) when the backup exists and no `VSCODE-CUSTOM-CSS-START` block is present; otherwise it strips the old inline block and switches to the external script.
- Native cursor hiding is now scoped to `.monaco-editor.springy-cursor-active` instead of `document.body`, preventing inactive cursors in split views or peek editors from blinking away during animation.
- Safe callback replacement in `renderScript` avoids `$`-pattern corruption in `template.replace`.
- Fixed `README.md` default value typo for `springyCursor.leadingSnapFactor` (`0.1` -> `0.16`).
- Manual `Enable` now reports when `product.json` is not writable.

## 0.2.5

- Default trail color follows `--vscode-editorCursor-foreground` when `springyCursor.color` is empty.
- Added CI workflow running unit tests on Node 20/22 and verifying the packaged VSIX.
- Updated README screenshots with a frame-by-frame recording.

## 0.2.1

- Extracted pure-Node `patching.js` helper shared by the extension and the `vscode:uninstall` hook (`uninstall.js`).
- Added unit tests for `patching.js` (`test/patching.test.js`).

## 0.2.0

- Removed the `Custom CSS and JS Loader` dependency; the extension patches `workbench.html` and syncs `product.json` checksums directly.
- Added `springyCursor.autoEnable` (default `true`) and Restricted Mode support.
