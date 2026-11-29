import { useEffect, useRef, useState } from 'react'
import { runYoloInference } from '../utils/yoloOnnx'

// YOLO26 온디바이스 기본 파라미터 (신뢰도 기준 0.45, 트레이 모서리 오탐 방지)
export const DEFAULT_DETECTION_PARAMS = {
  sensitivity: 45,
  minRadius: 8,
  maxRadius: 12,
}

export const DEFAULT_BOX_PARAMS = {
  sensitivity: 28,
  minSize: 40,
  maxSize: 600,
}

export const TARGET_ANALYSIS_WIDTH = 1200
const MAX_ANALYSIS_HEIGHT = 2400

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val
}

// 이미지 파일을 브라우저에서 읽어 <img> 객체로 변환합니다.
function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        const err = new Error('이미지 크기를 확인할 수 없습니다.')
        err.code = 'IMAGE_DECODE_ERROR'
        reject(err)
      } else {
        resolve(img)
      }
    }
    img.onerror = () => {
      const err = new Error('이미지 파일을 읽는 중 손상되었거나 지원하지 않는 형식입니다.')
      err.code = 'IMAGE_DECODE_ERROR'
      reject(err)
    }
    img.src = src
  })
}

// 분석 전 이미지를 브라우저 캔버스로 리사이징하여 화면 좌표계 및 픽셀 데이터를 준비합니다.
export async function prepareAnalysisImageData(previewUrl) {
  const img = await loadImageElement(previewUrl)
  const scale = TARGET_ANALYSIS_WIDTH / img.naturalWidth
  let w = TARGET_ANALYSIS_WIDTH
  let h = Math.max(16, Math.round(img.naturalHeight * scale))

  if (h > MAX_ANALYSIS_HEIGHT) {
    const hScale = MAX_ANALYSIS_HEIGHT / h
    h = MAX_ANALYSIS_HEIGHT
    w = Math.max(16, Math.round(w * hScale))
  }

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    const err = new Error('브라우저 캔버스 그래픽 엔진을 초기화할 수 없습니다.')
    err.code = 'CANVAS_INIT_ERROR'
    throw err
  }

  ctx.drawImage(img, 0, 0, w, h)
  const imageData = ctx.getImageData(0, 0, w, h)

  return {
    imageData,
    analysisWidth: w,
    analysisHeight: h,
    engine: 'yolo-onnx',
  }
}

// 캡 뚜껑 모드용 통합 분석: 100% 온디바이스 YOLO26 (best.onnx) 단독 추론 (폴백 없음)
// score >= 0.35 필터링 및 class_id === 1 (vial_cap) 마핑
export async function analyzeVialImageFile(previewUrl, params = DEFAULT_DETECTION_PARAMS) {
  const img = await loadImageElement(previewUrl)
  const confThresh = Math.max(0.15, Math.min(0.70, (params?.sensitivity || 35) / 100))

  // YOLO26 모델로 즉시 추론 실행 (에러 발생 시 그대로 throw하여 화면 상단 빨간 배너로 안내)
  const yoloResult = await runYoloInference(img, confThresh)
  const prepared = await prepareAnalysisImageData(previewUrl)

  return {
    ...prepared,
    circles: yoloResult.circles || [],
    boxes: yoloResult.boxes || [],
    rawYoloDetections: yoloResult.rawDetections || [],
    count: (yoloResult.circles || []).length,
    engine: 'yolo-onnx',
  }
}

// 박스 모드용 통합 분석: 100% 온디바이스 YOLO26 (best.onnx) 단독 추론 (폴백 없음)
// score >= 0.35 필터링 및 class_id === 0 (vial_box) 매핑
export async function analyzeBoxImageFile(previewUrl, boxParams = DEFAULT_BOX_PARAMS) {
  const img = await loadImageElement(previewUrl)
  const confThresh = Math.max(0.15, Math.min(0.70, (boxParams?.sensitivity || 35) / 100))

  const yoloResult = await runYoloInference(img, confThresh)
  const prepared = await prepareAnalysisImageData(previewUrl)

  return {
    ...prepared,
    boxes: yoloResult.boxes || [],
    circles: yoloResult.circles || [],
    rawYoloDetections: yoloResult.rawDetections || [],
    count: (yoloResult.boxes || []).length,
    engine: 'yolo-onnx',
  }
}

// 기존 호환용 도우미: 박스 개수 반환
export async function estimateBoxCountFromImageFile(previewUrl, boxParams = DEFAULT_BOX_PARAMS) {
  const res = await analyzeBoxImageFile(previewUrl, boxParams)
  return (res.boxes || []).length
}

