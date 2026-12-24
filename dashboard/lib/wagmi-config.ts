import { http, createConfig, createStorage, noopStorage } from "wagmi"
import { mainnet, sepolia } from "wagmi/chains"

// Reading window.localStorage throws a SecurityError when the browser blocks site data.
function getStorage() {
  try {
    const storage = typeof window !== "undefined" ? window.localStorage : null
    if (!storage) return noopStorage
    return {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => storage.removeItem(key),
      // A full quota must not break connecting, as in wagmi's default storage.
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
  storage: createStorage({ storage: getStorage() }),
  chains: [mainnet, sepolia],
  transports: {
    [mainnet.id]: http(),
    [sepolia.id]: http(),
  },
  batch: {
    multicall: true,
  },
})
