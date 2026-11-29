/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  images: {
    unoptimized: true,
  },
  // numThreads=1 싱글스레드 WASM을 사용하므로 COEP(require-corp)가 불필요하며,
  // 외부 CDN(Janytree 디자인 시스템 CSS, 구글 머티리얼 심볼 폰트)의 정상 로딩을 보장합니다.
  async headers() {
    return [
      {
        source: '/ort-wasm/:path*',
        headers: [
          { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
        ],
      },
    ]
  },
}

module.exports = nextConfig