// 갤러리 카드용 마커 오버레이 썸네일
function MarkedThumbnail({ photo, mode }) {
  const imgRef = useRef(null)
  const canvasRef = useRef(null)
  const circles = photo.circles || []
  const boxes = photo.boxes || []

  useEffect(() => {
    const imgEl = imgRef.current
    const canvas = canvasRef.current
    if (!imgEl || !canvas) return

    const drawThumbMarkers = () => {
      const rect = imgEl.getBoundingClientRect()
      const displayW = Math.max(1, Math.round(rect.width))
      const displayH = Math.max(1, Math.round(rect.height))

      canvas.width = displayW
      canvas.height = displayH

      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, displayW, displayH)

      const styles = getComputedStyle(document.documentElement)
      const capColor =
        styles.getPropertyValue('--color-success').trim() || '#059669'
      const boxColor =
        styles.getPropertyValue('--color-accent').trim() || '#305cde'
      const contrastColor =
        styles.getPropertyValue('--color-on-primary').trim() || '#ffffff'

      if (mode === 'cap' && circles.length > 0) {
        for (let i = 0; i < circles.length; i += 1) {
          const c = circles[i]
          const cx = c.x * displayW
          const cy = c.y * displayH
          // 썸네일 크기에 비례하는 마커 반지름
          const radius = Math.max(3, Math.min(6, c.r * displayW || 4))

          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.lineWidth = 2
          ctx.strokeStyle = contrastColor
          ctx.stroke()

          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.lineWidth = 1.2
          ctx.strokeStyle = capColor
          ctx.stroke()
        }
      } else if (mode === 'box' && boxes.length > 0) {
        for (let i = 0; i < boxes.length; i += 1) {
          const b = boxes[i]
          const bx = b.x * displayW
          const by = b.y * displayH
          const bw = Math.max(4, b.w * displayW)
          const bh = Math.max(4, b.h * displayH)

          ctx.lineWidth = 2
          ctx.strokeStyle = contrastColor
          ctx.strokeRect(bx, by, bw, bh)

          ctx.lineWidth = 1.2
          ctx.strokeStyle = boxColor
          ctx.strokeRect(bx, by, bw, bh)
        }
      }
    }

    drawThumbMarkers()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(drawThumbMarkers)
      observer.observe(imgEl)
      return () => observer.disconnect()
    }
  }, [photo, mode, circles, boxes])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <img
        ref={imgRef}
        src={photo.previewUrl}
        alt={photo.name}
        className="jt-product-img"
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          display: 'block',
        }}
      />
      <canvas
        ref={canvasRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
        }}
      />
    </div>
  )
}

