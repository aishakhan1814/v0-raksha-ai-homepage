/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    unoptimized: true,
  },
  async headers() {
    const privateHeaders = [
      { key: "Cache-Control", value: "private, no-store, max-age=0, must-revalidate" },
      { key: "Pragma", value: "no-cache" },
      { key: "Vary", value: "Cookie" },
    ];
    return [
      { source: "/api/:path*", headers: privateHeaders },
      { source: "/dashboard/:path*", headers: privateHeaders },
      { source: "/console/:path*", headers: privateHeaders },
      { source: "/admin/:path*", headers: privateHeaders },
      { source: "/patient/search/:path*", headers: privateHeaders },
      { source: "/donor/profile/:path*", headers: privateHeaders },
    ];
  },
}

export default nextConfig
