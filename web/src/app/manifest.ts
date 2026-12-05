import type { MetadataRoute } from 'next';
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'RINLYN Secretary',
    short_name: 'RINLYN',
    id: '/',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#743d57',
    icons: [
      { src: '/push-icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/push-icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
