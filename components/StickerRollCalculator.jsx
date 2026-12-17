import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

// localStorage 저장 키 (규격 프리셋 목록 및 누적 측정 내역)
const STORAGE_PRESETS_KEY = 'jt-sticker-roll-presets'
const STORAGE_HISTORY_KEY = 'jt-sticker-roll-history'

// 최초 접속 시 바로 테스트해 볼 수 있는 기본 스티커 롤 규격 프리셋
const DEFAULT_PRESETS = [
  {
    id: 'preset-3inch-2000',
    name: '표준 3인치 지관 롤 (2,000매)',
    totalCount: 2000,
    coreDiameter: 76,
    outerDiameter: 180,
  },
  {
    id: 'preset-1inch-1000',
    name: '소형 1인치 지관 롤 (1,000매)',
    totalCount: 1000,
    coreDiameter: 25.4,
    outerDiameter: 110,
  },
]

// 캔버스 내부 작업 해상도 상한 (고해상도 사진에서도 부드러운 드래그 성능을 유지하기 위함)
const MAX_CANVAS_WIDTH = 1200

// 파일 크기를 읽기 쉬운 MB/KB 단위로 변환합니다.
function formatFileSize(bytes) {
  if (!bytes) return '0 KB'
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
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

// 순수 자바스크립트 수학 공식으로 스티커 롤 남은 매수와 잔량(%)을 계산합니다.
// R_새롤 = 새 롤 외경 / 지관 내경
// R_현재 = 파란 원 반지름 / 빨간 원 반지름
// 남은 매수 = 새 롤 총 매수 * ((R_현재^2 - 1) / (R_새롤^2 - 1))
function calculateRollRemaining(preset, innerRadius, outerRadius) {
  if (!preset) {
    return {
      valid: false,
      reason: '먼저 상단에서 스티커 롤 규격 프리셋을 선택하거나 새로 추가해 주세요.',
      remainingCount: 0,
      remainingPercent: 0,
      rNew: 0,
      rCurrent: 0,
      isOverMax: false,
    }
  }

  const totalCount = Number(preset.totalCount)
  const coreDiameter = Number(preset.coreDiameter)
  const outerDiameter = Number(preset.outerDiameter)

  if (
    !Number.isFinite(totalCount) ||
    totalCount < 1 ||
    !Number.isFinite(coreDiameter) ||
    coreDiameter <= 0 ||
    !Number.isFinite(outerDiameter) ||
    outerDiameter <= coreDiameter
  ) {
    return {
      valid: false,
      reason: '선택한 규격의 새 롤 외경이 지관 내경보다 커야 계산할 수 있습니다. 규격 값을 확인해 주세요.',
      remainingCount: 0,
      remainingPercent: 0,
      rNew: 0,
      rCurrent: 0,
      isOverMax: false,
    }
  }

  if (!Number.isFinite(innerRadius) || innerRadius <= 0 || !Number.isFinite(outerRadius)) {
    return {
      valid: false,
      reason: '빨간 원(지관 구멍)과 파란 원(롤 외경) 반지름을 1 이상으로 조절해 주세요.',
      remainingCount: 0,
      remainingPercent: 0,
      rNew: outerDiameter / coreDiameter,
      rCurrent: 0,
      isOverMax: false,
    }
  }

  const rNew = outerDiameter / coreDiameter
  const rCurrent = outerRadius / innerRadius

  if (outerRadius <= innerRadius || rCurrent <= 1) {
    return {
      valid: false,
      reason: '파란 실선 원(롤 외경)은 빨간 점선 원(지관 구멍)보다 커야 남은 매수를 계산할 수 있습니다.',
      remainingCount: 0,
      remainingPercent: 0,
      rNew,
      rCurrent,
      isOverMax: false,
    }
  }

  const denominator = rNew * rNew - 1
  const numerator = rCurrent * rCurrent - 1
  const ratio = numerator / denominator

  const rawCount = totalCount * ratio
  const remainingCount = Math.max(0, Math.round(rawCount))
  const remainingPercent = Math.max(0, Number((ratio * 100).toFixed(1)))

  return {
    valid: true,
    reason: '',
    remainingCount,
    remainingPercent,
    rNew,
    rCurrent,
    isOverMax: ratio > 1,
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
  // 1. 규격 프리셋 목록 및 현재 선택된 프리셋 ID
  const [presets, setPresets] = useState(DEFAULT_PRESETS)
  const [selectedPresetId, setSelectedPresetId] = useState(DEFAULT_PRESETS[0].id)
  const [storageError, setStorageError] = useState('')

  // 새 규격 프리셋 추가 입력 상태
  const [showAddForm, setShowAddForm] = useState(false)
  const [newPresetName, setNewPresetName] = useState('')
  const [newTotalCount, setNewTotalCount] = useState('')
  const [newCoreDiameter, setNewCoreDiameter] = useState('')
  const [newOuterDiameter, setNewOuterDiameter] = useState('')

  // 2. 업로드된 사진 정보 및 동심원 상태
  const [imageInfo, setImageInfo] = useState(null)
  const [isDragOverFile, setIsDragOverFile] = useState(false)
  const [center, setCenter] = useState({ x: 300, y: 300 })
  const [innerRadius, setInnerRadius] = useState(60)
  const [outerRadius, setOuterRadius] = useState(160)
  const [maxRadius, setMaxRadius] = useState(400)
  const [isDraggingCircle, setIsDraggingCircle] = useState(false)

  // 3. 측정 내역 누적 목록
  const [history, setHistory] = useState([])

  // 4. 인앱 모달 및 토스트 알림 상태 (브라우저 alert/confirm 사용 금지)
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
        setPresets(parsed)
        setSelectedPresetId(parsed[0]?.id || '')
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

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) || null,
    [presets, selectedPresetId]
  )

  // 실시간 매수 계산 결과
  const calculation = useMemo(
    () => calculateRollRemaining(selectedPreset, innerRadius, outerRadius),
    [selectedPreset, innerRadius, outerRadius]
  )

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

    // 1) 빨간 점선 원 (지관 구멍용)
    ctx.save()
    ctx.strokeStyle = errorColor
    ctx.lineWidth = strokeScale
    ctx.setLineDash([Math.round(strokeScale * 3.5), Math.round(strokeScale * 2.5)])
    ctx.beginPath()
    ctx.arc(center.x, center.y, Math.max(1, innerRadius), 0, Math.PI * 2)
    ctx.stroke()

    // 중심 위치를 쉽게 맞출 수 있도록 작은 십자선(+) 마커를 함께 표시합니다.
    const crossSize = Math.max(10, Math.round(strokeScale * 4))
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(center.x - crossSize, center.y)
    ctx.lineTo(center.x + crossSize, center.y)
    ctx.moveTo(center.x, center.y - crossSize)
    ctx.lineTo(center.x, center.y + crossSize)
    ctx.stroke()
    ctx.restore()

    // 2) 파란 실선 원 (롤 외경용)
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

  // 사진 파일 선택 및 드롭 공통 처리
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
        name: file.name,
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

  // 새 규격 프리셋 추가 처리
  function handleAddPreset(event) {
    event.preventDefault()

    const trimmedName = newPresetName.trim()
    const totalCount = Number(newTotalCount)
    const coreDiameter = Number(newCoreDiameter)
    const outerDiameter = Number(newOuterDiameter)

    if (!trimmedName) {
      openModal({
        title: '규격명을 입력해 주세요',
        message: '구분하기 쉬운 스티커 규격명(예: 50x30mm 유광 라벨)을 입력한 뒤 추가해 주세요.',
      })
      return
    }

    if (presets.some((p) => p.name === trimmedName)) {
      openModal({
        title: '이미 등록된 규격명입니다',
        message: `"${trimmedName}" 규격이 이미 목록에 있습니다. 다른 규격명을 입력해 주세요.`,
      })
      return
    }

    if (!Number.isFinite(totalCount) || totalCount < 1) {
      openModal({
        title: '새 롤 기준 총 매수를 확인해 주세요',
        message: '새 롤 기준 총 매수는 1 이상의 숫자로 입력해야 남은 매수를 계산할 수 있습니다.',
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
        message: '새 롤 외경(mm)은 지관 내경(mm)보다 큰 숫자로 입력해야 합니다.',
      })
      return
    }

    const newPreset = {
      id: `preset-${Date.now()}`,
      name: trimmedName,
      totalCount: Math.round(totalCount),
      coreDiameter,
      outerDiameter,
    }

    const saved = persistPresets([newPreset, ...presets], newPreset.id)
    if (saved) {
      setNewPresetName('')
      setNewTotalCount('')
      setNewCoreDiameter('')
      setNewOuterDiameter('')
      setShowAddForm(false)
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
        const nextId = nextPresets[0]?.id || ''
        const ok = persistPresets(nextPresets, nextId)
        closeModal()
        if (ok) {
          showToast('선택한 규격 프리셋을 삭제했습니다.')
        }
      },
    })
  }

  // 기본 프리셋 복원 확인
  function handleRestoreDefaultPresets() {
    const merged = [...presets]
    DEFAULT_PRESETS.forEach((def) => {
      if (!merged.some((p) => p.id === def.id || p.name === def.name)) {
        merged.push(def)
      }
    })
    const ok = persistPresets(merged, selectedPresetId || merged[0]?.id || '')
    if (ok) {
      showToast('기본 규격 프리셋을 불러왔습니다.')
    }
  }

  // 현재 계산 결과를 측정 내역 목록에 누적 추가
  function handleAddToHistory() {
    if (!imageInfo) {
      openModal({
        title: '사진을 먼저 올려 주세요',
        message: '스티커 롤 단면 사진을 업로드하고 동심원 가이드를 맞춘 뒤 측정 내역을 추가해 주세요.',
      })
      return
    }
    if (!calculation.valid || !selectedPreset) {
      openModal({
        title: '계산 조건을 확인해 주세요',
        message: calculation.reason,
      })
      return
    }

    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
      now.getHours()
    )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`

    const entry = {
      id: `roll-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      measuredAt: timestamp,
      fileName: imageInfo.name,
      presetName: selectedPreset.name,
      totalCount: selectedPreset.totalCount,
      coreDiameter: selectedPreset.coreDiameter,
      outerDiameter: selectedPreset.outerDiameter,
      innerRadius,
      outerRadius,
      remainingPercent: calculation.remainingPercent,
      remainingCount: calculation.remainingCount,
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

  // 누적 측정 내역을 CSV 파일로 다운로드합니다 (UTF-8 BOM 포함으로 Excel 한글 호환)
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
      '파일명',
      '규격명',
      '새 롤 총 매수',
      '지관 내경(mm)',
      '새 롤 외경(mm)',
      '빨간 원 반지름(px)',
      '파란 원 반지름(px)',
      '잔량(%)',
      '남은 매수(매)',
    ]

    const rows = history.map((item) => [
      item.measuredAt,
      item.fileName,
      item.presetName,
      item.totalCount,
      item.coreDiameter,
      item.outerDiameter,
      item.innerRadius,
      item.outerRadius,
      item.remainingPercent,
      item.remainingCount,
    ])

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
      {/* 숨겨진 사진 업로드 input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="jt-sr-only"
        onChange={handleFileInputChange}
      />

      {/* 1. 실시간 계산 결과 요약 카드 (남은 매수 & 잔량 %) */}
      <section className="jt-card jt-stack-3" aria-label="스티커 롤 남은 매수 계산 결과">
        <div
          className="jt-row"
          style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-4)', flexWrap: 'wrap' }}
        >
          <div className="jt-stat">
            <span className="jt-stat-label">
              예상 남은 매수 {selectedPreset ? `(${selectedPreset.name})` : '(규격 선택 필요)'}
            </span>
            <div className="jt-stat-value jt-display-sm jt-num">
              {calculation.valid ? calculation.remainingCount.toLocaleString() : '—'}
              <span className="jt-stat-unit">매</span>
            </div>
          </div>

          <div className="jt-stack-2" style={{ alignItems: 'flex-end', gap: 'var(--space-2)' }}>
            <span className="jt-stat-label">남은 잔량 비율</span>
            <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
              <span
                className={`jt-badge jt-num ${
                  !calculation.valid
                    ? 'jt-badge-hold'
                    : calculation.isOverMax
                    ? 'jt-badge-hold'
                    : 'jt-badge-pass'
                }`}
              >
                {calculation.valid
                  ? calculation.isOverMax
                    ? `100% 초과 (${calculation.remainingPercent}%)`
                    : `잔량 ${calculation.remainingPercent}%`
                  : '계산 대기'}
              </span>
              <span className="jt-tag">
                <span className="jt-ico jt-ico-sm" aria-hidden="true">
                  calculate
                </span>
                순수 면적 공식 계산
              </span>
            </div>
          </div>
        </div>

        {/* 계산 안내 또는 경고 문구 (색만으로 판단하지 않도록 텍스트 병기) */}
        {!calculation.valid && (
          <div className="jt-note jt-note-warning" role="status">
            {calculation.reason}
          </div>
        )}
        {calculation.valid && calculation.isOverMax && (
          <div className="jt-note jt-note-warning" role="status">
            파란 원/빨간 원 반지름 비율이 새 롤 규격(외경/내경)보다 큽니다. 원 크기를 사진의 실제 롤 테두리에 맞게 다시 조절해 주세요.
          </div>
        )}

        {storageError && (
          <div className="jt-note jt-note-error" role="alert">
            {storageError}
          </div>
        )}
      </section>

      {/* 2. 규격 프리셋 선택·추가·삭제 카드 (localStorage 자동 저장) */}
      <section className="jt-card jt-stack-3" aria-label="스티커 롤 규격 프리셋 관리">
        <div className="jt-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <span className="jt-ico" aria-hidden="true">
              tune
            </span>
            <h2 style={{ margin: 0, fontSize: 'var(--fs-base)', fontWeight: 700 }}>
              스티커 롤 규격 프리셋
            </h2>
          </div>

          <div className="jt-row" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="jt-btn-ghost jt-btn-sm"
              onClick={() => setShowAddForm((prev) => !prev)}
            >
              <span className="jt-ico jt-ico-sm" aria-hidden="true">
                {showAddForm ? 'close' : 'add'}
              </span>
              {showAddForm ? '입력 닫기' : '새 규격 추가'}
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
              선택 규격 삭제
            </button>
          </div>
        </div>

        {presets.length === 0 ? (
          <div className="jt-empty" style={{ padding: 'var(--space-4)' }}>
            <p className="jt-empty-title" style={{ fontSize: 'var(--fs-sm)' }}>
              저장된 규격 프리셋이 없습니다
            </p>
            <p className="jt-empty-desc" style={{ fontSize: 'var(--fs-xs)' }}>
              [새 규격 추가] 버튼을 눌러 규격을 등록하거나 기본 프리셋을 다시 불러오세요.
            </p>
            <button
              type="button"
              className="jt-btn-ghost jt-btn-sm"
              onClick={handleRestoreDefaultPresets}
            >
              기본 규격 불러오기
            </button>
          </div>
        ) : (
          <div className="jt-stack-2">
            <label htmlFor="sticker-preset-select" className="jt-label">
              적용할 규격 선택 (기기 내 자동 저장)
            </label>
            <select
              id="sticker-preset-select"
              className="jt-select"
              value={selectedPresetId}
              onChange={(e) => setSelectedPresetId(e.target.value)}
            >
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {`${preset.name} — 새 롤 ${preset.totalCount.toLocaleString()}매 / 지관 ${preset.coreDiameter}mm / 외경 ${preset.outerDiameter}mm`}
                </option>
              ))}
            </select>

            {selectedPreset && (
              <dl className="jt-desc" style={{ margin: 0 }}>
                <dt>새 롤 기준 총 매수</dt>
                <dd className="jt-num">{`${selectedPreset.totalCount.toLocaleString()} 매`}</dd>
                <dt>지관 내경 / 새 롤 외경</dt>
                <dd className="jt-num">
                  {`${selectedPreset.coreDiameter} mm / ${selectedPreset.outerDiameter} mm`}
                </dd>
              </dl>
            )}
          </div>
        )}

        {/* 새 규격 추가 폼 */}
        {showAddForm && (
          <form
            onSubmit={handleAddPreset}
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
              <label htmlFor="new-preset-name" className="jt-label">
                규격명
              </label>
              <input
                id="new-preset-name"
                type="text"
                className="jt-input"
                placeholder="예: 50x30mm 병 라벨 (3인치)"
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
              />
            </div>

            <div className="jt-grid-cards" style={{ '--jt-grid-min': '10rem' }}>
              <div className="jt-stack-1">
                <label htmlFor="new-preset-total" className="jt-label">
                  새 롤 총 매수 (매)
                </label>
                <input
                  id="new-preset-total"
                  type="number"
                  min="1"
                  step="1"
                  className="jt-input jt-num"
                  placeholder="2000"
                  value={newTotalCount}
                  onChange={(e) => setNewTotalCount(e.target.value)}
                />
              </div>

              <div className="jt-stack-1">
                <label htmlFor="new-preset-core" className="jt-label">
                  지관 내경 (mm)
                </label>
                <input
                  id="new-preset-core"
                  type="number"
                  min="0.1"
                  step="0.1"
                  className="jt-input jt-num"
                  placeholder="76"
                  value={newCoreDiameter}
                  onChange={(e) => setNewCoreDiameter(e.target.value)}
                />
              </div>

              <div className="jt-stack-1">
                <label htmlFor="new-preset-outer" className="jt-label">
                  새 롤 외경 (mm)
                </label>
                <input
                  id="new-preset-outer"
                  type="number"
                  min="0.1"
                  step="0.1"
                  className="jt-input jt-num"
                  placeholder="180"
                  value={newOuterDiameter}
                  onChange={(e) => setNewOuterDiameter(e.target.value)}
                />
              </div>
            </div>

            <div className="jt-row" style={{ justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
              <button
                type="button"
                className="jt-btn-ghost jt-btn-sm"
                onClick={() => setShowAddForm(false)}
              >
                취소
              </button>
              <button type="submit" className="jt-btn jt-btn-sm">
                <span className="jt-ico jt-ico-sm" aria-hidden="true">
                  save
                </span>
                규격 저장
              </button>
            </div>
          </form>
        )}
      </section>

      {/* 3. 사진 업로드 및 동심원 가이드 Canvas + 하단 슬라이더 2개 */}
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
                동심원 가이드 맞추기
              </h2>
            </div>
            <p className="jt-help" style={{ margin: 0, fontSize: 'var(--fs-xs)' }}>
              사진을 드래그해 원의 중심을 지관 구멍 가운데에 맞춘 뒤, 아래 슬라이더로 두 원의 반지름을 조절하세요.
            </p>
          </div>

          <button
            type="button"
            className="jt-btn jt-btn-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <span className="jt-ico jt-ico-sm" aria-hidden="true">
              add_a_photo
            </span>
            {imageInfo ? '다른 사진 올리기' : '롤 단면 사진 올리기'}
          </button>
        </div>

        {/* 색만으로 구분하지 않도록 점선/실선 + 글자 범례 병기 */}
        <div className="jt-row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <span className="jt-badge jt-badge-fail">빨간 점선 원: 지관 구멍 경계</span>
          <span className="jt-badge jt-badge-info">파란 실선 원: 현재 롤 외경</span>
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
              상단의 [롤 단면 사진 올리기] 버튼을 누르거나 사진을 이곳으로 끌어다 놓으세요.
            </p>
          </div>
        ) : (
          <div className="jt-stack-4">
            {/* 동심원 드래그 Canvas */}
            <div
              style={{
                borderRadius: 'var(--r-md)',
                overflow: 'hidden',
                borderWidth: '1px',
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

            {/* 하단 슬라이더 2개: 빨간 점선 원(지관) + 파란 실선 원(롤 외경) */}
            <div className="jt-grid-cards" style={{ '--jt-grid-min': '15rem' }}>
              {/* 슬라이더 1: 빨간 점선 원 (지관 구멍 반지름) */}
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

              {/* 슬라이더 2: 파란 실선 원 (롤 외경 반지름) */}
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
                    파란 실선 원 반지름 (롤 외경)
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
              disabled={!calculation.valid}
              style={{ width: '100%' }}
            >
              <span className="jt-ico" aria-hidden="true">
                playlist_add
              </span>
              {calculation.valid
                ? `현재 결과(${calculation.remainingCount.toLocaleString()}매 / ${calculation.remainingPercent}%) 측정 내역에 추가`
                : '동심원 반지름을 맞추면 내역에 추가할 수 있습니다'}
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
                  <th>측정 시각</th>
                  <th>규격명</th>
                  <th>파일명</th>
                  <th style={{ textAlign: 'right' }}>지관/외경 반지름</th>
                  <th style={{ textAlign: 'right' }}>잔량(%)</th>
                  <th style={{ textAlign: 'right' }}>남은 매수</th>
                  <th>삭제</th>
                </tr>
              </thead>
              <tbody>
                {history.map((item) => (
                  <tr key={item.id}>
                    <td className="jt-num">{item.measuredAt}</td>
                    <td>{item.presetName}</td>
                    <td>{item.fileName}</td>
                    <td className="jt-num" style={{ textAlign: 'right' }}>
                      {`${item.innerRadius} / ${item.outerRadius}`}
                    </td>
                    <td className="jt-num" style={{ textAlign: 'right' }}>
                      {`${item.remainingPercent}%`}
                    </td>
                    <td className="jt-num" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {`${item.remainingCount.toLocaleString()} 매`}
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
