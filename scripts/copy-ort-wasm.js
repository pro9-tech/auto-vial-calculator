// Vercel 빌드 및 로컬 postinstall 시 ort-wasm 파일을 public/ 에 복사합니다.
const fs = require('fs')
const path = require('path')

const src = path.join(__dirname, '..', 'node_modules', 'onnxruntime-web', 'dist')
const dest = path.join(__dirname, '..', 'public', 'ort-wasm')

if (!fs.existsSync(src)) {
  console.warn('[copy-ort-wasm] onnxruntime-web dist 폴더 없음, 건너뜀:', src)
  process.exit(0)
}

if (!fs.existsSync(dest)) {
  fs.mkdirSync(dest, { recursive: true })
}

// Cloudflare Pages 25MB 제한을 위해 25MB 초과 불필요 WASM(JSEP, Asyncify) 파일 제외
const EXCLUDE_FILES = new Set([
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.asyncify.wasm',
])

const files = fs
  .readdirSync(src)
  .filter((f) => f.startsWith('ort-wasm') && !EXCLUDE_FILES.has(f))
let copied = 0
for (const file of files) {
  fs.copyFileSync(path.join(src, file), path.join(dest, file))
  copied++
}
console.log(`[copy-ort-wasm] ${copied}개 파일 → public/ort-wasm/ 복사 완료`)
