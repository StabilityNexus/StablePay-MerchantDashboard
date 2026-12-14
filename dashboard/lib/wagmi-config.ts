import { http } from "wagmi"
import { mainnet, sepolia } from "wagmi/chains"
import { createWalletLinkConfig } from "@stability-nexus/walletlink"

export const config = createWalletLinkConfig({
  chains: [mainnet, sepolia],
  transports: {
    [mainnet.id]: http(),
    [sepolia.id]: http(),
  },
  ssr: true,
})
