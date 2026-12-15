export interface DonationLink {
  id: string;
  name: string;
  subtitle: string;
  url: string;
  badge?: string;
}

export interface CryptoWallet {
  id: string;
  symbol: string;
  name: string;
  network: string;
  address: string;
  color: string;
}

/**
 * Configure your real donation links and crypto wallet addresses here.
 * Any entry whose url/address is left empty or still contains "YOUR_" is shown
 * as a placeholder preview until you fill it in.
 */
export const DONATION_LINKS: DonationLink[] = [
  {
    id: "github-star",
    name: "Star Moment on GitHub",
    subtitle: "Leave a star on the repository to help more people discover Moment",
    url: "https://github.com/sneakykoala516432/Moment",
    badge: "Free",
  },
];

export const CRYPTO_WALLETS: CryptoWallet[] = [
  {
    id: "btc",
    symbol: "BTC",
    name: "Bitcoin",
    network: "Bitcoin Network",
    address: "bc1qvwlrluj4hlsy2gg5umddwvlgv8a88dp3zvlhmp",
    color: "#f7931a",
  },
  {
    id: "eth",
    symbol: "ETH",
    name: "Ethereum",
    network: "ERC-20 / Base / Arbitrum",
    address: "0x7036A38d67F5A3003621949e18791CF2B8772513",
    color: "#627eea",
  },
  {
    id: "sol",
    symbol: "SOL",
    name: "Solana",
    network: "Solana Network",
    address: "HZtN6jo88Q86cmXrdcb6hFrpMnhc7ZghD9BK2Fa8o21s",
    color: "#14f195",
  },
  {
    id: "ltc",
    symbol: "LTC",
    name: "Litecoin",
    network: "Litecoin Network",
    address: "LbgS8v37D2ZFjPz969swyPuSxRaWBFTSFy",
    color: "#345d9d",
  },
];

export function isPlaceholderValue(val: string): boolean {
  const v = val.trim();
  return !v || v.includes("YOUR_");
}
