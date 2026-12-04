/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  swcMinify: true,
  distDir: process.env.NODE_ENV === "production" ? ".next-cloud" : ".next",
  skipTrailingSlashRedirect: true,
  // V112 (Section 161): enables instrumentation.ts (the WP-6 startup hook
  // for env validation + structured startup logging). Stable API from
  // Next 15; on 14.2 it is behind this flag and fully supported.
  experimental: { instrumentationHook: true },
  async redirects() {
    return [{ source: "/mobile", destination: "/mobile/index.html", permanent: false }];
  },
  async rewrites() {
    return { fallback: [{ source: "/mobile/:path*", has: [{ type: "header", key: "accept", value: ".*text/html.*" }], destination: "/mobile/index.html" }] };
  },
};

export default nextConfig;
