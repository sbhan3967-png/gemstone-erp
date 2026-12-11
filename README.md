# Gemstone ERP — Electron Desktop App with Auto-Update

Gemstone Business Management ERP as a Windows desktop app (Electron).
Offline-first: the ERP runs locally on the client laptop. Data is stored
in the app's local browser storage on that laptop — back up regularly
from Settings in the app.

Palette: KaratOS style — warm cream #F7F4EC, gold #B08B3C, white cards,
Playfair Display serif headings. English only, clean professional layout.
Single showroom only, fixed sidebar with independent scroll, Gem Cards
search bar with Download PDF/Image, Orders with multiple gems in gold/silver
items, and an Approval Panel.

## Files

- `main.js` — Electron main process, window (1280x800), secure preload,
  auto-update wiring. System -> Update page is wired to electron-updater
  (check / download / restart), plus the `gemstone-erp://` protocol for
  signup approval links and a mailto approval-email sender.
- `preload.js` — secure contextBridge only; exposes `gemstoneDesktop` /
  `gemstoneUpdater` (`getVersion`, `checkForUpdates`, `downloadUpdate`,
  `restartToInstall`, `onUpdateStatus`, `sendSignupApprovalEmail`,
  `printDocument`, `onApprovalLink`). No Node access in the renderer.
- `renderer/index.html` — the ERP app (single offline file).
- `package.json` — app metadata, electron-builder config, GitHub publish.

## Build the Windows installer (on a Windows machine)

Requirements: Windows 10/11, Node.js 20+ (https://nodejs.org), Git.

```bat
git clone https://github.com/sbhan3967-png/gemstone-erp.git
cd gemstone-erp
npm install
npm run dist
```

The installer is created in `dist\` — e.g. `Gemstone ERP Setup 1.0.0.exe`
(NSIS installer). Run it on the client laptop to install.

To test without building an installer:

```bat
npm install
npm start
```

Note: building a Windows `.exe` on Linux is not supported by this
project setup — always build on Windows.

## How auto-update works

- `electron-updater` is configured in `package.json` to publish to
  GitHub Releases for owner `sbhan3967-png`, repo `gemstone-erp`.
- On launch, and every 4 hours while running, the installed app checks
  GitHub Releases for a newer version.
- If an update is found it downloads in the background. When the
  download finishes, the app asks: "Restart Now" or "Later".
  Choosing "Restart Now" installs the update and restarts the app.
  Choosing "Later" installs it when the app is next quit.
- System -> Update in the app shows the current and latest versions and
  lets the user check, download and restart to install manually — no
  zip file is involved anywhere in updating.
- The app never updates silently without the user being told.

## Publishing a new release (so clients get the update)

1. Bump the version in `package.json` (e.g. `1.0.0` -> `1.0.1`).
2. Commit and push the change to GitHub.
3. On a Windows machine, run `npm run dist` to build the installer.
4. Create a GitHub Release:
   - Go to https://github.com/sbhan3967-png/gemstone-erp/releases/new
   - Tag: `v1.0.1` (must match the version in `package.json`)
   - Title: `Gemstone ERP v1.0.1`
   - Upload the files from `dist\` — the `.exe` installer AND the
     `latest.yml` file (electron-updater needs `latest.yml` to find
     the update). Do not upload only the `.exe`.
   - Publish the release.
5. Clients with the installed app will be offered the update
   automatically on next launch (or within 4 hours).

`GH_TOKEN` is needed only on the machine that publishes a release
(for `electron-builder` to upload to GitHub). It is a GitHub personal
access token with `repo` scope, set as an environment variable on
that Windows machine only. Never paste it in chat, email or any
document, and never commit it to the repo.

## Version history

- v1.0.3 — Login first (demo ID approved via GitHub approved-users.json),
  sign-up with email/Telegram approval, System -> Update page wired to
  electron-updater (no zip anywhere), gem cards at real card size
  85.6 x 53.98 mm with QR code only (no barcode on the card), carat
  decimals (3.24) and Dimensions x-formatting (9.1 x 7.2 x 4.8).
- v1.0.2 — Dashboard cleaned (Metal Rate moved to Settings, Customer
  panel and Sale/Quotation/Purchase lists removed), Direct Sell moved
  to Sales with split payments, Approval Panel under Parties.
- v1.0.1 — Carat decimals and Dimensions x-formatting fix.
- v1.0.0 — First Electron release with auto-update, KaratOS layout,
  English only, clean professional layout. Renderer refreshed
  2026-12-10 with the latest Windows desktop app: fixed sidebar,
  no keyboard shortcut bar, Gem Cards search + download, single
  showroom only, responsive layout, multi-gem gold/silver orders,
  Approval Panel.

## Changelog

### v1.0.9

- Clean Sale screen: Sale is the main screen, Direct Sell behind a toggle; Direct Sell inventory-stock toggle; no sub-headings on any panel; no Search Customer box in Sale (Select Customer + Add New Party only); compact top search with autocomplete; gem cards show on open; toast auto-removes after 4.5s.
- Installer keeps the NSIS auto-close fix (kills running Gemstone ERP before install, no manual Retry dialog).

### v1.0.11

- Invoice/receipt customization: Customize Invoice and Customize Receipt options on invoice and receipt views.
- Clickable invoice numbers: invoice numbers open the full invoice on click (in lists, receipts and after sale).
- Invoice edit: Edit Invoice with editable Invoice Date, customer, items, discount, tax and payment; totals recalculated on save.
- Update method unchanged: restart-free button update (no NSIS for updates), installer auto-close fix intact.

### v1.0.12

- Sale panel: Search by Gem ID moved to where Discount % was, with Discount % directly below it; old search box position removed.
- Sale panel customer: search box with initial-letter predictions instead of Select Customer dropdown, Add New Party beside it.
- Update method unchanged: restart-free button update (no NSIS for updates), installer auto-close fix intact.

### v1.0.13

- Dashboard: info chips row and Alerts panel removed; 7d/14d/30d pills replaced by From date to To date label, default last 30 days, changeable only in Settings.
- Pagination: every list/table shows maximum 10 entries per page with Previous/Next and page numbers.
- Update method unchanged: restart-free button update (no NSIS for updates), installer auto-close fix intact.

### v1.0.14

- Clean start: no sample data — a new install starts empty (no sample stones, parties, sales, purchases, certificates, parcels or ledger entries) with fresh numbering; existing installs have old sample records removed once, user-entered data kept.
- Login remembered: after one successful login the app opens straight to the dashboard; only Logout asks for login again. Only the login ID and name are stored on the device, never the password.
- Update method unchanged: restart-free button update (no NSIS for updates), installer auto-close fix intact.

## v1.0.8 — installer "cannot be closed / Retry" fix
- The installer now closes any running Gemstone ERP itself before installing
  (custom NSIS `customInit`/`customUnInit` in `build/installer.nsh` runs
  `taskkill /F /IM "Gemstone ERP.exe" /T`), so the manual "close it and
  click Retry" dialog can no longer appear. Same kill runs before uninstall.
- Closing the app window now fully quits the process: the 4-hour update
  interval is unref'd and cleared on before-quit, and `window-all-closed`
  has a 2-second forced `app.exit(0)` fallback so no Gemstone ERP.exe can
  linger in Task Manager.
- Includes dashboard search with autocomplete, toast auto-remove (4.5s),
  Add New Party in New Sale, Add New Supplier in Purchase.

