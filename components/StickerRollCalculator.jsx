import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

// localStorage 저장 키 (기존 키 유지로 이전 저장 데이터와 하위 호환)
const STORAGE_PRESETS_KEY = 'jt-sticker-roll-presets'
const STORAGE_HISTORY_KEY = 'jt-sticker-roll-history'

// 계산 모드 상수
const CALC_MODE_RATIO = 'ratio' // 기준 매수 비율 계산
const CALC_MODE_DIM = 'dimension' // 치수·두께 직접 계산

const DEFAULT_THICKNESS = 0.15

// 최초 접속 시 바로 테스트할 수 있는 기본 규격 프리셋 (두 모드 모두 기본 제공)
const DEFAULT_PRESETS = [
  {
    id: 'preset-3inch-2000',
    mode: CALC_MODE_RATIO,
    name: '표준 3인치 지관 롤 (2,000매)',
    totalCount: 2000,
    coreDiameter: 76,
    outerDiameter: 180,
  },
  {
    id: 'preset-1inch-1000',
    mode: CALC_MODE_RATIO,
    name: '소형 1인치 지관 롤 (1,000매)',
    totalCount: 1000,
    coreDiameter: 25.4,
    outerDiameter: 110,
  },
  {
    id: 'preset-dim-3inch-50x3',
    mode: CALC_MODE_DIM,
    name: '3인치 지관 · 가로 50mm 라벨',
    coreDiameter: 76,
    labelWidth: 50,
    labelGap: 3,
    thickness: DEFAULT_THICKNESS,
  },
]

// 캔버스 내부 작업 해상도 상한 (고해상도 사진에서도 부드러운 드래그 성능 유지)
const MAX_CANVAS_WIDTH = 1200

// 파일 크기를 읽기 쉬운 MB/KB 단위로 변환합니다.
function formatFileSize(bytes) {
  if (!bytes) return '0 KB'
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

// 모드 코드를 한글 라벨로 변환합니다.
function getModeLabel(mode) {
  return mode === CALC_MODE_DIM ? '치수·두께 직접 계산' : '기준 매수 비율 계산'
}

// 기존 저장 데이터에 mode 필드가 없을 경우 비율 계산 모드로 안전하게 정규화합니다.
function normalizePreset(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.mode === CALC_MODE_DIM) {
    return {
      ...raw,
      mode: CALC_MODE_DIM,
      coreDiameter: Number(raw.coreDiameter) || 0,
      labelWidth: Number(raw.labelWidth) || 0,
      labelGap: Number(raw.labelGap) || 0,
      thickness: Number(raw.thickness) || DEFAULT_THICKNESS,
    }
  }
  return {
    ...raw,
    mode: CALC_MODE_RATIO,
    totalCount: Number(raw.totalCount) || 0,
    coreDiameter: Number(raw.coreDiameter) || 0,
    outerDiameter: Number(raw.outerDiameter) || 0,
  }
}

// JT UX Writing 원칙(https://ds.janytree.app/develop/ux-writing):
// 사과 표현 없이 무엇이 잘못됐는지와 해결 방법을 명확하게 안내하는 저장 오류 문구 생성기
function buildStorageErrorMessage(err, targetLabel = '규격 프리셋') {
  if (err?.code === 'CORRUPTED_STORAGE') {
    return `브라우저에 저장된 ${targetLabel} 형식이 올바르지 않아 불러오지 못했습니다. 새 규격을 다시 추가하거나 목록을 초기화해 주세요.`
  }
  if (err?.name === 'QuotaExceededError' || err?.code === 22 || err?.code === 1014) {
    return `브라우저 저장 공간이 가득 차서 ${targetLabel}을(를) 저장하지 못했습니다. 이전 측정 내역을 비우거나 브라우저 저장 공간을 확보한 뒤 다시 시도해 주세요.`
  }
  if (err?.name === 'SecurityError') {
    return `브라우저 설정에서 기기 내 데이터 저장이 차단되어 ${targetLabel}을(를) 저장하지 못했습니다. 시크릿(비공개) 모드를 해제하거나 사이트 데이터 저장 권한을 허용한 뒤 다시 시도해 주세요.`
  }
  return `${targetLabel}을(를) 저장하지 못했습니다(원인: ${
    err?.message || '알 수 없는 저장소 오류'
  }). 페이지를 새로고침한 뒤 다시 시도해 주세요.`
}

// CSS 디자인 토큰의 실제 색상값을 읽어와 Canvas 선 색상에 적용합니다.
// (리터럴 #hex / rgb() 사용 금지 규칙을 지키면서 다크/라이트 테마에 자동 대응하기 위함)
function readThemeColor(tokenName, fallbackKeyword) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fallbackKeyword
  }
  const value = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue(tokenName)
    .trim()
  return value || fallbackKeyword
}

// [모드 1: 기준 매수 비율 계산]
// 새롤비율 = 새 롤 외경 / 지관 내경
// 남은 매수 = 새 롤 총 매수 * ((현재비율^2 - 1) / (새롤비율^2 - 1))
function calculateRatioMode(inputs, currentRatio) {
  const totalCount = Number(inputs.totalCount)
  const coreDiameter = Number(inputs.coreDiameter)
  const outerDiameter = Number(inputs.outerDiameter)

  if (!Number.isFinite(totalCount) || totalCount < 1) {
    return {
      valid: false,
      reason: '새 롤 기준 총 매수를 1 이상의 숫자로 입력해 주세요.',
      remainingCount: 0,
      remainingPercent: 0,
      isOverMax: false,
    }
  }
  if (!Number.isFinite(coreDiameter) || coreDiameter <= 0) {
    return {
      valid: false,
      reason: '지관 내경(mm)을 0보다 큰 숫자로 입력해 주세요.',
      remainingCount: 0,
      remainingPercent: 0,
      isOverMax: false,
    }
  }
  if (!Number.isFinite(outerDiameter) || outerDiameter <= coreDiameter) {
    return {
      valid: false,
      reason: '새 롤 외경(mm)은 지관 내경(mm)보다 큰 숫자로 입력해 주세요.',
      remainingCount: 0,
      remainingPercent: 0,
      isOverMax: false,
    }
  }
  if (!Number.isFinite(currentRatio) || currentRatio <= 1) {
    return {
      valid: false,
      reason: '파란 실선 원(롤 바깥 테두리)은 빨간 점선 원(지관 구멍)보다 커야 계산할 수 있습니다.',
      remainingCount: 0,
      remainingPercent: 0,
      isOverMax: false,
    }
  }

  const rNew = outerDiameter / coreDiameter
  const denominator = rNew * rNew - 1
  const numerator = currentRatio * currentRatio - 1
  const ratio = numerator / denominator

  return {
    valid: true,
    reason: '',
    remainingCount: Math.max(0, Math.round(totalCount * ratio)),
    remainingPercent: Math.max(0, Number((ratio * 100).toFixed(1))),
    isOverMax: ratio > 1,
  }
}

// [모드 2: 치수·두께 직접 계산]
// 현재외경 = 지관 내경 * 현재비율
// 총길이(mm) = (π * (현재외경^2 - 지관 내경^2)) / (4 * 1겹 두께)
// 남은 매수 = 총길이 / (가로길이 + 가로 간격)
function calculateDimensionMode(inputs, currentRatio) {
  const coreDiameter = Number(inputs.coreDiameter)
  const labelWidth = Number(inputs.labelWidth)
  const labelGap = Number(inputs.labelGap)
  const thickness = Number(inputs.thickness)

  if (!Number.isFinite(coreDiameter) || coreDiameter <= 0) {
    return {
      valid: false,
      reason: '지관 내경(mm)을 0보다 큰 숫자로 입력해 주세요.',
      remainingCount: 0,
      totalLengthMeters: 0,
      currentOuterDiameter: 0,
    }
  }
  if (!Number.isFinite(labelWidth) || labelWidth <= 0) {
    return {
      valid: false,
      reason: '스티커 1매 가로길이(mm)를 0보다 큰 숫자로 입력해 주세요.',
      remainingCount: 0,
      totalLengthMeters: 0,
      currentOuterDiameter: 0,
    }
  }
  if (!Number.isFinite(labelGap) || labelGap < 0) {
    return {
      valid: false,
      reason: '스티커 간 가로 간격(mm)은 0 이상의 숫자로 입력해 주세요.',
      remainingCount: 0,
      totalLengthMeters: 0,
      currentOuterDiameter: 0,
    }
  }
  if (!Number.isFinite(thickness) || thickness <= 0) {
    return {
      valid: false,
      reason: '라벨 1겹 두께(mm)를 0보다 큰 숫자로 입력해 주세요.',
      remainingCount: 0,
      totalLengthMeters: 0,
      currentOuterDiameter: 0,
    }
  }

  const currentOuterDiameter = coreDiameter * currentRatio

  if (!Number.isFinite(currentRatio) || currentRatio <= 1) {
    return {
      valid: false,
      reason: '파란 실선 원(롤 바깥 테두리)은 빨간 점선 원(지관 구멍)보다 커야 계산할 수 있습니다.',
      remainingCount: 0,
      totalLengthMeters: 0,
      currentOuterDiameter,
    }
  }

  const totalLengthMm =
    (Math.PI * (currentOuterDiameter * currentOuterDiameter - coreDiameter * coreDiameter)) /
    (4 * thickness)
  const pitchMm = labelWidth + labelGap
  const remainingCount = Math.max(0, Math.round(totalLengthMm / pitchMm))
  const totalLengthMeters = Math.max(0, Number((totalLengthMm / 1000).toFixed(2)))

  return {
    valid: true,
    reason: '',
    remainingCount,
    totalLengthMeters,
    currentOuterDiameter,
  }
}

