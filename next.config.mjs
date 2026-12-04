const mobileBuild = process.env.BUILD_MOBILE === '1';
const androidServerBuild = process.env.ANDROID_SERVER === '1';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output:
    process.env.BUILD_STANDALONE === '1' ? 'standalone' : mobileBuild ? 'export' : undefined,
  distDir:
    process.env.BUILD_STANDALONE === '1' ? '.next-standalone' : mobileBuild ? '.next-mobile' : '.next',
  trailingSlash: mobileBuild ? true : undefined,
  images: {
    unoptimized: mobileBuild || androidServerBuild,
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [640, 750, 828, 1080],
    imageSizes: [16, 32, 48, 64, 96, 128, 192, 256, 384],
    minimumCacheTTL: 3600,
    remotePatterns: [
      // StreamFree stream/thumbnail hosts + ESPN (game stats imagery).
      { protocol: 'https', hostname: 'strmfree.st', pathname: '/**' },
      { protocol: 'https', hostname: 'streamfree.top', pathname: '/**' },
      { protocol: 'https', hostname: '**.streamfree.top', pathname: '/**' },
      { protocol: 'https', hostname: '**.espncdn.com', pathname: '/**' },
    ],
  },
};

export default nextConfig;