// 업로드된 사진 목록 갤러리 카드 뷰
export function VialPhotoGallery({
  capPhotos,
  boxPhotos,
  safeVialsPerBox,
  activePhotoKey,
  onSelectPhoto,
  onSwitchPhotoMode,
  onRemovePhoto,
}) {
  if (capPhotos.length === 0 && boxPhotos.length === 0) return null

  const renderPhotoCard = (photo, idx, currentMode) => {
    const isSelected =
      activePhotoKey?.mode === currentMode && activePhotoKey?.id === photo.id
    const isCap = currentMode === 'cap'
    const boxVialTotal = (photo.count || 0) * safeVialsPerBox

    return (
      <article
        key={`${currentMode}-${photo.id}`}
        className="jt-card jt-stack-2"
        style={{
          cursor: 'pointer',
          borderColor: isSelected ? 'var(--color-border-selected)' : undefined,
          backgroundColor: isSelected ? 'var(--color-fill-selected)' : undefined,
        }}
        onClick={() => onSelectPhoto(currentMode, photo.id)}
      >
        <div
          className="jt-row"
          style={{ justifyContent: 'space-between', alignItems: 'center' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="jt-switcher" role="group" aria-label="사진 모드 전환">
            <button
              type="button"
              className="jt-switcher-item"
              aria-pressed={isCap}
              onClick={() => onSwitchPhotoMode(photo.id, currentMode, 'cap')}
            >
              캡 모드
            </button>
            <button
              type="button"
              className="jt-switcher-item"
              aria-pressed={!isCap}
              onClick={() => onSwitchPhotoMode(photo.id, currentMode, 'box')}
            >
              박스 모드
            </button>
          </div>
          <button
            type="button"
            className="jt-btn-ghost jt-btn-sm"
            aria-label={`${photo.name} 사진 삭제`}
            onClick={() => onRemovePhoto(currentMode, photo.id)}
          >
            <span className="jt-ico" aria-hidden="true">
              delete
            </span>
          </button>
        </div>

        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '130px',
            overflow: 'hidden',
            borderRadius: 'var(--r-sm)',
            backgroundColor: 'var(--color-bg-subtle)',
          }}
        >
          <MarkedThumbnail photo={photo} mode={currentMode} />
          {photo.analyzing && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(0,0,0,0.45)',
                color: '#fff',
                fontSize: 'var(--fs-xs)',
              }}
            >
              AI 분석 중…
            </div>
          )}
        </div>

        <div className="jt-stack-1">
          <div
            className="jt-row"
            style={{
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'nowrap',
              gap: 'var(--space-2)',
              minWidth: 0,
            }}
          >
            <span
              style={{
                fontSize: 'var(--fs-sm)',
                fontWeight: 600,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                minWidth: 0,
                flex: 1,
              }}
              title={photo.name}
            >
              #{idx + 1} {photo.name}
            </span>
            <span
              className="jt-badge jt-badge-pass jt-num"
              style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {isCap ? `${photo.count}개` : `${photo.count}박스`}
            </span>
          </div>
          <p
            className="jt-help"
            style={{
              margin: 0,
              fontSize: 'var(--fs-xs)',
              display: 'flex',
              justifyContent: 'space-between',
            }}
          >
            <span>{photo.sizeLabel}</span>
            {!isCap && photo.count > 0 && (
              <span className="jt-num font-semibold">
                = {boxVialTotal.toLocaleString()}개
              </span>
            )}
          </p>
        </div>
      </article>
    )
  }

  return (
    <div className="jt-stack-3">
      {capPhotos.length > 0 && (
        <div className="jt-stack-2">
          <h4
            style={{
              margin: 0,
              fontSize: 'var(--fs-sm)',
              color: 'var(--color-text-secondary)',
            }}
          >
            캡 뚜껑 사진 ({capPhotos.length}장)
          </h4>
          <div
            className="jt-grid-cards"
            style={{ '--jt-grid-min': '14rem' }}
          >
            {capPhotos.map((p, idx) => renderPhotoCard(p, idx, 'cap'))}
          </div>
        </div>
      )}

      {boxPhotos.length > 0 && (
        <div className="jt-stack-2">
          <h4
            style={{
              margin: 0,
              fontSize: 'var(--fs-sm)',
              color: 'var(--color-text-secondary)',
            }}
          >
            박스 사진 ({boxPhotos.length}장)
          </h4>
          <div
            className="jt-grid-cards"
            style={{ '--jt-grid-min': '14rem' }}
          >
            {boxPhotos.map((p, idx) => renderPhotoCard(p, idx, 'box'))}
          </div>
        </div>
      )}
    </div>
  )
}

