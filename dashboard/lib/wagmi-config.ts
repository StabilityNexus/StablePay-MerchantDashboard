import { http, createConfig, createStorage, noopStorage } from "wagmi"
import { mainnet, sepolia } from "wagmi/chains"

// Reading window.localStorage throws when the browser blocks site data, so fall back to no storage
function getBrowserStorage() {
  try {
    if (typeof window === "undefined") return noopStorage
    const storage = window.localStorage
    return {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => storage.removeItem(key),
      // Ignore write errors such as a full quota, like wagmi's default storage does
      setItem: (key: string, value: string) => {
        try {
          storage.setItem(key, value)
        } catch {}
      },
    }
  } catch {
    return noopStorage
  }
}

export const config = createConfig({
  storage: createStorage({ storage: getBrowserStorage() }),
  chains: [mainnet, sepolia],
  transports: {
    [mainnet.id]: http(),
    [sepolia.id]: http(),
  },
  batch: {
    multicall: true,
  },
})
