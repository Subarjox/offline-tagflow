import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  // Prevent Next.js from bundling native/ESM-only packages — let Node.js handle them directly
  serverExternalPackages: ['mupdf', 'sharp', 'canvas', 'exceljs'],

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
};

const defaultAllowedDevOrigins = [
  '192.168.68.86',
  'localhost',
  'coconut-enforcer-footing.ngrok-free.dev',
  'skirt-delicate-starship.ngrok-free.dev',
  '*.ngrok-free.dev',
  '*.ngrok-free.app',
  '*.ngrok.io',
];

const envAllowedDevOrigins = (process.env.ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// Single export — module.exports takes precedence over export default in CJS context
module.exports = {
  ...nextConfig,
  allowedDevOrigins: Array.from(new Set([...defaultAllowedDevOrigins, ...envAllowedDevOrigins])),
};
