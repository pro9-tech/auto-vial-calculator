// Cloudflare Pages 빌드 및 로컬 postinstall 시 ort-wasm 파일을 public/ort-wasm 에 복사 및 분할합니다.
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

// 25MB 초과 파일 제외 (asyncify는 완전 제외, jsep.wasm은 2분할 처리)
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

// jsep.wasm 파일 바이너리 2분할 처리 (Cloudflare Pages 25MB 단일 파일 제한 우회)
const jsepSrc = path.join(src, 'ort-wasm-simd-threaded.jsep.wasm')
if (fs.existsSync(jsepSrc)) {
  const buf = fs.readFileSync(jsepSrc)
  const half = Math.ceil(buf.length / 2)
  const part1 = buf.subarray(0, half)
  const part2 = buf.subarray(half)

  fs.writeFileSync(path.join(dest, 'ort-wasm-simd-threaded.jsep.wasm.part1'), part1)
  fs.writeFileSync(path.join(dest, 'ort-wasm-simd-threaded.jsep.wasm.part2'), part2)

  // 원본이 혹시 남아있다면 삭제
  const origInDest = path.join(dest, 'ort-wasm-simd-threaded.jsep.wasm')
  if (fs.existsSync(origInDest)) {
    fs.unlinkSync(origInDest)
  }
  console.log(`[copy-ort-wasm] jsep.wasm 2분할 완료: part1(${part1.length}B), part2(${part2.length}B)`)
}

console.log(`[copy-ort-wasm] ${copied}개 파일 + 분할 조각 → public/ort-wasm/ 준비 완료`)
