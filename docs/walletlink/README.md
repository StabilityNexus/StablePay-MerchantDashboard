# WalletLink migration evidence

Screenshots and a GIF captured with **Playwright** against the production static
export (`next build` with `output: "export"`), using two EIP-6963 wallets
injected into the page with `context.addInitScript`:

- **MetaMask** (`io.metamask`) — address `0x71C7...976F`
- **Rabby** (`io.rabby`) — address `0x8ba1...BA72`

This exercises the real `@stability-nexus/walletlink` picker and wagmi connect /
disconnect / account-subscription code paths end to end. It is **not** a capture
from a browser with the real MetaMask extension installed: headless CI cannot
install browser extensions, and the current Chromium build silently blocks
extension approval popups under automation. Please do one manual pass with a
real wallet before merging (steps below).

## What each file shows

| File | State |
| --- | --- |
| `01-dashboard-light.png` | Disconnected dashboard, light theme |
| `02-wallet-picker-light.png` | `WalletLinkModal` picker with MetaMask + Rabby detected and four install links |
| `03-connected-light.png` | Connected with MetaMask, light theme |
| `04-connected-menu-light.png` | Account menu with **Copy address** and **Disconnect** |
| `05-copied-address-light.png` | Copy feedback (`Copied!`), clipboard asserted to equal the connected address |
| `06-additional-address-light.png` | Additional merchant address added and listed |
| `07-wallet-picker-dark.png` | Picker, dark theme |
| `08-connected-dark.png` | Connected with Rabby, dark theme |
| `09-connected-menu-dark.png` | Account menu, dark theme |
| `10-copied-address-dark.png` | Copy feedback, dark theme |
| `11-no-wallet-install-links-light.png` | Empty picker state with install links, light theme |
| `11-no-wallet-install-links-dark.png` | Empty picker state with install links, dark theme |
| `walletlink-flow.gif` | 10 s recording of the light-theme flow: picker → connect → copy → add address → disconnect → picker |

## Reproduce

```bash
cd dashboard
npm ci
npm run build
# serve the static export on http://localhost:3123, then run the Playwright script
```

The capture script is based on `dashboard/` + Playwright Chromium. It sets
`localStorage.theme` for light/dark, injects the two EIP-6963 providers, and
asserts the connected address, clipboard contents and DOM states before each
screenshot.

## Manual real-wallet check

1. `npm run dev` and open the dashboard with MetaMask (or a second injected wallet) installed.
2. **Connect Wallet** → pick a wallet → approve in the extension.
3. Open the account menu → **Copy address** → paste and confirm it matches.
4. **Disconnect** → picker returns; connect a second wallet to confirm the picker lists both.
5. Toggle light/dark and repeat. Additional merchant addresses should survive a reload.
