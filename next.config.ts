import type { NextConfig } from "next";

// When SLEDLINE_API_ORIGIN is set (on Vercel), the page stays here and every API call goes to the
// server that runs forks (the VPS). beforeFiles wins over this deployment's own route handlers.
const apiOrigin = process.env.SLEDLINE_API_ORIGIN;
if (apiOrigin !== undefined && !/^https:\/\/[^/]+$/.test(apiOrigin)) {
  throw new Error("SLEDLINE_API_ORIGIN must be an https origin with no path, such as https://api.example.com");
}

const config: NextConfig = {
  // LiteSVM is a native addon; it must load from node_modules at runtime, not be bundled.
  serverExternalPackages: ["litesvm"],
  // The container image ships only the traced server files, not the whole node_modules.
  output: "standalone",
  poweredByHeader: false,
  async rewrites() {
    if (!apiOrigin) return [];
    return { beforeFiles: [{ source: "/api/v1/:path*", destination: `${apiOrigin}/api/v1/:path*` }], afterFiles: [], fallback: [] };
  },
};

export default config;
