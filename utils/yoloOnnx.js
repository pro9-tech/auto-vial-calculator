// 100% 오프라인 온디바이스(로컬) ONNX Runtime Web 기반 YOLO26 객체 탐지 추론 모듈
// 외부 API 키나 네트워크 통신 없이 브라우저 내에서 직접 /best.onnx를 실행합니다.

let ortInstance = null
let onnxSession = null
let sessionLoadingPromise = null

// ort.min.js 스크립트 로드
export function loadOrtScript() {
  if (typeof window === 'undefined') return Promise.resolve(null)
  if (window.ort) return Promise.resolve(window.ort)

  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-jt-ort="true"]')
    if (existing) {
      if (window.ort) {
        resolve(window.ort)
        return
      }
      existing.addEventListener('load', () => resolve(window.ort))
      existing.addEventListener('error', (err) => reject(err))
      return
    }

    const script = document.createElement('script')
    script.src = '/ort.min.js'
    script.dataset.jtOrt = 'true'
    script.async = true
    script.onload = () => {
      if (window.ort) {
        resolve(window.ort)
      } else {
        reject(new Error('ort.min.js가 로드되었으나 window.ort를 찾을 수 없습니다.'))
      }
    }
    script.onerror = () => {
      reject(new Error('/ort.min.js 로컬 파일을 로드하지 못했습니다.'))
    }
    document.head.appendChild(script)
  })
}

// WASM 및 스크립트 초기화
export async function getOrt() {
  if (ortInstance) return ortInstance
  if (typeof window === 'undefined') return null

  const ort = await loadOrtScript()
  if (!ort) throw new Error('ONNX Runtime Web 엔진을 브라우저에서 초기화할 수 없습니다.')
  ortInstance = ort

  // WASM 경로 고정: public/ort-wasm/ 폴더에서만 로드 (CDN 폴백 없음, 100% 오프라인)
  // numThreads=1 → non-threaded WASM만 사용 → SharedArrayBuffer 불필요
  if (ortInstance && ortInstance.env && ortInstance.env.wasm) {
    ortInstance.env.wasm.numThreads = 1
    ortInstance.env.wasm.wasmPaths = '/ort-wasm/'
  }

  return ortInstance
}

// best.onnx 세션 초기화 및 캐싱 (Cloudflare Pages 25MB 단일 파일 제한 대응)
export async function getOnnxSession() {
  if (onnxSession) return onnxSession
  if (sessionLoadingPromise) return sessionLoadingPromise

  sessionLoadingPromise = (async () => {
    const ort = await getOrt()
    if (!ort) throw new Error('ONNX Runtime을 브라우저 환경에서 로드할 수 없습니다.')

    // 1. WASM 바이너리(part1 + part2)와 모델 파일(part1 + part2) 병렬 다운로드
    const fetchTasks = [
      fetch('/best.onnx.part1'),
      fetch('/best.onnx.part2'),
    ]

    const needWasmBinary = !ort.env.wasm.wasmBinary
    if (needWasmBinary) {
      fetchTasks.push(
        fetch('/ort-wasm/ort-wasm-simd-threaded.jsep.wasm.part1'),
        fetch('/ort-wasm/ort-wasm-simd-threaded.jsep.wasm.part2')
      )
    }

    const responses = await Promise.all(fetchTasks)
    const [resM1, resM2] = [responses[0], responses[1]]

    if (!resM1.ok || !resM2.ok) {
      throw new Error(
        `모델 분할 조각을 불러오지 못했습니다. (part1: ${resM1.status}, part2: ${resM2.status})`
      )
    }

    // 2. WASM 조각 병합 후 ort.env.wasm.wasmBinary에 직접 주입 (404 방지)
    if (needWasmBinary) {
      const resW1 = responses[2]
      const resW2 = responses[3]
      if (resW1.ok && resW2.ok) {
        const [wBuf1, wBuf2] = await Promise.all([resW1.arrayBuffer(), resW2.arrayBuffer()])
        const mergedWasm = new Uint8Array(wBuf1.byteLength + wBuf2.byteLength)
        mergedWasm.set(new Uint8Array(wBuf1), 0)
        mergedWasm.set(new Uint8Array(wBuf2), wBuf1.byteLength)
        ort.env.wasm.wasmBinary = mergedWasm
      }
    }

    // 3. 모델 파일 병합
    const [buf1, buf2] = await Promise.all([
      resM1.arrayBuffer(),
      resM2.arrayBuffer(),
    ])

    const mergedBuffer = new Uint8Array(buf1.byteLength + buf2.byteLength)
    mergedBuffer.set(new Uint8Array(buf1), 0)
    mergedBuffer.set(new Uint8Array(buf2), buf1.byteLength)

    // 4. ONNX 추론 세션 생성
    const session = await ort.InferenceSession.create(mergedBuffer, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    })
    onnxSession = session
    return session
  })()

  try {
    const session = await sessionLoadingPromise
    return session
  } catch (err) {
    sessionLoadingPromise = null
    throw err
  }
}

