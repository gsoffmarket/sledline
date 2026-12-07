import type { NextConfig } from "next";

const config: NextConfig = {
  // LiteSVM is a native addon; it must load from node_modules at runtime, not be bundled.
  serverExternalPackages: ["litesvm"],
  poweredByHeader: false,
};

export default config;
