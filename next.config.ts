import type { NextConfig } from "next";

const config: NextConfig = {
  // LiteSVM is a native addon; it must load from node_modules at runtime, not be bundled.
  serverExternalPackages: ["litesvm"],
  // The container image ships only the traced server files, not the whole node_modules.
  output: "standalone",
  poweredByHeader: false,
};

export default config;