/**
 * 640x640 레터박스(Letterbox) 전처리:
 * 가로세로 비율이 깨지지 않도록 회색 여백(#727272)을 넣어 리사이즈하고,
 * 0~1 정규화 후 NCHW [1, 3, 640, 640] float32 텐서 생성
 */
export function preprocessImageTo640(img) {
  const origW = img.naturalWidth || img.videoWidth || img.width
  const origH = img.naturalHeight || img.videoHeight || img.height

  const targetSize = 640
  const canvas = document.createElement('canvas')
  canvas.width = targetSize
  canvas.height = targetSize
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  // 회색 배경 (114/255) 레터박스
  ctx.fillStyle = '#727272'
  ctx.fillRect(0, 0, targetSize, targetSize)

  // 종횡비 유지 스케일
  const scale = Math.min(targetSize / origW, targetSize / origH)
  const newW = Math.round(origW * scale)
  const newH = Math.round(origH * scale)
  const padX = Math.round((targetSize - newW) / 2)
  const padY = Math.round((targetSize - newH) / 2)

  ctx.drawImage(img, padX, padY, newW, newH)
  const imgData = ctx.getImageData(0, 0, targetSize, targetSize)
  const { data } = imgData

  // 1x3x640x640 NCHW Float32Array
  const floatData = new Float32Array(3 * targetSize * targetSize)
  const planeSize = targetSize * targetSize

  for (let i = 0; i < planeSize; i++) {
    const pi = i * 4
    floatData[i] = data[pi] / 255.0 // R
    floatData[planeSize + i] = data[pi + 1] / 255.0 // G
    floatData[planeSize * 2 + i] = data[pi + 2] / 255.0 // B
  }

  return {
    floatData,
    origW,
    origH,
    scale,
    padX,
    padY,
  }
}

// NMS (Non-Maximum Suppression): 캡 0.40, 박스 IoU 0.25 및 내포 비율(Containment) 0.50 적용
function runNms(boxes) {
  boxes.sort((a, b) => b.confidence - a.confidence)
  const selected = []
  for (let i = 0; i < boxes.length; i++) {
    const b1 = boxes[i]
    let keep = true
    for (let j = 0; j < selected.length; j++) {
      const b2 = selected[j]
      if (b1.classId !== b2.classId) continue

      const x1 = Math.max(b1.x1, b2.x1)
      const y1 = Math.max(b1.y1, b2.y1)
      const x2 = Math.min(b1.x2, b2.x2)
      const y2 = Math.min(b1.y2, b2.y2)
      const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
      const area1 = Math.max(0, b1.x2 - b1.x1) * Math.max(0, b1.y2 - b1.y1)
      const area2 = Math.max(0, b2.x2 - b2.x1) * Math.max(0, b2.y2 - b2.y1)
      const iou = inter / Math.max(1e-6, area1 + area2 - inter)

      if (b1.classId === 0) {
        // 박스 모드: IoU 0.25 이상이거나 작은 박스 면적의 50% 이상이 겹치면(Containment >= 0.5) 중복 제거
        const minArea = Math.min(area1, area2)
        const containment = inter / Math.max(1e-6, minArea)
        if (iou >= 0.25 || containment >= 0.50) {
          keep = false
          break
        }
      } else {
        // 캡 뚜껑 모드: IoU 0.40 이상 중복 제거
        if (iou >= 0.40) {
          keep = false
          break
        }
      }
    }
    if (keep) selected.push(b1)
  }
  return selected
}