// CSV 셀 문자열을 쉼표/줄바꿈/따옴표 안전 형식으로 감쌉니다.
function escapeCsvCell(value) {
  const str = String(value ?? '')
  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export default function StickerRollCalculator() {
  // 1. 계산 모드 전환 상태 ('ratio': 기준 매수 비율 계산 | 'dimension': 치수·두께 직접 계산)
  const [calcMode, setCalcMode] = useState(CALC_MODE_RATIO)

  // 2. 규격 프리셋 목록 및 선택된 프리셋 ID (두 모드 공통 localStorage 저장)
  const [presets, setPresets] = useState(DEFAULT_PRESETS)
  const [selectedPresetId, setSelectedPresetId] = useState(DEFAULT_PRESETS[0].id)
  const [storageError, setStorageError] = useState('')

  // 3. 모드별 입력 폼 상태
  const [ratioForm, setRatioForm] = useState({
    name: DEFAULT_PRESETS[0].name,
    totalCount: String(DEFAULT_PRESETS[0].totalCount),
    coreDiameter: String(DEFAULT_PRESETS[0].coreDiameter),
    outerDiameter: String(DEFAULT_PRESETS[0].outerDiameter),
  })
  const [dimForm, setDimForm] = useState({
    name: DEFAULT_PRESETS[2].name,
    coreDiameter: String(DEFAULT_PRESETS[2].coreDiameter),
    labelWidth: String(DEFAULT_PRESETS[2].labelWidth),
    labelGap: String(DEFAULT_PRESETS[2].labelGap),
    thickness: String(DEFAULT_PRESETS[2].thickness),
  })

  // 4. [치수·두께 직접 계산] 내부: 1겹 두께 자동 역산 도우미 상태
  const [showThicknessHelper, setShowThicknessHelper] = useState(false)
  const [sampleOuterDiameter, setSampleOuterDiameter] = useState('')
  const [sampleActualCount, setSampleActualCount] = useState('')
  const [thicknessHelperNote, setThicknessHelperNote] = useState('')

  // 5. 공통 사진 업로드 정보 및 동심원 상태
  const [imageInfo, setImageInfo] = useState(null)
  const [isDragOverFile, setIsDragOverFile] = useState(false)
  const [center, setCenter] = useState({ x: 300, y: 300 })
  const [innerRadius, setInnerRadius] = useState(60)
  const [outerRadius, setOuterRadius] = useState(160)
  const [maxRadius, setMaxRadius] = useState(400)
  const [isDraggingCircle, setIsDraggingCircle] = useState(false)

  // 6. 측정 내역 누적 목록
  const [history, setHistory] = useState([])

  // 7. 인앱 모달 및 토스트 알림 상태 (브라우저 alert/confirm 사용 금지)
  const [modalState, setModalState] = useState({
    open: false,
    title: '',
    message: '',
    confirmLabel: '확인',
    cancelLabel: '',
    danger: false,
    onConfirm: null,
  })
  const [toastMessage, setToastMessage] = useState('')

  const fileInputRef = useRef(null)
  const cameraInputRef = useRef(null)
  const canvasRef = useRef(null)
  const loadedImageRef = useRef(null)
  const objectUrlRef = useRef('')
  const dragOffsetRef = useRef({ dx: 0, dy: 0 })
  const toastTimerRef = useRef(null)
  const modalConfirmBtnRef = useRef(null)
  const lastFocusedRef = useRef(null)

  // 마운트 시 localStorage에서 규격 프리셋과 누적 측정 내역을 불러옵니다.
  useEffect(() => {
    try {
      const rawPresets = window.localStorage.getItem(STORAGE_PRESETS_KEY)
      if (rawPresets !== null) {
        const parsed = JSON.parse(rawPresets)
        if (!Array.isArray(parsed)) {
          const err = new Error('프리셋 배열 형식 손상')
          err.code = 'CORRUPTED_STORAGE'
          throw err
        }
        const normalized = parsed.map(normalizePreset).filter(Boolean)
        setPresets(normalized)

        const firstRatio = normalized.find((p) => p.mode === CALC_MODE_RATIO)
        const firstDim = normalized.find((p) => p.mode === CALC_MODE_DIM)
        if (firstRatio) {
          setSelectedPresetId(firstRatio.id)
          setRatioForm({
            name: firstRatio.name || '',
            totalCount: String(firstRatio.totalCount ?? ''),
            coreDiameter: String(firstRatio.coreDiameter ?? ''),
            outerDiameter: String(firstRatio.outerDiameter ?? ''),
          })
        }
        if (firstDim) {
          setDimForm({
            name: firstDim.name || '',
            coreDiameter: String(firstDim.coreDiameter ?? ''),
            labelWidth: String(firstDim.labelWidth ?? ''),
            labelGap: String(firstDim.labelGap ?? ''),
            thickness: String(firstDim.thickness ?? DEFAULT_THICKNESS),
          })
        }
      }
    } catch (err) {
      setStorageError(buildStorageErrorMessage(err, '규격 프리셋'))
    }

    try {
      const rawHistory = window.localStorage.getItem(STORAGE_HISTORY_KEY)
      if (rawHistory !== null) {
        const parsedHistory = JSON.parse(rawHistory)
        if (!Array.isArray(parsedHistory)) {
          const err = new Error('측정 내역 배열 형식 손상')
          err.code = 'CORRUPTED_STORAGE'
          throw err
        }
        setHistory(parsedHistory)
      }
    } catch (err) {
      setStorageError((prev) => prev || buildStorageErrorMessage(err, '측정 내역'))
    }
  }, [])

  // 언마운트 시 임시 이미지 URL과 타이머를 정리합니다.
  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = ''
      }
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

  // 인앱 모달 키보드 Escape 닫기 및 포커스 관리
  useEffect(() => {
    if (!modalState.open) return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        closeModal()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    const focusTimer = setTimeout(() => {
      modalConfirmBtnRef.current?.focus()
    }, 0)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      clearTimeout(focusTimer)
    }
  }, [modalState.open])

  function openModal({
    title,
    message,
    confirmLabel = '확인',
    cancelLabel = '',
    danger = false,
    onConfirm = null,
  }) {
    if (typeof document !== 'undefined') {
      lastFocusedRef.current = document.activeElement
    }
    setModalState({
      open: true,
      title,
      message,
      confirmLabel,
      cancelLabel,
      danger,
      onConfirm,
    })
  }

  function closeModal() {
    setModalState((prev) => ({ ...prev, open: false, onConfirm: null }))
    setTimeout(() => {
      if (lastFocusedRef.current && typeof lastFocusedRef.current.focus === 'function') {
        lastFocusedRef.current.focus()
      }
    }, 0)
  }

  function showToast(msg) {
    setToastMessage(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => {
      setToastMessage('')
    }, 3500)
  }

  // 규격 프리셋 목록을 state와 localStorage에 동시에 안전하게 저장합니다.
  function persistPresets(nextPresets, nextSelectedId) {
    setStorageError('')
    try {
      window.localStorage.setItem(STORAGE_PRESETS_KEY, JSON.stringify(nextPresets))
      setPresets(nextPresets)
      if (nextSelectedId !== undefined) {
        setSelectedPresetId(nextSelectedId)
      }
      return true
    } catch (err) {
      const msg = buildStorageErrorMessage(err, '규격 프리셋')
      setStorageError(msg)
      openModal({
        title: '규격 프리셋을 저장하지 못했습니다',
        message: msg,
      })
      return false
    }
  }

  // 측정 내역 목록을 state와 localStorage에 동시에 안전하게 저장합니다.
  function persistHistory(nextHistory) {
    setStorageError('')
    try {
      window.localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(nextHistory))
      setHistory(nextHistory)
      return true
    } catch (err) {
      const msg = buildStorageErrorMessage(err, '측정 내역')
      setStorageError(msg)
      openModal({
        title: '측정 내역을 저장하지 못했습니다',
        message: msg,
      })
      return false
    }
  }

  // 프리셋의 값을 현재 모드 입력칸에 채웁니다.
  function applyPresetToForm(preset) {
    if (!preset) return
    setSelectedPresetId(preset.id)
    if (preset.mode === CALC_MODE_DIM) {
      setDimForm({
        name: preset.name || '',
        coreDiameter: String(preset.coreDiameter ?? ''),
        labelWidth: String(preset.labelWidth ?? ''),
        labelGap: String(preset.labelGap ?? ''),
        thickness: String(preset.thickness ?? DEFAULT_THICKNESS),
      })
    } else {
      setRatioForm({
        name: preset.name || '',
        totalCount: String(preset.totalCount ?? ''),
        coreDiameter: String(preset.coreDiameter ?? ''),
        outerDiameter: String(preset.outerDiameter ?? ''),
      })
    }
  }

  // 현재 계산 모드에 해당하는 프리셋 목록
  const modePresets = useMemo(
    () => presets.filter((p) => p.mode === calcMode),
    [presets, calcMode]
  )

  const selectedPreset = useMemo(
    () => modePresets.find((p) => p.id === selectedPresetId) || null,
    [modePresets, selectedPresetId]
  )

  // 계산 모드 전환 시 해당 모드의 첫 번째 프리셋을 선택 상태로 맞춥니다.
  function handleSwitchCalcMode(nextMode) {
    if (nextMode === calcMode) return
    setCalcMode(nextMode)
    const firstMatch = presets.find((p) => p.mode === nextMode)
    if (firstMatch) {
      applyPresetToForm(firstMatch)
    } else {
      setSelectedPresetId('')
    }
  }

  // 공통 비율: 현재비율 = 파란 원 반지름 / 빨간 원 반지름
  const currentRatio = useMemo(() => {
    if (!Number.isFinite(innerRadius) || innerRadius <= 0 || !Number.isFinite(outerRadius)) {
      return 0
    }
    return outerRadius / innerRadius
  }, [innerRadius, outerRadius])

  // 두 모드별 실시간 계산 결과
  const ratioCalc = useMemo(
    () => calculateRatioMode(ratioForm, currentRatio),
    [ratioForm, currentRatio]
  )
  const dimCalc = useMemo(
    () => calculateDimensionMode(dimForm, currentRatio),
    [dimForm, currentRatio]
  )

  const activeCalc = calcMode === CALC_MODE_RATIO ? ratioCalc : dimCalc

  // Canvas에 업로드된 사진과 빨간 점선 원(지관), 파란 실선 원(외경)을 그립니다.
  const drawGuideCanvas = useCallback(() => {
    const canvas = canvasRef.current
    const img = loadedImageRef.current
    if (!canvas || !img || !imageInfo) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    if (canvas.width !== imageInfo.width || canvas.height !== imageInfo.height) {
      canvas.width = imageInfo.width
      canvas.height = imageInfo.height
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

    // 디자인 토큰에서 선 색상을 읽어옵니다 (다크 모드에서도 동일한 의미 토큰 사용)
    const errorColor = readThemeColor('--color-error', 'crimson')
    const accentColor = readThemeColor('--color-accent', 'royalblue')
    const strokeScale = Math.max(2.5, canvas.width * 0.0035)

    // 1) 빨간 점선 원 (지관 구멍 테두리)
    ctx.save()
    ctx.strokeStyle = errorColor
    ctx.lineWidth = strokeScale
    ctx.setLineDash([Math.round(strokeScale * 3.5), Math.round(strokeScale * 2.5)])
    ctx.beginPath()
    ctx.arc(center.x, center.y, Math.max(1, innerRadius), 0, Math.PI * 2)
    ctx.stroke()

    // 중심 위치를 쉽게 맞출 수 있도록 작은 십자선(+) 마커 표시
    const crossSize = Math.max(10, Math.round(strokeScale * 4))
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(center.x - crossSize, center.y)
    ctx.lineTo(center.x + crossSize, center.y)
    ctx.moveTo(center.x, center.y - crossSize)
    ctx.lineTo(center.x, center.y + crossSize)
    ctx.stroke()
    ctx.restore()

    // 2) 파란 실선 원 (롤 바깥 테두리)
    ctx.save()
    ctx.strokeStyle = accentColor
    ctx.lineWidth = strokeScale
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.arc(center.x, center.y, Math.max(1, outerRadius), 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }, [imageInfo, center, innerRadius, outerRadius])

  useEffect(() => {
    drawGuideCanvas()
  }, [drawGuideCanvas])

  // 다크/라이트 테마가 바뀔 때도 캔버스 선 색상을 즉시 다시 그립니다.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || !imageInfo) return undefined
    const observer = new MutationObserver(() => {
      drawGuideCanvas()
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [drawGuideCanvas, imageInfo])

  // 사진 파일 선택 / 카메라 촬영 / 드롭 공통 처리
  function handleLoadImageFile(file) {
    if (!file) return
    if (!file.type.startsWith('image/') || file.size === 0) {
      openModal({
        title: '이미지 파일을 읽을 수 없습니다',
        message: `"${file.name}" 파일은 이미지 형식이 아니거나 비어 있습니다. JPG 또는 PNG 사진을 선택해 주세요.`,
      })
      return
    }

    const nextUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
      }
      objectUrlRef.current = nextUrl
      loadedImageRef.current = img

      const scale = img.naturalWidth > MAX_CANVAS_WIDTH ? MAX_CANVAS_WIDTH / img.naturalWidth : 1
      const canvasWidth = Math.max(200, Math.round(img.naturalWidth * scale))
      const canvasHeight = Math.max(200, Math.round(img.naturalHeight * scale))
      const minSide = Math.min(canvasWidth, canvasHeight)
      const nextMaxRadius = Math.max(60, Math.round(Math.max(canvasWidth, canvasHeight) * 0.65))

      setImageInfo({
        name: file.name || '카메라 촬영 사진',
        sizeLabel: formatFileSize(file.size),
        width: canvasWidth,
        height: canvasHeight,
      })
      setCenter({
        x: Math.round(canvasWidth / 2),
        y: Math.round(canvasHeight / 2),
      })
      setMaxRadius(nextMaxRadius)
      setInnerRadius(Math.max(12, Math.round(minSide * 0.14)))
      setOuterRadius(Math.max(24, Math.round(minSide * 0.36)))
    }
    img.onerror = () => {
      URL.revokeObjectURL(nextUrl)
      openModal({
        title: '사진을 불러오지 못했습니다',
        message: `"${file.name}" 사진을 화면에 그리는 중 문제가 발생했습니다. 다른 사진 파일로 다시 시도해 주세요.`,
      })
    }
    img.src = nextUrl
  }

  function handleFileInputChange(event) {
    const file = event.target.files?.[0]
    if (file) {
      handleLoadImageFile(file)
    }
    event.target.value = ''
  }

  function handleDropImage(event) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragOverFile(false)
    const file = event.dataTransfer?.files?.[0]
    if (file) {
      handleLoadImageFile(file)
    }
  }

  // Canvas 위 포인터 좌표를 실제 캔버스 픽셀 좌표로 변환합니다.
  function getCanvasCoordinates(event) {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const scaleX = canvas.width / rect.width
    const scaleY = canvas.height / rect.height
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    }
  }

  // 드래그로 동심원 중심 이동 시작
  function handleCanvasPointerDown(event) {
    if (!imageInfo) return
    const pos = getCanvasCoordinates(event)
    if (!pos) return

    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch (e) {
      // 일부 브라우저 환경 예외 무시
    }

    dragOffsetRef.current = {
      dx: pos.x - center.x,
      dy: pos.y - center.y,
    }
    setIsDraggingCircle(true)
  }

  // 드래그 중 중심 좌표 실시간 이동
  function handleCanvasPointerMove(event) {
    if (!isDraggingCircle || !imageInfo) return
    const pos = getCanvasCoordinates(event)
    if (!pos) return

    const nextX = Math.max(0, Math.min(imageInfo.width, Math.round(pos.x - dragOffsetRef.current.dx)))
    const nextY = Math.max(0, Math.min(imageInfo.height, Math.round(pos.y - dragOffsetRef.current.dy)))
    setCenter({ x: nextX, y: nextY })
  }

  function handleCanvasPointerUp(event) {
    if (!isDraggingCircle) return
    setIsDraggingCircle(false)
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch (e) {
      // 포인터 캡처 해제 예외 무시
    }
  }

  // [두께 자동 계산] 도우미: 현재 Canvas 비율로 계산한 외경을 샘플 롤 외경 칸에 채우기
  function handleFillSampleFromPhoto() {
    const coreDiameter = Number(dimForm.coreDiameter)
    if (!Number.isFinite(coreDiameter) || coreDiameter <= 0) {
      openModal({
        title: '지관 내경을 먼저 입력해 주세요',
        message: '지관 내경(mm)을 0보다 큰 숫자로 입력해야 현재 사진 비율로 외경을 계산할 수 있습니다.',
      })
      return
    }
    if (!imageInfo || !Number.isFinite(currentRatio) || currentRatio <= 1) {
      openModal({
        title: '사진의 동심원 가이드를 먼저 맞춰 주세요',
        message: '롤 단면 사진을 올리고 파란 원이 빨간 원보다 크도록 조절한 뒤 다시 눌러 주세요.',
      })
      return
    }
    const estimatedOuter = Number((coreDiameter * currentRatio).toFixed(2))
    setSampleOuterDiameter(String(estimatedOuter))
    setThicknessHelperNote(`현재 사진 비율(×${currentRatio.toFixed(2)})로 샘플 외경 ${estimatedOuter}mm를 채웠습니다.`)
  }

  // [두께 자동 계산] 도우미: 1겹 두께 역산 후 입력칸에 자동 적용
  // 샘플총길이 = 샘플 매수 * (가로길이 + 가로 간격)
  // 1겹 두께 = (π * (샘플 외경^2 - 지관 내경^2)) / (4 * 샘플총길이)
  function handleApplyCalculatedThickness() {
    const coreDiameter = Number(dimForm.coreDiameter)
    const labelWidth = Number(dimForm.labelWidth)
    const labelGap = Number(dimForm.labelGap)
    const sampleOuter = Number(sampleOuterDiameter)
    const sampleCount = Number(sampleActualCount)

    if (!Number.isFinite(coreDiameter) || coreDiameter <= 0) {
      openModal({
        title: '지관 내경을 확인해 주세요',
        message: '상단의 지관 내경(mm)을 0보다 큰 숫자로 입력해 주세요.',
      })
      return
    }
    if (!Number.isFinite(labelWidth) || labelWidth <= 0) {
      openModal({
        title: '스티커 1매 가로길이를 확인해 주세요',
        message: '상단의 스티커 1매 가로길이(mm)를 0보다 큰 숫자로 입력해 주세요.',
      })
      return
    }
    if (!Number.isFinite(labelGap) || labelGap < 0) {
      openModal({
        title: '스티커 간 가로 간격을 확인해 주세요',
        message: '상단의 스티커 간 가로 간격(mm)은 0 이상의 숫자로 입력해 주세요.',
      })
      return
    }
    if (!Number.isFinite(sampleOuter) || sampleOuter <= coreDiameter) {
      openModal({
        title: '샘플 롤 외경을 확인해 주세요',
        message: '샘플 롤 외경(mm)은 지관 내경(mm)보다 큰 숫자로 입력해 주세요.',
      })
      return
    }
    if (!Number.isFinite(sampleCount) || sampleCount < 1) {
      openModal({
        title: '샘플 롤 실제 매수를 확인해 주세요',
        message: '샘플 롤에 감긴 실제 매수를 1 이상의 숫자로 입력해 주세요.',
      })
      return
    }

    const sampleTotalLengthMm = sampleCount * (labelWidth + labelGap)
    const calculatedThickness =
      (Math.PI * (sampleOuter * sampleOuter - coreDiameter * coreDiameter)) /
      (4 * sampleTotalLengthMm)
    const roundedThickness = calculatedThickness.toFixed(4)

    setDimForm((prev) => ({ ...prev, thickness: roundedThickness }))
    setThicknessHelperNote(`역산된 1겹 두께 ${roundedThickness} mm를 입력칸에 적용했습니다.`)
    showToast(`1겹 두께 ${roundedThickness} mm를 적용했습니다.`)
  }

  // 현재 모드의 입력값을 프리셋으로 저장 (같은 규격명이 있으면 덮어쓰기 여부 확인)
  function handleSaveCurrentPreset() {
    if (calcMode === CALC_MODE_RATIO) {
      const trimmedName = ratioForm.name.trim()
      const totalCount = Number(ratioForm.totalCount)
      const coreDiameter = Number(ratioForm.coreDiameter)
      const outerDiameter = Number(ratioForm.outerDiameter)

      if (!trimmedName) {
        openModal({
          title: '규격명을 입력해 주세요',
          message: '저장할 규격명(예: 50x30mm 유광 라벨)을 입력한 뒤 다시 눌러 주세요.',
        })
        return
      }
      if (!Number.isFinite(totalCount) || totalCount < 1) {
        openModal({
          title: '새 롤 기준 총 매수를 확인해 주세요',
          message: '새 롤 기준 총 매수는 1 이상의 숫자로 입력해 주세요.',
        })
        return
      }
      if (!Number.isFinite(coreDiameter) || coreDiameter <= 0) {
        openModal({
          title: '지관 내경을 확인해 주세요',
          message: '지관 내경(mm)은 0보다 큰 숫자로 입력해 주세요.',
        })
        return
      }
      if (!Number.isFinite(outerDiameter) || outerDiameter <= coreDiameter) {
        openModal({
          title: '새 롤 외경을 확인해 주세요',
          message: '새 롤 외경(mm)은 지관 내경(mm)보다 큰 숫자로 입력해 주세요.',
        })
        return
      }

      const newPreset = {
        id: `preset-${Date.now()}`,
        mode: CALC_MODE_RATIO,
        name: trimmedName,
        totalCount: Math.round(totalCount),
        coreDiameter,
        outerDiameter,
      }
      saveOrOverwritePreset(newPreset)
    } else {
      const trimmedName = dimForm.name.trim()
      const coreDiameter = Number(dimForm.coreDiameter)
      const labelWidth = Number(dimForm.labelWidth)
      const labelGap = Number(dimForm.labelGap)
      const thickness = Number(dimForm.thickness)

      if (!trimmedName) {
        openModal({
          title: '규격명을 입력해 주세요',
          message: '저장할 규격명(예: 3인치 지관 50mm 라벨)을 입력한 뒤 다시 눌러 주세요.',
        })
        return
      }
      if (!Number.isFinite(coreDiameter) || coreDiameter <= 0) {
        openModal({
          title: '지관 내경을 확인해 주세요',
          message: '지관 내경(mm)은 0보다 큰 숫자로 입력해 주세요.',
        })
        return
      }
      if (!Number.isFinite(labelWidth) || labelWidth <= 0) {
        openModal({
          title: '스티커 1매 가로길이를 확인해 주세요',
          message: '스티커 1매 가로길이(mm)는 0보다 큰 숫자로 입력해 주세요.',
        })
        return
      }
      if (!Number.isFinite(labelGap) || labelGap < 0) {
        openModal({
          title: '스티커 간 가로 간격을 확인해 주세요',
          message: '스티커 간 가로 간격(mm)은 0 이상의 숫자로 입력해 주세요.',
        })
        return
      }
      if (!Number.isFinite(thickness) || thickness <= 0) {
        openModal({
          title: '라벨 1겹 두께를 확인해 주세요',
          message: '라벨 1겹 두께(mm)는 0보다 큰 숫자로 입력해 주세요.',
        })
        return
      }

      const newPreset = {
        id: `preset-${Date.now()}`,
        mode: CALC_MODE_DIM,
        name: trimmedName,
        coreDiameter,
        labelWidth,
        labelGap,
        thickness: Number(thickness.toFixed(4)),
      }
      saveOrOverwritePreset(newPreset)
    }
  }

  function saveOrOverwritePreset(newPreset) {
    const duplicate = presets.find(
      (p) => p.mode === newPreset.mode && p.name === newPreset.name
    )
    if (duplicate) {
      openModal({
        title: '같은 이름의 규격이 이미 있습니다',
        message: `"${newPreset.name}" 규격을 현재 입력한 값으로 덮어쓸까요?`,
        confirmLabel: '덮어쓰기',
        cancelLabel: '취소',
        onConfirm: () => {
          const nextPresets = presets.map((p) =>
            p.id === duplicate.id ? { ...newPreset, id: duplicate.id } : p
          )
          const saved = persistPresets(nextPresets, duplicate.id)
          closeModal()
          if (saved) {
            showToast(`"${newPreset.name}" 규격을 업데이트했습니다.`)
          }
        },
      })
      return
    }

    const saved = persistPresets([newPreset, ...presets], newPreset.id)
    if (saved) {
      showToast(`"${newPreset.name}" 규격을 저장했습니다.`)
    }
  }

  // 선택한 규격 프리셋 삭제 확인 모달
  function handleRequestDeletePreset() {
    if (!selectedPreset) return
    openModal({
      title: '선택한 규격 프리셋을 삭제할까요?',
      message: `"${selectedPreset.name}" 규격이 목록에서 삭제되며, 이 작업은 되돌릴 수 없습니다.`,
      confirmLabel: '삭제하기',
      cancelLabel: '취소',
      danger: true,
      onConfirm: () => {
        const nextPresets = presets.filter((p) => p.id !== selectedPreset.id)
        const nextInMode = nextPresets.find((p) => p.mode === calcMode)
        const ok = persistPresets(nextPresets, nextInMode?.id || '')
        closeModal()
        if (ok) {
          if (nextInMode) applyPresetToForm(nextInMode)
          showToast('선택한 규격 프리셋을 삭제했습니다.')
        }
      },
    })
  }

  // 기본 프리셋 복원
  function handleRestoreDefaultPresets() {
    const merged = [...presets]
    DEFAULT_PRESETS.forEach((def) => {
      if (!merged.some((p) => p.id === def.id || (p.mode === def.mode && p.name === def.name))) {
        merged.push(def)
      }
    })
    const firstInMode = merged.find((p) => p.mode === calcMode)
    const ok = persistPresets(merged, firstInMode?.id || '')
    if (ok) {
      if (firstInMode) applyPresetToForm(firstInMode)
      showToast('기본 규격 프리셋을 불러왔습니다.')
    }
  }

  // 현재 계산 결과를 측정 내역 목록에 누적 추가
  function handleAddToHistory() {
    if (!imageInfo) {
      openModal({
        title: '사진을 먼저 올려 주세요',
        message: '스티커 롤 단면 사진을 촬영하거나 업로드한 뒤 동심원 가이드를 맞춰 주세요.',
      })
      return
    }
    if (!activeCalc.valid) {
      openModal({
        title: '계산 조건을 확인해 주세요',
        message: activeCalc.reason,
      })
      return
    }

    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
      now.getHours()
    )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`

    const activeName =
      (calcMode === CALC_MODE_RATIO ? ratioForm.name : dimForm.name).trim() || '이름 없는 규격'

    const entry = {
      id: `roll-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      measuredAt: timestamp,
      mode: calcMode,
      modeLabel: getModeLabel(calcMode),
      presetName: activeName,
      fileName: imageInfo.name,
      currentRatio: Number(currentRatio.toFixed(3)),
      innerRadius,
      outerRadius,
      remainingCount: activeCalc.remainingCount,
      remainingPercent: calcMode === CALC_MODE_RATIO ? ratioCalc.remainingPercent : null,
      totalLengthMeters: calcMode === CALC_MODE_DIM ? dimCalc.totalLengthMeters : null,
    }

    const saved = persistHistory([entry, ...history])
    if (saved) {
      showToast('측정 내역에 추가했습니다.')
    }
  }

  // 측정 내역 개별 삭제
  function handleDeleteHistoryItem(itemId) {
    const next = history.filter((item) => item.id !== itemId)
    persistHistory(next)
  }

  // 측정 내역 전체 비우기
  function handleRequestClearHistory() {
    if (history.length === 0) return
    openModal({
      title: '누적된 측정 내역을 모두 비울까요?',
      message: `기록된 ${history.length}건의 스티커 롤 측정 내역이 모두 삭제됩니다.`,
      confirmLabel: '모두 비우기',
      cancelLabel: '취소',
      danger: true,
      onConfirm: () => {
        const ok = persistHistory([])
        closeModal()
        if (ok) {
          showToast('측정 내역을 모두 비웠습니다.')
        }
      },
    })
  }

  // 누적 측정 내역을 CSV 파일로 다운로드 (UTF-8 BOM 포함으로 Excel 한글 호환)
  function handleDownloadCsv() {
    if (history.length === 0) {
      openModal({
        title: '다운로드할 측정 내역이 없습니다',
        message: '먼저 사진 위 가이드를 맞춘 뒤 [측정 내역에 추가] 버튼을 눌러 내역을 쌓아 주세요.',
      })
      return
    }

    const headers = [
      '측정 시각',
      '규격명',
      '계산 모드',
      '계산된 매수(매)',
      '보조 수치',
      '파일명',
      '현재비율(외경/내경)',
    ]

    const rows = history.map((item) => {
      const modeText = item.modeLabel || getModeLabel(item.mode)
      let extraText = '—'
      if (item.mode === CALC_MODE_DIM && item.totalLengthMeters != null) {
        extraText = `추정 총 길이 ${item.totalLengthMeters}m`
      } else if (item.remainingPercent != null) {
        extraText = `잔량 ${item.remainingPercent}%`
      }
      return [
        item.measuredAt,
        item.presetName,
        modeText,
        item.remainingCount,
        extraText,
        item.fileName || '',
        item.currentRatio ?? (item.innerRadius ? Number((item.outerRadius / item.innerRadius).toFixed(3)) : ''),
      ]
    })

    const csvBody = [headers, ...rows]
      .map((row) => row.map(escapeCsvCell).join(','))
      .join('\r\n')

    const blob = new Blob(['\uFEFF' + csvBody], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const fileName = `스티커_롤_측정_내역_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
      now.getDate()
    )}_${pad(now.getHours())}${pad(now.getMinutes())}.csv`

    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    showToast('CSV 파일을 다운로드했습니다.')
  }

  return (
    <>
      {/* 숨겨진 사진 업로드 / 카메라 촬영 input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="jt-sr-only"
        onChange={handleFileInputChange}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="jt-sr-only"
        onChange={handleFileInputChange}
      />

      {/* 1. 계산 모드 전환 토글 + 실시간 계산 결과 요약 카드 */}
      <section className="jt-card jt-stack-4" aria-label="스티커 롤 계산 모드 및 결과">
        {/* 상단 계산 모드 전환 토글 (2가지 모드) */}
        <div
          className="jt-switcher"
          role="group"
          aria-label="스티커 롤 계산 방식 선택"
          style={{ width: '100%' }}
        >
          <button
            type="button"
            className="jt-switcher-item"
            aria-pressed={calcMode === CALC_MODE_RATIO}
            onClick={() => handleSwitchCalcMode(CALC_MODE_RATIO)}
            style={{ flex: 1, justifyContent: 'center' }}
          >
            <span className="jt-ico jt-ico-sm" aria-hidden="true">
              percent
            </span>
            기준 매수 비율 계산
          </button>
          <button
            type="button"
            className="jt-switcher-item"
            aria-pressed={calcMode === CALC_MODE_DIM}
            onClick={() => handleSwitchCalcMode(CALC_MODE_DIM)}
            style={{ flex: 1, justifyContent: 'center' }}
          >
            <span className="jt-ico jt-ico-sm" aria-hidden="true">
              straighten
            </span>
            치수·두께 직접 계산
          </button>
        </div>

        {/* 실시간 계산 결과 크게 표시 */}
        <div
          className="jt-row"
          style={{
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 'var(--space-4)',
            flexWrap: 'wrap',
          }}
        >
          <div className="jt-stat">
            <span className="jt-stat-label">
              {`예상 남은 매수 · ${getModeLabel(calcMode)}`}
            </span>
            <div className="jt-stat-value jt-display-sm jt-num">
              {activeCalc.valid ? activeCalc.remainingCount.toLocaleString() : '—'}
              <span className="jt-stat-unit">매</span>
            </div>
          </div>

          <div className="jt-stack-2" style={{ alignItems: 'flex-end', gap: 'var(--space-2)' }}>
            <span className="jt-stat-label">
              {calcMode === CALC_MODE_RATIO ? '남은 잔량 비율' : '추정 총 길이'}
            </span>
            <div className="jt-row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {calcMode === CALC_MODE_RATIO ? (
                <span
                  className={`jt-badge jt-num ${
                    !ratioCalc.valid || ratioCalc.isOverMax
                      ? 'jt-badge-hold'
                      : 'jt-badge-pass'
                  }`}
                >
                  {ratioCalc.valid
                    ? ratioCalc.isOverMax
                      ? `100% 초과 (${ratioCalc.remainingPercent}%)`
                      : `잔량 ${ratioCalc.remainingPercent}%`
                    : '계산 대기'}
                </span>
              ) : (
                <span
                  className={`jt-badge jt-num ${
                    dimCalc.valid ? 'jt-badge-pass' : 'jt-badge-hold'
                  }`}
                >
                  {dimCalc.valid
                    ? `약 ${dimCalc.totalLengthMeters.toLocaleString()} m`
                    : '계산 대기'}
                </span>
              )}
              <span className="jt-tag jt-num">
                {`현재비율 ×${currentRatio > 0 ? currentRatio.toFixed(2) : '0.00'}`}
              </span>
            </div>
          </div>
        </div>

        {/* 계산 안내 또는 경고 문구 (색만으로 판단하지 않도록 텍스트 병기) */}
        {!activeCalc.valid && (
          <div className="jt-note jt-note-warning" role="status">
            {activeCalc.reason}
          </div>
        )}
        {calcMode === CALC_MODE_RATIO && ratioCalc.valid && ratioCalc.isOverMax && (
          <div className="jt-note jt-note-warning" role="status">
            파란 원/빨간 원 반지름 비율이 새 롤 규격(외경/내경)보다 큽니다. 원 크기를 실제 롤 테두리에 맞게 다시 조절해 주세요.
          </div>
        )}

        {storageError && (
          <div className="jt-note jt-note-error" role="alert">
            {storageError}
          </div>
        )}
      </section>

      {/* 2. 규격 입력 및 프리셋 저장·선택·삭제 카드 (localStorage 자동 저장) */}
      <section className="jt-card jt-stack-3" aria-label="스티커 롤 규격 프리셋 및 치수 입력">
        <div className="jt-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <span className="jt-ico" aria-hidden="true">
              tune
            </span>
            <h2 style={{ margin: 0, fontSize: 'var(--fs-base)', fontWeight: 700 }}>
              {`규격 입력 및 프리셋 (${getModeLabel(calcMode)})`}
            </h2>
          </div>

          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="jt-btn jt-btn-sm"
              onClick={handleSaveCurrentPreset}
            >
              <span className="jt-ico jt-ico-sm" aria-hidden="true">
                save
              </span>
              현재값 프리셋 저장
            </button>
            <button
              type="button"
              className="jt-btn-ghost jt-btn-sm"
              onClick={handleRequestDeletePreset}
              disabled={!selectedPreset}
            >
              <span className="jt-ico jt-ico-sm" aria-hidden="true">
                delete
              </span>
              선택 삭제
            </button>
          </div>
        </div>

        {/* 저장된 프리셋 선택 드롭다운 */}
        {modePresets.length === 0 ? (
          <div className="jt-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
            <span className="jt-help" style={{ margin: 0 }}>
              이 모드에 저장된 프리셋이 없습니다. 아래 값을 입력해 [현재값 프리셋 저장]을 눌러 보세요.
            </span>
            <button
              type="button"
              className="jt-btn-ghost jt-btn-sm"
              onClick={handleRestoreDefaultPresets}
            >
              기본 규격 불러오기
            </button>
          </div>
        ) : (
          <div className="jt-stack-1">
            <label htmlFor="sticker-preset-select" className="jt-label">
              저장된 규격 불러오기 (기기 내 자동 저장)
            </label>
            <select
              id="sticker-preset-select"
              className="jt-select"
              value={selectedPresetId}
              onChange={(e) => {
                const found = modePresets.find((p) => p.id === e.target.value)
                if (found) applyPresetToForm(found)
              }}
            >
              {modePresets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.mode === CALC_MODE_DIM
                    ? `${preset.name} — 지관 ${preset.coreDiameter}mm / 가로 ${preset.labelWidth}mm / 간격 ${preset.labelGap}mm / 두께 ${preset.thickness}mm`
                    : `${preset.name} — 새 롤 ${preset.totalCount.toLocaleString()}매 / 지관 ${preset.coreDiameter}mm / 외경 ${preset.outerDiameter}mm`}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 모드 1 입력칸: 기준 매수 비율 계산 */}
        {calcMode === CALC_MODE_RATIO ? (
          <div className="jt-stack-3">
            <div className="jt-stack-1">
              <label htmlFor="ratio-preset-name" className="jt-label">
                규격명
              </label>
              <input
                id="ratio-preset-name"
                type="text"
                className="jt-input"
                placeholder="예: 50x30mm 유광 라벨 (3인치)"
                value={ratioForm.name}
                onChange={(e) => setRatioForm((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>

            <div className="jt-grid-cards" style={{ '--jt-grid-min': '10rem' }}>
              <div className="jt-stack-1">
                <label htmlFor="ratio-total-count" className="jt-label">
                  새 롤 기준 총 매수 (매)
                </label>
                <input
                  id="ratio-total-count"
                  type="number"
                  min="1"
                  step="1"
                  className="jt-input jt-num"
                  value={ratioForm.totalCount}
                  onChange={(e) => setRatioForm((prev) => ({ ...prev, totalCount: e.target.value }))}
                />
              </div>

              <div className="jt-stack-1">
                <label htmlFor="ratio-core-diameter" className="jt-label">
                  지관 내경 (mm)
                </label>
                <input
                  id="ratio-core-diameter"
                  type="number"
                  min="0.1"
                  step="0.1"
                  className="jt-input jt-num"
                  value={ratioForm.coreDiameter}
                  onChange={(e) => setRatioForm((prev) => ({ ...prev, coreDiameter: e.target.value }))}
                />
              </div>

              <div className="jt-stack-1">
                <label htmlFor="ratio-outer-diameter" className="jt-label">
                  새 롤 외경 (mm)
                </label>
                <input
                  id="ratio-outer-diameter"
                  type="number"
                  min="0.1"
                  step="0.1"
                  className="jt-input jt-num"
                  value={ratioForm.outerDiameter}
                  onChange={(e) => setRatioForm((prev) => ({ ...prev, outerDiameter: e.target.value }))}
                />
              </div>
            </div>
          </div>
        ) : (
          /* 모드 2 입력칸: 치수·두께 직접 계산 + 1겹 두께 자동 역산 도우미 */
          <div className="jt-stack-3">
            <div className="jt-stack-1">
              <label htmlFor="dim-preset-name" className="jt-label">
                규격명
              </label>
              <input
                id="dim-preset-name"
                type="text"
                className="jt-input"
                placeholder="예: 3인치 지관 · 가로 50mm 라벨"
                value={dimForm.name}
                onChange={(e) => setDimForm((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>

            <div className="jt-grid-cards" style={{ '--jt-grid-min': '10rem' }}>
              <div className="jt-stack-1">
                <label htmlFor="dim-core-diameter" className="jt-label">
                  지관 내경 (mm)
                </label>
                <input
                  id="dim-core-diameter"
                  type="number"
                  min="0.1"
                  step="0.1"
                  className="jt-input jt-num"
                  value={dimForm.coreDiameter}
                  onChange={(e) => setDimForm((prev) => ({ ...prev, coreDiameter: e.target.value }))}
                />
              </div>

              <div className="jt-stack-1">
                <label htmlFor="dim-label-width" className="jt-label">
                  스티커 1매 가로길이 (mm)
                </label>
                <input
                  id="dim-label-width"
                  type="number"
                  min="0.1"
                  step="0.1"
                  className="jt-input jt-num"
                  value={dimForm.labelWidth}
                  onChange={(e) => setDimForm((prev) => ({ ...prev, labelWidth: e.target.value }))}
                />
              </div>

              <div className="jt-stack-1">
                <label htmlFor="dim-label-gap" className="jt-label">
                  스티커 간 가로 간격 (mm)
                </label>
                <input
                  id="dim-label-gap"
                  type="number"
                  min="0"
                  step="0.1"
                  className="jt-input jt-num"
                  value={dimForm.labelGap}
                  onChange={(e) => setDimForm((prev) => ({ ...prev, labelGap: e.target.value }))}
                />
              </div>
            </div>

            {/* 라벨 1겹 두께 입력 + [두께 자동 계산] 토글 버튼 */}
            <div className="jt-stack-1">
              <label htmlFor="dim-thickness" className="jt-label">
                라벨 1겹 두께 (mm, 기본값 0.15 · 소수점 4자리)
              </label>
              <div className="jt-row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <input
                  id="dim-thickness"
                  type="number"
                  min="0.0001"
                  step="0.0001"
                  className="jt-input jt-num"
                  value={dimForm.thickness}
                  onChange={(e) => setDimForm((prev) => ({ ...prev, thickness: e.target.value }))}
                  style={{ flex: 1, minWidth: '8rem' }}
                />
                <button
                  type="button"
                  className="jt-btn-ghost jt-btn-sm"
                  aria-expanded={showThicknessHelper}
                  onClick={() => setShowThicknessHelper((prev) => !prev)}
                >
                  <span className="jt-ico jt-ico-sm" aria-hidden="true">
                    {showThicknessHelper ? 'expand_less' : 'calculate'}
                  </span>
                  두께 자동 계산
                </button>
              </div>
            </div>

            {/* 접혀 있던 1겹 두께 자동 역산 도우미 패널 */}
            {showThicknessHelper && (
              <div
                className="jt-stack-3"
                style={{
                  backgroundColor: 'var(--color-bg-layout)',
                  padding: 'var(--space-4)',
                  borderRadius: 'var(--r-md)',
                  borderWidth: 'thin',
                  borderStyle: 'solid',
                  borderColor: 'var(--color-border)',
                }}
              >
                <div className="jt-stack-1">
                  <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
                    <span className="jt-ico jt-ico-sm" aria-hidden="true">
                      science
                    </span>
                    <strong style={{ fontSize: 'var(--fs-sm)' }}>
                      1겹 두께 자동 역산 도우미
                    </strong>
                  </div>
                  <p className="jt-help" style={{ margin: 0, fontSize: 'var(--fs-xs)' }}>
                    위에서 입력한 지관 내경·가로길이·가로 간격과 샘플 롤 정보로 1겹 두께를 소수점 4자리까지 역산합니다.
                  </p>
                </div>

                <div className="jt-grid-cards" style={{ '--jt-grid-min': '12rem' }}>
                  <div className="jt-stack-1">
                    <label htmlFor="helper-sample-outer" className="jt-label">
                      샘플 롤 외경 (mm)
                    </label>
                    <div className="jt-row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                      <input
                        id="helper-sample-outer"
                        type="number"
                        min="0.1"
                        step="0.1"
                        className="jt-input jt-num"
                        placeholder="예: 180"
                        value={sampleOuterDiameter}
                        onChange={(e) => setSampleOuterDiameter(e.target.value)}
                        style={{ flex: 1, minWidth: '6rem' }}
                      />
                      <button
                        type="button"
                        className="jt-btn-ghost jt-btn-sm"
                        onClick={handleFillSampleFromPhoto}
                      >
                        현재 사진 비율로 채우기
                      </button>
                    </div>
                  </div>

                  <div className="jt-stack-1">
                    <label htmlFor="helper-sample-count" className="jt-label">
                      샘플 롤에 감긴 실제 매수 (매)
                    </label>
                    <input
                      id="helper-sample-count"
                      type="number"
                      min="1"
                      step="1"
                      className="jt-input jt-num"
                      placeholder="예: 1000"
                      value={sampleActualCount}
                      onChange={(e) => setSampleActualCount(e.target.value)}
                    />
                  </div>
                </div>

                <div className="jt-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                  <span className="jt-help" style={{ margin: 0, fontSize: 'var(--fs-xs)' }}>
                    {thicknessHelperNote || '두 값을 입력한 뒤 [계산 및 적용]을 눌러 주세요.'}
                  </span>
                  <button
                    type="button"
                    className="jt-btn jt-btn-sm"
                    onClick={handleApplyCalculatedThickness}
                  >
                    계산 및 적용
                  </button>
                </div>
              </div>
            )}

            {/* 현재 추정 외경 안내 */}
            {dimCalc.valid && (
              <dl className="jt-desc" style={{ margin: 0 }}>
                <dt>현재 추정 롤 외경</dt>
                <dd className="jt-num">{`${dimCalc.currentOuterDiameter.toFixed(1)} mm`}</dd>
                <dt>추정 총 길이</dt>
                <dd className="jt-num">{`${dimCalc.totalLengthMeters.toLocaleString()} m`}</dd>
              </dl>
            )}
          </div>
        )}
      </section>

      {/* 3. 공통 사진 업로드/카메라 촬영 및 동심원 가이드 Canvas + 하단 슬라이더 2개 */}
      <section
        className="jt-card jt-stack-4"
        aria-label="스티커 롤 단면 사진 및 동심원 가이드"
        onDragEnter={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setIsDragOverFile(true)
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!isDragOverFile) setIsDragOverFile(true)
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!e.currentTarget.contains(e.relatedTarget)) {
            setIsDragOverFile(false)
          }
        }}
        onDrop={handleDropImage}
        style={{
          borderColor: isDragOverFile ? 'var(--color-accent)' : undefined,
          backgroundColor: isDragOverFile ? 'var(--color-accent-bg)' : undefined,
        }}
      >
        <div className="jt-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <div className="jt-stack-1">
            <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
              <span className="jt-ico" aria-hidden="true">
                adjust
              </span>
              <h2 style={{ margin: 0, fontSize: 'var(--fs-base)', fontWeight: 700 }}>
                동심원 가이드 맞추기 (두 모드 공통)
              </h2>
            </div>
            <p className="jt-help" style={{ margin: 0, fontSize: 'var(--fs-xs)' }}>
              사진 위를 드래그해 원의 중심을 지관 구멍 가운데에 맞춘 뒤, 아래 슬라이더로 두 원의 반지름을 세밀하게 조절하세요.
            </p>
          </div>

          <div className="jt-row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="jt-btn-ghost jt-btn-sm"
              onClick={() => cameraInputRef.current?.click()}
            >
              <span className="jt-ico jt-ico-sm" aria-hidden="true">
                photo_camera
              </span>
              카메라 촬영
            </button>
            <button
              type="button"
              className="jt-btn jt-btn-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <span className="jt-ico jt-ico-sm" aria-hidden="true">
                add_photo_alternate
              </span>
              {imageInfo ? '다른 사진 올리기' : '사진 업로드'}
            </button>
          </div>
        </div>

        {/* 색만으로 구분하지 않도록 점선/실선 + 글자 범례 병기 */}
        <div className="jt-row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <span className="jt-badge jt-badge-fail">빨간 점선 원: 지관 구멍 테두리</span>
          <span className="jt-badge jt-badge-info">파란 실선 원: 롤 바깥 테두리</span>
          <span className="jt-tag jt-num">
            {`현재비율 = ${currentRatio > 0 ? currentRatio.toFixed(3) : '0.000'}`}
          </span>
          {imageInfo && (
            <span className="jt-tag jt-num">
              {`${imageInfo.name} (${imageInfo.sizeLabel})`}
            </span>
          )}
        </div>

        {!imageInfo ? (
          <div
            className="jt-empty"
            style={{
              padding: 'var(--space-8) var(--space-4)',
              backgroundColor: 'var(--color-bg-layout)',
              borderRadius: 'var(--r-md)',
            }}
          >
            <span className="jt-ico jt-ico-lg" aria-hidden="true">
              donut_large
            </span>
            <p className="jt-empty-title" style={{ fontSize: 'var(--fs-sm)' }}>
              올려진 스티커 롤 사진이 없습니다
            </p>
            <p className="jt-empty-desc" style={{ fontSize: 'var(--fs-xs)', margin: 0 }}>
              [카메라 촬영] 또는 [사진 업로드] 버튼을 누르거나 사진을 이곳으로 끌어다 놓으세요.
            </p>
          </div>
        ) : (
          <div className="jt-stack-4">
            {/* 동심원 드래그 Canvas */}
            <div
              style={{
                borderRadius: 'var(--r-md)',
                overflow: 'hidden',
                borderWidth: 'thin',
                borderStyle: 'solid',
                borderColor: 'var(--color-border)',
                backgroundColor: 'var(--color-bg-layout)',
              }}
            >
              <canvas
                ref={canvasRef}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                style={{
                  display: 'block',
                  width: '100%',
                  height: 'auto',
                  touchAction: 'none',
                  cursor: isDraggingCircle ? 'grabbing' : 'grab',
                }}
                aria-label="스티커 롤 동심원 가이드 캔버스. 드래그하여 원 중심을 이동할 수 있습니다."
              />
            </div>

            {/* 하단 슬라이더 2개: 빨간 점선 원(지관) + 파란 실선 원(롤 바깥 테두리) */}
            <div className="jt-grid-cards" style={{ '--jt-grid-min': '15rem' }}>
              <div
                className="jt-stack-2"
                style={{
                  backgroundColor: 'var(--color-bg-layout)',
                  padding: 'var(--space-3)',
                  borderRadius: 'var(--r-md)',
                }}
              >
                <div className="jt-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <label htmlFor="inner-radius-slider" className="jt-label" style={{ margin: 0 }}>
                    빨간 점선 원 반지름 (지관 구멍)
                  </label>
                  <span className="jt-badge jt-badge-fail jt-num">{`${innerRadius} px`}</span>
                </div>
                <div className="jt-row" style={{ gap: 'var(--space-2)', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="jt-stepper-btn"
                    onClick={() => setInnerRadius((v) => Math.max(5, v - 1))}
                    aria-label="지관 반지름 1 줄이기"
                  >
                    −
                  </button>
                  <input
                    id="inner-radius-slider"
                    type="range"
                    min="5"
                    max={maxRadius}
                    value={innerRadius}
                    onChange={(e) => setInnerRadius(Number(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="jt-stepper-btn"
                    onClick={() => setInnerRadius((v) => Math.min(maxRadius, v + 1))}
                    aria-label="지관 반지름 1 늘리기"
                  >
                    +
                  </button>
                </div>
              </div>

              <div
                className="jt-stack-2"
                style={{
                  backgroundColor: 'var(--color-bg-layout)',
                  padding: 'var(--space-3)',
                  borderRadius: 'var(--r-md)',
                }}
              >
                <div className="jt-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <label htmlFor="outer-radius-slider" className="jt-label" style={{ margin: 0 }}>
                    파란 실선 원 반지름 (롤 바깥 테두리)
                  </label>
                  <span className="jt-badge jt-badge-info jt-num">{`${outerRadius} px`}</span>
                </div>
                <div className="jt-row" style={{ gap: 'var(--space-2)', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="jt-stepper-btn"
                    onClick={() => setOuterRadius((v) => Math.max(10, v - 1))}
                    aria-label="롤 외경 반지름 1 줄이기"
                  >
                    −
                  </button>
                  <input
                    id="outer-radius-slider"
                    type="range"
                    min="10"
                    max={maxRadius}
                    value={outerRadius}
                    onChange={(e) => setOuterRadius(Number(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="jt-stepper-btn"
                    onClick={() => setOuterRadius((v) => Math.min(maxRadius, v + 1))}
                    aria-label="롤 외경 반지름 1 늘리기"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            {/* 측정 내역에 추가 액션 버튼 */}
            <button
              type="button"
              className="jt-btn jt-btn-lg"
              onClick={handleAddToHistory}
              disabled={!activeCalc.valid}
              style={{ width: '100%' }}
            >
              <span className="jt-ico" aria-hidden="true">
                playlist_add
              </span>
              {activeCalc.valid
                ? calcMode === CALC_MODE_RATIO
                  ? `현재 결과(${ratioCalc.remainingCount.toLocaleString()}매 / 잔량 ${ratioCalc.remainingPercent}%) 측정 내역에 추가`
                  : `현재 결과(${dimCalc.remainingCount.toLocaleString()}매 / 약 ${dimCalc.totalLengthMeters}m) 측정 내역에 추가`
                : '동심원 반지름과 입력값을 확인하면 내역에 추가할 수 있습니다'}
            </button>
          </div>
        )}
      </section>

      {/* 4. 측정 내역 누적 표 및 CSV 다운로드 */}
      <section className="jt-card jt-stack-3" aria-label="스티커 롤 측정 내역 누적">
        <div className="jt-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <span className="jt-ico" aria-hidden="true">
              table_rows
            </span>
            <h2 style={{ margin: 0, fontSize: 'var(--fs-base)', fontWeight: 700 }}>
              측정 내역 누적
            </h2>
            <span className="jt-badge jt-num">{`${history.length}건`}</span>
          </div>

          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="jt-btn jt-btn-sm"
              onClick={handleDownloadCsv}
              disabled={history.length === 0}
            >
              <span className="jt-ico jt-ico-sm" aria-hidden="true">
                download
              </span>
              CSV 다운로드
            </button>
            {history.length > 0 && (
              <button
                type="button"
                className="jt-btn-ghost jt-btn-sm"
                onClick={handleRequestClearHistory}
              >
                <span className="jt-ico jt-ico-sm" aria-hidden="true">
                  delete_sweep
                </span>
                내역 비우기
              </button>
            )}
          </div>
        </div>

        {history.length === 0 ? (
          <div className="jt-empty" style={{ padding: 'var(--space-5)' }}>
            <p className="jt-empty-title" style={{ fontSize: 'var(--fs-sm)' }}>
              아직 누적된 측정 내역이 없습니다
            </p>
            <p className="jt-empty-desc" style={{ fontSize: 'var(--fs-xs)', margin: 0 }}>
              사진에서 동심원 가이드를 맞춘 뒤 [측정 내역에 추가] 버튼을 누르면 이곳에 기록됩니다.
            </p>
          </div>
        ) : (
          <div className="jt-table-wrap">
            <table className="jt-table">
              <thead>
                <tr>
                  <th>측정 시간</th>
                  <th>규격명</th>
                  <th>계산 모드</th>
                  <th style={{ textAlign: 'right' }}>보조 수치</th>
                  <th style={{ textAlign: 'right' }}>계산된 매수</th>
                  <th>삭제</th>
                </tr>
              </thead>
              <tbody>
                {history.map((item) => (
                  <tr key={item.id}>
                    <td className="jt-num">{item.measuredAt}</td>
                    <td>{item.presetName}</td>
                    <td>
                      <span className="jt-tag">
                        {item.modeLabel || getModeLabel(item.mode)}
                      </span>
                    </td>
                    <td className="jt-num" style={{ textAlign: 'right' }}>
                      {item.mode === CALC_MODE_DIM && item.totalLengthMeters != null
                        ? `${item.totalLengthMeters} m`
                        : item.remainingPercent != null
                        ? `${item.remainingPercent}%`
                        : '—'}
                    </td>
                    <td className="jt-num" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {`${Number(item.remainingCount || 0).toLocaleString()} 매`}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="jt-icon-btn"
                        onClick={() => handleDeleteHistoryItem(item.id)}
                        aria-label={`${item.measuredAt} 측정 내역 삭제`}
                        title="내역 삭제"
                      >
                        <span className="jt-ico jt-ico-sm" aria-hidden="true">
                          close
                        </span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 인앱 확인 / 오류 안내 모달 (브라우저 alert/confirm 대신 사용) */}
      {modalState.open && (
        <div
          className="jt-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal()
          }}
        >
          <div
            className="jt-modal jt-modal-sm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sticker-modal-title"
          >
            <h3 id="sticker-modal-title" className="jt-modal-title">
              {modalState.title}
            </h3>
            <p style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
              {modalState.message}
            </p>
            <div className="jt-modal-actions">
              {modalState.cancelLabel && (
                <button type="button" className="jt-btn-ghost" onClick={closeModal}>
                  {modalState.cancelLabel}
                </button>
              )}
              <button
                ref={modalConfirmBtnRef}
                type="button"
                className={modalState.danger ? 'jt-btn-danger' : 'jt-btn'}
                onClick={modalState.onConfirm || closeModal}
              >
                {modalState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 작업 완료 토스트 알림 */}
      {toastMessage && (
        <div className="jt-toast-area" role="status" aria-live="polite">
          <div className="jt-toast">{toastMessage}</div>
        </div>
      )}
    </>
  )
}
