import { http, createConfig, createStorage, noopStorage } from "wagmi"
import { mainnet, sepolia } from "wagmi/chains"

// Reading window.localStorage throws a SecurityError when the browser blocks site data.
function getStorage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : noopStorage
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