/**
 * 100% 로컬 온디바이스 YOLO26 추론 실행
 * @param {HTMLImageElement|ImageBitmap} imageElement 
 * @param {number} confThreshold confidence 기준값 (기본 0.45, 트레이 모서리/구멍 오탐 제거)
 * @returns {Promise<{ boxes: Array, capCount: number, boxCount: number, circles: Array, rectBoxes: Array }>}
 */
export async function runYoloInference(imageElement, confThreshold = 0.45) {
  const ort = await getOrt()
  const session = await getOnnxSession()

  // 1. 전처리 (640x640 레터박스 NCHW)
  const { floatData, origW, origH, scale, padX, padY } = preprocessImageTo640(imageElement)
  const inputTensor = new ort.Tensor('float32', floatData, [1, 3, 640, 640])

  // 2. 온디바이스 ONNX 추론 실행
  const feeds = { [session.inputNames[0]]: inputTensor }
  const results = await session.run(feeds)
  const output = results[session.outputNames[0]]

  const dims = output.dims
  const data = output.data
  const candidates = []
  // 모드별 신뢰도(Confidence) 기준 분리:
  // - 캡 뚜껑 모드 (classId === 1): score >= 0.45 (트레이 모서리 오탐 방지)
  // - 박스 모드 (classId === 0): score >= 0.28 (쪼개진 저신뢰도 파편 박스 방지 및 본 박스 탐지)
  const capThreshold = 0.45
  const boxThreshold = 0.28

  // 출력 형식 판별 및 파싱:
  // 1) (1, 300, 6) 형태: NMS-free 헤드 ([x1, y1, x2, y2, score, class_id])
  // 2) (1, 6, 8400) 형태: 표준 YOLO ([cx, cy, w, h, score_box, score_cap])
  if (dims.length === 3 && dims[1] === 300 && dims[2] === 6) {
    const numRows = 300
    for (let i = 0; i < numRows; i++) {
      const offset = i * 6
      const x1 = data[offset]
      const y1 = data[offset + 1]
      const x2 = data[offset + 2]
      const y2 = data[offset + 3]
      const score = data[offset + 4]
      const classId = Math.round(data[offset + 5])

      const threshold = classId === 0 ? boxThreshold : capThreshold
      if (score >= threshold) {
        candidates.push({ x1, y1, x2, y2, confidence: score, classId })
      }
    }
  } else if (dims.length === 3 && dims[1] === 6 && dims[2] > 0) {
    const numAnchors = dims[2]
    for (let i = 0; i < numAnchors; i++) {
      const cx = data[0 * numAnchors + i]
      const cy = data[1 * numAnchors + i]
      const w = data[2 * numAnchors + i]
      const h = data[3 * numAnchors + i]
      const score0 = data[4 * numAnchors + i] // vial_box
      const score1 = data[5 * numAnchors + i] // vial_cap

      const classId = score0 > score1 ? 0 : 1
      const maxScore = Math.max(score0, score1)
      const threshold = classId === 0 ? boxThreshold : capThreshold

      if (maxScore >= threshold) {
        const x1 = cx - w / 2
        const y1 = cy - h / 2
        const x2 = cx + w / 2
        const y2 = cy + h / 2
        candidates.push({ x1, y1, x2, y2, confidence: maxScore, classId })
      }
    }
  }

  // 1차 바운딩 박스 NMS (캡 0.40, 박스 0.50)
  const filtered = candidates.length > 0 ? runNms(candidates) : []

  // 원본 사진 좌표계(0~1 정규화)로 역변환
  const rawCircles = []
  const rawBoxes = []

  for (let i = 0; i < filtered.length; i++) {
    const det = filtered[i]
    // 패딩과 스케일을 역계산하여 원본 이미지 픽셀 좌표 획득
    const rx1 = Math.max(0, Math.min(origW, (det.x1 - padX) / scale))
    const ry1 = Math.max(0, Math.min(origH, (det.y1 - padY) / scale))
    const rx2 = Math.max(0, Math.min(origW, (det.x2 - padX) / scale))
    const ry2 = Math.max(0, Math.min(origH, (det.y2 - padY) / scale))

    const normX1 = rx1 / origW
    const normY1 = ry1 / origH
    const normW = (rx2 - rx1) / origW
    const normH = (ry2 - ry1) / origH

    if (det.classId === 0) {
      // vial_box
      rawBoxes.push({
        x: normX1,
        y: normY1,
        w: normW,
        h: normH,
        confidence: Number(det.confidence.toFixed(3)),
        source: 'yolo',
      })
    } else if (det.classId === 1) {
      // vial_cap: 정확한 캡 중앙 위치(cx, cy) 및 반지름 계산
      const normCx = (rx1 + rx2) / (2 * origW)
      const normCy = (ry1 + ry2) / (2 * origH)
      const normR = Math.max(normW, normH) / 2
      rawCircles.push({
        x: normCx,
        y: normCy,
        r: normR,
        confidence: Number(det.confidence.toFixed(3)),
        source: 'yolo',
      })
    }
  }

  // 2차 중심점 거리 기반 정밀 중복 제거 (평균 반지름의 0.6배 이내 거리면 최고 신뢰도 1개만 유지)
  const circles = []
  if (rawCircles.length > 0) {
    // 신뢰도 높은 순 정렬
    rawCircles.sort((a, b) => b.confidence - a.confidence)
    const avgR = rawCircles.reduce((acc, c) => acc + c.r, 0) / rawCircles.length
    const minDist = Math.max(0.005, avgR * 0.60)

    for (let i = 0; i < rawCircles.length; i++) {
      const c = rawCircles[i]
      const hasDuplicate = circles.some(
        (chosen) => Math.hypot(c.x - chosen.x, c.y - chosen.y) < minDist
      )
      if (!hasDuplicate) {
        circles.push({
          ...c,
          id: `yolo-cap-${circles.length + 1}`,
        })
      }
    }
  }

  // 박스 모드: 점수가 높은 사각형부터 확정하면서
  // (1) IoU >= 0.25 이거나
  // (2) 작은 사각형 면적의 50% 이상이 겹치는 경우(Containment ratio >= 0.5)
  // 중복 및 반토막 쪼개짐 오탐으로 보고 제거
  const rectBoxes = []
  if (rawBoxes.length > 0) {
    rawBoxes.sort((a, b) => b.confidence - a.confidence)

    for (let i = 0; i < rawBoxes.length; i++) {
      const b = rawBoxes[i]
      const areaB = b.w * b.h

      const hasDuplicate = rectBoxes.some((chosen) => {
        const ix1 = Math.max(b.x, chosen.x)
        const iy1 = Math.max(b.y, chosen.y)
        const ix2 = Math.min(b.x + b.w, chosen.x + chosen.w)
        const iy2 = Math.min(b.y + b.h, chosen.y + chosen.h)
        const interW = Math.max(0, ix2 - ix1)
        const interH = Math.max(0, iy2 - iy1)
        const interArea = interW * interH
        const areaChosen = chosen.w * chosen.h

        const iou = interArea / Math.max(1e-6, areaB + areaChosen - interArea)
        const minArea = Math.min(areaB, areaChosen)
        const containment = interArea / Math.max(1e-6, minArea)

        // (1) IoU 0.25 이상 또는 (2) 작은 사각형 면적의 50% 이상 겹침
        return iou >= 0.25 || containment >= 0.50
      })

      if (!hasDuplicate) {
        rectBoxes.push({
          ...b,
          id: `yolo-box-${rectBoxes.length + 1}`,
        })
      }
    }
  }

  return {
    rawDetections: filtered,
    circles,
    boxes: rectBoxes,
    capCount: circles.length,
    boxCount: rectBoxes.length,
    origW,
    origH,
  }
}
