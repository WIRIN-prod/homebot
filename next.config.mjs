/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  compress: true,
  serverExternalPackages: ['highlight.js'],
  // the one app page (the file library's answers get their own policies, in agents/library.js). Pictures, fonts, media and requests
  // stay on the site, whatever the model's text or a diagram asks for. No script-src: Next's own inline scripts need it open.
  async headers() {
    return [{ source: '/', headers: [{ key: 'Content-Security-Policy', value: ["frame-ancestors 'self'", "frame-src 'self' blob:", "img-src 'self' data: blob:", "font-src 'self' data:",
      "media-src 'self' data: blob:", "connect-src 'self'", "style-src 'self' 'unsafe-inline'", "object-src 'none'", "base-uri 'self'"].join('; ') },
      { key: 'X-DNS-Prefetch-Control', value: 'off' }] }];
  },
};

export default nextConfig;
