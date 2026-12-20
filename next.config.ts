import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: false,
  serverExternalPackages: ["@solana/web3.js"],
  devIndicators: false,
};

export default nextConfig;