// 메인 뷰어 컴포넌트: 확대 확인 및 마커 수동 추가/제외 (슬라이더 삭제 완료)
export default function VialCountInspector({
  capPhotos,
  boxPhotos = [],
  activePhotoKey,
  onSelectPhoto,
  onSwitchPhotoMode,
  onToggleCircleAtPoint,
  onToggleBoxAtPoint,
  safeVialsPerBox = 50,
}) {
  const [showMarkers, setShowMarkers] = useState(true)
  const overlayCanvasRef = useRef(null)
  const imgRef = useRef(null)

  const allEntries = [
    ...capPhotos.map((p, idx) => ({ mode: 'cap', photo: p, index: idx })),
    ...boxPhotos.map((p, idx) => ({ mode: 'box', photo: p, index: idx })),
  ]

  const matchedEntry =
    allEntries.find(
      (entry) =>
        entry.mode === activePhotoKey?.mode &&
        entry.photo.id === activePhotoKey?.id
    ) ||
    allEntries[0] ||
    null

  const activeMode = matchedEntry?.mode || 'cap'
  const activePhoto = matchedEntry?.photo || null
  const activeIndex = matchedEntry?.index ?? 0
  const isCapMode = activeMode === 'cap'

  const circles = activePhoto?.circles || []
  const boxes = activePhoto?.boxes || []
  const activeCount = isCapMode ? circles.length : boxes.length

  useEffect(() => {
    const canvas = overlayCanvasRef.current
    const imgEl = imgRef.current
    if (!canvas || !imgEl || !activePhoto) return

    const drawOverlay = () => {
      const rect = imgEl.getBoundingClientRect()
      const displayW = Math.max(1, Math.round(rect.width))
      const displayH = Math.max(1, Math.round(rect.height))

      canvas.width = displayW
      canvas.height = displayH

      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, displayW, displayH)

      const styles = getComputedStyle(document.documentElement)
      const capColor =
        styles.getPropertyValue('--color-success').trim() || '#059669'
      const boxColor =
        styles.getPropertyValue('--color-accent').trim() || '#305cde'
      const contrastRingColor =
        styles.getPropertyValue('--color-on-primary').trim() || '#ffffff'
      const badgeFillColor =
        styles.getPropertyValue('--color-primary').trim() || '#1f2937'
      const badgeTextColor =
        styles.getPropertyValue('--color-on-primary').trim() || '#ffffff'
      const fontFamily =
        styles.getPropertyValue('--font-num').trim() || 'sans-serif'

      if (!showMarkers) return

      if (isCapMode && circles.length > 0) {
        // 인접한 캡을 가리지 않도록 마커와 번호 뱃지 크기를 슬림하게 조정 (반지름 약 8~11px)
        for (let i = 0; i < circles.length; i += 1) {
          const c = circles[i]
          const cx = c.x * displayW
          const cy = c.y * displayH
          // 캡 크기에 비례하되 8~11px 범위로 컴팩트하게 제한
          const rawRadius = c.r ? c.r * displayW * 0.75 : 9
          const radius = Math.max(8, Math.min(11, Math.round(rawRadius)))

          // 1. 흰색 대비 외곽선 (2px)
          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.lineWidth = 2
          ctx.strokeStyle = contrastRingColor
          ctx.stroke()

          // 2. 초록색 동그라미 링 (1.4px)
          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.lineWidth = 1.4
          ctx.strokeStyle = capColor
          ctx.stroke()

          // 3. 중앙 슬림 숫자 번호 뱃지
          const labelRadius = Math.max(5.5, Math.min(7.5, radius * 0.72))
          ctx.beginPath()
          ctx.arc(cx, cy, labelRadius, 0, Math.PI * 2)
          ctx.fillStyle = badgeFillColor
          ctx.fill()

          ctx.font = `700 ${Math.round(labelRadius * 1.15)}px ${fontFamily}`
          ctx.fillStyle = badgeTextColor
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(String(i + 1), cx, cy)
        }
      } else if (!isCapMode && boxes.length > 0) {
        for (let i = 0; i < boxes.length; i += 1) {
          const b = boxes[i]
          const bx = b.x * displayW
          const by = b.y * displayH
          const bw = Math.max(12, b.w * displayW)
          const bh = Math.max(12, b.h * displayH)

          ctx.lineWidth = 4
          ctx.strokeStyle = contrastRingColor
          ctx.strokeRect(bx, by, bw, bh)

          ctx.lineWidth = 2.2
          ctx.strokeStyle = boxColor
          ctx.strokeRect(bx, by, bw, bh)

          const labelRadius = 10
          const lx = Math.min(displayW - labelRadius - 2, bx + labelRadius + 4)
          const ly = Math.min(displayH - labelRadius - 2, by + labelRadius + 4)

          ctx.beginPath()
          ctx.arc(lx, ly, labelRadius, 0, Math.PI * 2)
          ctx.fillStyle = badgeFillColor
          ctx.fill()

          ctx.font = `700 ${Math.round(labelRadius)}px ${fontFamily}`
          ctx.fillStyle = badgeTextColor
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(String(i + 1), lx, ly)
        }
      }
    }

    drawOverlay()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(drawOverlay)
      observer.observe(imgEl)
      return () => observer.disconnect()
    }

    window.addEventListener('resize', drawOverlay)
    return () => window.removeEventListener('resize', drawOverlay)
  }, [activePhoto, isCapMode, circles, boxes, showMarkers])

  if (!activePhoto) return null

  // 캔버스 클릭 시: 마커를 누르면 제외, 빈 곳을 누르면 마커 추가 (수동 보정)
  function handleCanvasClick(e) {
    const canvas = overlayCanvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const nx = clamp((e.clientX - rect.left) / rect.width, 0, 1)
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1)

    if (isCapMode) {
      if (onToggleCircleAtPoint && activePhoto?.id) {
        onToggleCircleAtPoint(activePhoto.id, nx, ny)
      }
    } else {
      if (onToggleBoxAtPoint && activePhoto?.id) {
        onToggleBoxAtPoint(activePhoto.id, nx, ny)
      }
    }
  }

  return (
    <section
      className="jt-card jt-stack-4"
      aria-label="검출 위치 확대 확인 및 수동 보정"
    >
      <div
        className="jt-row"
        style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
      >
        <div className="jt-stack-2">
          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <span className="jt-ico" aria-hidden="true">
              {isCapMode ? 'center_focus_strong' : 'select_all'}
            </span>
            <h3 style={{ margin: 0, fontSize: 'var(--fs-lg)', fontWeight: 700 }}>
              {isCapMode
                ? '캡 뚜껑 모드 확대 확인'
                : '박스 모드 확대 확인'}
            </h3>
            <span className="jt-badge jt-badge-pass jt-num">
              {isCapMode
                ? `캡 #${activeIndex + 1} · ${circles.length}개 검출됨`
                : `박스 #${activeIndex + 1} · 박스 ${boxes.length}개 × ${safeVialsPerBox} = ${(
                    boxes.length * safeVialsPerBox
                  ).toLocaleString()}개`}
            </span>
          </div>
          <p className="jt-help" style={{ margin: 0 }}>
            {isCapMode
              ? `대상 파일: ${activePhoto.name} · 동그라미를 누르면 제외되고, 빈 바이알 위를 누르면 마커가 추가됩니다.`
              : `대상 파일: ${activePhoto.name} · 사각형 테두리를 누르면 제외되고, 빈 박스 위를 누르면 사각형 마커가 추가됩니다.`}
          </p>
        </div>

        <label className="jt-switch">
          <input
            type="checkbox"
            role="switch"
            checked={showMarkers}
            onChange={(e) => setShowMarkers(e.target.checked)}
          />
          <span className="jt-switch-track" aria-hidden="true" />
          마커 표시
        </label>
      </div>

      {/* 사진 전환 + 모드 전환 */}
      <div
        className="jt-row"
        style={{
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 'var(--space-2)',
        }}
      >
        {allEntries.length > 1 && (
          <div
            className="jt-switcher"
            role="group"
            aria-label="확대 사진 전환"
          >
            {allEntries.map((entry) => (
              <button
                key={`${entry.mode}-${entry.photo.id}`}
                type="button"
                className="jt-switcher-item jt-num"
                aria-pressed={
                  entry.mode === activeMode &&
                  entry.photo.id === activePhoto.id
                }
                onClick={() => onSelectPhoto(entry.mode, entry.photo.id)}
              >
                {entry.mode === 'cap'
                  ? `캡 #${entry.index + 1} (${entry.photo.count}개)`
                  : `박스 #${entry.index + 1} (${entry.photo.count}박스)`}
              </button>
            ))}
          </div>
        )}

        {onSwitchPhotoMode && (
          <div
            className="jt-switcher"
            role="group"
            aria-label="현재 사진 모드 전환"
          >
            <button
              type="button"
              className="jt-switcher-item"
              aria-pressed={isCapMode}
              onClick={() =>
                onSwitchPhotoMode(activePhoto.id, activeMode, 'cap')
              }
            >
              캡 뚜껑 모드
            </button>
            <button
              type="button"
              className="jt-switcher-item"
              aria-pressed={!isCapMode}
              onClick={() =>
                onSwitchPhotoMode(activePhoto.id, activeMode, 'box')
              }
            >
              박스 모드
            </button>
          </div>
        )}
      </div>

      <div
        style={{
          position: 'relative',
          width: '100%',
          overflow: 'hidden',
          borderRadius: 'var(--r-md)',
        }}
      >
        <img
          ref={imgRef}
          src={activePhoto.previewUrl}
          alt={`검출 결과 확대: ${activePhoto.name}`}
          className="jt-product-img"
        />
        {/* 안내 배너 */}
        <div
          style={{
            position: 'absolute',
            bottom: 'var(--space-2)',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 'var(--z-raised)',
            background: 'rgba(0,0,0,0.65)',
            color: '#fff',
            borderRadius: 'var(--r-sm)',
            padding: 'var(--space-1) var(--space-3)',
            fontSize: 'var(--fs-xs)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ color: 'var(--color-success)', marginRight: 4 }}>●</span>
          {isCapMode
            ? 'YOLO26 자동 탐지 완료 · 마커를 누르면 제외되고 빈 곳을 누르면 추가됩니다'
            : 'YOLO26 자동 탐지 완료 · 사각형을 누르면 제외되고 빈 곳을 누르면 추가됩니다'}
        </div>

        <canvas
          ref={overlayCanvasRef}
          onClick={handleCanvasClick}
          aria-label="검출 마커 오버레이 (클릭 시 마커 추가 및 제외)"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            zIndex: 'var(--z-raised)',
            cursor: 'crosshair',
          }}
        />
      </div>

      {activeCount === 0 && !activePhoto.analyzing && (
        <div className="jt-note jt-note-warning" role="status">
          <strong>
            {isCapMode ? '검출된 캡 뚜껑이 없습니다.' : '검출된 박스가 없습니다.'}
          </strong>{' '}
          사진 위를 직접 눌러 마커를 추가할 수 있습니다.
        </div>
      )}
    </section>
  )
}
