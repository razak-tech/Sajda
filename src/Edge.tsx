import { useCallback, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { arabicPrayers, type Occurrence } from './prayers'
import { prayerArtwork } from './prayerArtwork'
import { Chrome } from './Chrome'
import { Switch } from './Switch'
import type { Theme } from './themes'

const edges = ['top', 'left', 'right', 'off'] as const
const labels = ['أعلى', 'يسار', 'يمين', 'إيقاف']
const radii = [8, 14, 24] as const
const sizeOptions = [
  { value: 'small', en: 'Small', ar: 'صغيرة' },
  { value: 'medium', en: 'Medium', ar: 'متوسطة' },
  { value: 'large', en: 'Large', ar: 'كبيرة' },
] as const
const minTrigger = 1
const maxTrigger = 12
const maxDelay = 1000
const delayStep = 20
const sliderMarks = 28
const sliderTickInterval = 36
const exitGrace = 400
const retractDuration = 200
const reminderDuration = 9000
const reminderExitDuration = 180
const relocationRetract = 150
const relocationPause = 225
const relocationReveal = 260
const verticalMoveDuration = 160
const positionPresets = [0, 50, 100] as const
type EdgeSound = 'expand' | 'retract' | 'tab' | 'tick' | 'press' | 'select' | 'enable' | 'disable'
type ScreenEdge = Exclude<(typeof edges)[number], 'off'>
type Relocation = {
  from: ScreenEdge
  previousPosition: (typeof edges)[number]
  previousDisplayId: string
  phase: 'retracting' | 'relocating' | 'revealing'
}
type DisplayInfo = { id: string; name: string | null; width: number; height: number; primary: boolean }

function isSideEdge(edge: string) {
  return edge === 'left' || edge === 'right'
}

function edgePreferences() {
  const savedThickness = Number(localStorage.getItem('sajda.edge.trigger-thickness') ?? 3)
  const savedDelay = Number(localStorage.getItem('sajda.edge.delay') ?? 180)
  const savedPosition = Number(localStorage.getItem('sajda.edge.vertical-position') ?? 50)
  return {
    position: edges.find((value) => value === localStorage.getItem('sajda.edge')) ?? 'right',
    displayId: localStorage.getItem('sajda.edge.display') ?? '',
    verticalPosition: Number.isInteger(savedPosition) ? Math.max(0, Math.min(100, savedPosition)) : 50,
    radius: radii.find((value) => value === Number(localStorage.getItem('sajda.edge.radius'))) ?? 14,
    panelHeight: sizeOptions.find(({ value }) => value === localStorage.getItem('sajda.edge.panel-height'))?.value ?? 'medium',
    delay: Number.isInteger(savedDelay) && savedDelay >= 0 && savedDelay <= maxDelay && savedDelay % delayStep === 0
      ? savedDelay : 180,
    sounds: localStorage.getItem('sajda.edge.sounds') === 'true',
    locationHint: localStorage.getItem('sajda.edge.location-hint') !== 'false',
    fullscreenProtection: localStorage.getItem('sajda.edge.fullscreen-protection') !== 'false',
    hoverSize: sizeOptions.find(({ value }) => value === localStorage.getItem('sajda.edge.hover-size'))?.value ?? 'small',
    triggerThickness: Number.isInteger(savedThickness) ? Math.max(minTrigger, Math.min(maxTrigger, savedThickness)) : 3,
  }
}

type EdgePrefs = ReturnType<typeof edgePreferences>
type EdgeSettingsSection = 'position' | 'shape' | 'hover' | 'trigger' | 'response' | 'sounds'

function SegmentedSlider({
  id, label, description, min, max, step, value, valueText, scale, presets, change, tick, onDragChange,
}: {
  id: string
  label: string
  description: string
  min: number
  max: number
  step: number
  value: number
  valueText: string
  scale: readonly [string, string, string]
  presets?: readonly [number, number, number]
  change: (value: number) => void
  tick: (crossedMarks?: number) => void
  onDragChange: (slider: string | null) => void
}) {
  const progress = (value - min) / (max - min)
  const filled = Math.round(progress * sliderMarks)
  const drag = useRef<{
    pointer: number
    left: number
    width: number
    lastMark: number
    crossedMark: boolean
    changed: boolean
  } | null>(null)

  const endActiveDrag = useCallback(() => {
    if (!drag.current) return
    drag.current = null
    onDragChange(null)
  }, [onDragChange])

  useEffect(() => {
    window.addEventListener('blur', endActiveDrag)
    return () => {
      window.removeEventListener('blur', endActiveDrag)
      endActiveDrag()
    }
  }, [endActiveDrag])

  function endDrag(pointer: number, released = false) {
    const active = drag.current
    if (active?.pointer !== pointer) return
    endActiveDrag()
    if (released && active.changed && !active.crossedMark) tick()
  }

  function markAt(clientX: number, left: number, width: number) {
    return Math.max(0, Math.min(sliderMarks - 1, Math.floor((clientX - left) / width * sliderMarks)))
  }

  function adjust(next: number) {
    if (next === value) return
    change(next)
    if (drag.current) drag.current.changed = true
    else tick()
  }

  return <div className="edge-control">
    <div className="sound-choice">
      <label htmlFor={id}><strong>{label}</strong></label>
      <output htmlFor={id} aria-hidden="true"><bdi>{valueText}</bdi></output>
    </div>
    <p id={`${id}-description`} className="caption">{description}</p>
    <div className="segmented-slider">
      <div className="slider-marks" aria-hidden="true">
        {Array.from({ length: sliderMarks }, (_, index) =>
          <span key={index} data-filled={index < filled} />)}
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        aria-describedby={`${id}-description`} aria-valuetext={valueText}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return
          const { left, width } = event.currentTarget.getBoundingClientRect()
          drag.current = {
            pointer: event.pointerId, left, width,
            lastMark: markAt(event.clientX, left, width), crossedMark: false, changed: false,
          }
          event.currentTarget.setPointerCapture(event.pointerId)
          onDragChange(id)
        }}
        onPointerMove={(event) => {
          const active = drag.current
          if (active?.pointer !== event.pointerId) return
          const mark = markAt(event.clientX, active.left, active.width)
          const crossedMarks = Math.abs(mark - active.lastMark)
          if (crossedMarks === 0) return
          active.lastMark = mark
          active.crossedMark = true
          tick(crossedMarks)
        }}
        onPointerUp={(event) => endDrag(event.pointerId, true)}
        onPointerCancel={(event) => endDrag(event.pointerId)}
        onLostPointerCapture={(event) => endDrag(event.pointerId)}
        onBlur={endActiveDrag}
        onChange={(event) => adjust(event.currentTarget.valueAsNumber)} />
    </div>
    <div className="edge-scale caption" aria-hidden={presets ? undefined : true}>
      {scale.map((caption, index) => presets
        ? <button type="button" key={caption} data-ui-sound="none"
          data-nearest={index === Math.round(progress * 2)} aria-pressed={value === presets[index]}
          onClick={() => adjust(presets[index])}><bdi>{caption}</bdi></button>
        : <bdi key={caption} data-nearest={index === Math.round(progress * 2)}>{caption}</bdi>)}
    </div>
  </div>
}

function EdgePicker({ section, ar, prefs, displays, visibleEdge, moving, onChange, onSliderDrag, tick }: {
  section: EdgeSettingsSection
  ar: boolean
  prefs: EdgePrefs
  displays: DisplayInfo[]
  visibleEdge: ScreenEdge
  moving: boolean
  onChange: (prefs: EdgePrefs) => void
  onSliderDrag: (slider: string | null) => void
  tick: (crossedMarks?: number) => void
}) {
  function save(key: string, value: string) {
    localStorage.setItem(key, value)
    onChange(edgePreferences())
  }
  if (section === 'position') {
    const percent = new Intl.NumberFormat(ar ? 'ar' : 'en', { style: 'percent' })
    return <>
      {displays.length > 0 && <div className="edge-control">
        <strong id="display-screen-label">{ar ? 'الشاشة' : 'Display Screen'}</strong>
        <p className="caption">{ar ? 'اختر الشاشة التي تظهر عليها لوحة سجدة.' : 'Choose which screen Sajda attaches to.'}</p>
        <div className="display-options" role="group" aria-labelledby="display-screen-label">
          {displays.map((display, index) => {
            const selected = prefs.displayId ? prefs.displayId === display.id : display.primary
            const name = display.primary
              ? (ar ? 'الشاشة الرئيسية' : 'Primary Display')
              : display.name || `${ar ? 'الشاشة' : 'Display'} ${index + 1}`
            return <button type="button" className="display-option" key={display.id} aria-pressed={selected}
              onClick={() => {
                if (!selected) save('sajda.edge.display', display.id)
              }}>
              <bdi className="display-name" title={name}>{name}</bdi>
              <span className="display-resolution" dir="ltr">{display.width}×{display.height}</span>
            </button>
          })}
        </div>
      </div>}
      <div className="edge-control">
        <strong id="edge-position-label">{ar ? 'موضع الحافة' : 'Edge'}</strong>
        <p className="caption">{ar ? 'اختر الحافة التي تظهر منها لوحة سجدة.' : 'Choose where the Sajda panel opens.'}</p>
        <div className="edge-options" role="group" aria-labelledby="edge-position-label">
          {edges.map((value, index) => <button key={value} aria-pressed={prefs.position === value} aria-disabled={moving}
            data-ui-sound={value === 'off' ? 'disable' : value !== visibleEdge ? 'none' : 'enable'}
            onClick={() => {
              if (!moving && value !== prefs.position) save('sajda.edge', value)
            }}>{ar ? labels[index] : value}</button>)}
        </div>
      </div>
      {isSideEdge(prefs.position) && <SegmentedSlider id="edge-vertical-position" label={ar ? 'الموضع العمودي' : 'Vertical Position'}
        description={ar ? 'حرّك اللوحة لأعلى أو لأسفل على حافة الشاشة.' : 'Move the panel up or down along the screen edge.'}
        min={0} max={100} step={1} value={prefs.verticalPosition} valueText={percent.format(prefs.verticalPosition / 100)}
        scale={[percent.format(0), ar ? 'الوسط' : 'Center', percent.format(1)]} presets={positionPresets}
        change={(value) => save('sajda.edge.vertical-position', String(value))}
        tick={tick} onDragChange={onSliderDrag} />}
    </>
  }
  if (section === 'shape') {
    return <div className="edge-control">
      <strong id="panel-height-label">{ar ? 'الارتفاع' : 'Height'}</strong>
      <div className="edge-options" role="group" aria-labelledby="panel-height-label">
        {sizeOptions.map(({ value, en, ar: label }) => <button key={value} aria-pressed={prefs.panelHeight === value}
          onClick={() => {
            if (value !== prefs.panelHeight) save('sajda.edge.panel-height', value)
          }}>{ar ? label : en}</button>)}
      </div>
    </div>
  }
  if (section === 'hover') {
    const fullscreenLabel = ar ? 'حماية ملء الشاشة' : 'Fullscreen Protection'
    return <div className="edge-control">
      <label className="sound-choice"><strong>{fullscreenLabel}</strong>
        <Switch label={fullscreenLabel} descriptionId="edge-fullscreen-description" checked={prefs.fullscreenProtection}
          change={(enabled) => save('sajda.edge.fullscreen-protection', String(enabled))} />
      </label>
      <p className="caption" id="edge-fullscreen-description">{ar
        ? 'أوقف فتح اللوحة أثناء استخدام تطبيق بملء الشاشة.'
        : 'Prevent the panel from opening while an app is fullscreen.'}</p>
    </div>
  }
  if (section === 'trigger') {
    const hintLabel = ar ? 'تلميح موضع الشريط' : 'Edge Location Hint'
    return <>
      <div className="edge-control">
        <label className="sound-choice"><strong>{hintLabel}</strong>
          <Switch label={hintLabel} checked={prefs.locationHint}
            change={(enabled) => save('sajda.edge.location-hint', String(enabled))} />
        </label>
        <p className="caption">{ar
          ? 'يُبرز موضع الشريط عند الاقتراب من أي نقطة على الحافة المحددة.'
          : 'Highlights the trigger when you approach anywhere along the selected edge.'}</p>
      </div>
      <div className="edge-control">
        <strong id="hover-area-label">{ar ? 'حجم منطقة التفعيل' : 'Trigger Area Size'}</strong>
        <p className="caption">{ar
          ? 'طول الشريط المرئي ومنطقة التفعيل على امتداد الحافة.'
          : 'Length of the visible strip and its activation area along the screen edge.'}</p>
        <div className="edge-options" role="group" aria-labelledby="hover-area-label">
          {sizeOptions.map(({ value, en, ar: label }) => <button key={value}
            aria-pressed={prefs.hoverSize === value} onClick={() => save('sajda.edge.hover-size', value)}>
            {ar ? label : en}
          </button>)}
        </div>
      </div>
      <SegmentedSlider id="edge-trigger" label={ar ? 'سماكة شريط التفعيل' : 'Trigger Thickness'}
        description={ar ? 'سماكة منطقة التفعيل بالبكسل الفعلي.' : 'Thickness of the trigger area in physical pixels.'}
        min={minTrigger} max={maxTrigger} step={1} value={prefs.triggerThickness}
        valueText={ar ? `${prefs.triggerThickness} بكسل` : `${prefs.triggerThickness} px`}
        scale={ar ? ['1 بكسل', 'الوسط', '12 بكسل'] : ['1 px', 'Center', '12 px']}
        change={(value) => save('sajda.edge.trigger-thickness', String(value))}
        tick={tick} onDragChange={onSliderDrag} />
    </>
  }
  if (section === 'response') {
    const delayLabel = prefs.delay === 0 ? (ar ? 'فوري' : 'Instant') : `${prefs.delay} ${ar ? 'مللي ثانية' : 'ms'}`
    return <SegmentedSlider id="edge-delay" label={ar ? 'تأخير الفتح' : 'Open Delay'}
      description={ar ? 'مدة بقاء المؤشر على الحافة قبل فتح اللوحة.' : 'How long the pointer must stay at the edge before the panel opens.'}
      min={0} max={maxDelay} step={delayStep} value={prefs.delay} valueText={delayLabel}
      scale={ar ? ['فوري', '500 مللي ثانية', '1000 مللي ثانية'] : ['Instant', '500 ms', '1000 ms']}
      change={(value) => save('sajda.edge.delay', String(value))}
      tick={tick} onDragChange={onSliderDrag} />
  }
  const soundsLabel = ar ? 'أصوات الحافة' : 'Edge Sound'
  return <label className="sound-choice" data-sound-preference><strong>{soundsLabel}</strong>
    <Switch label={soundsLabel} checked={prefs.sounds}
      change={(enabled) => save('sajda.edge.sounds', String(enabled))} />
  </label>
}

type EdgeHover = { mode: 'handle' | 'panel'; inside: boolean; nearEdge: boolean; fullscreenBlocked: boolean }
type EdgeAction = 'open' | 'toggle' | 'settings' | 'close'
type EdgeMode = 'hidden' | 'handle' | 'panel' | 'alert'
type ViewportSize = { width: number; height: number }
type EdgeProps = {
  ar: boolean
  ready: boolean
  hasLocation: boolean
  view: string
  theme: Theme
  showSettings: () => void
  showPrayers: () => void
  back: (() => void) | undefined
  renderWorkspace: (renderEdgeSettings: (section: EdgeSettingsSection) => ReactNode, playTab: () => void) => ReactNode
  renderPrayers: (now: number, openSettings: () => void) => ReactNode
}

export function Edge({ ar, ready, hasLocation, view, theme, showSettings, showPrayers,
  back, renderWorkspace, renderPrayers }: EdgeProps) {
  const [prefs, setPrefs] = useState(edgePreferences)
  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [lastEdge, setLastEdge] = useState(prefs.position === 'off' ? 'right' : prefs.position)
  const [opened, open] = useState(false)
  const [pinned, setPinned] = useState(!isTauri())
  const [activation, setActivation] = useState(0)
  const [closing, setClosing] = useState(false)
  const [draggingSlider, setDraggingSlider] = useState<string | null>(null)
  const verticalDragging = draggingSlider === 'edge-vertical-position'
  const [previewingBounds, setPreviewingBounds] = useState(false)
  const [paintedMode, setPaintedMode] = useState<EdgeMode>('hidden')
  const [relocation, setRelocation] = useState<Relocation | null>(null)
  const [pointer, setPointer] = useState<EdgeHover | null>(null)
  const [selectMenuOpen, setSelectMenuOpen] = useState(false)
  const [alert, notify] = useState<Occurrence | null>(null)
  const [alertLeaving, setAlertLeaving] = useState(false)
  const [now,tick] = useState(Date.now)
  const frame = useRef<HTMLElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const previousView = useRef(view)
  const sliderTick = useRef<{ nextAt: number; timer?: number }>({ nextAt: 0 })
  const soundSequence = useRef(Math.floor(performance.timeOrigin * 1_000))
  const settingsPointerEntered = useRef(false)
  const appliedVerticalPosition = useRef(prefs.verticalPosition)
  const { hoverSize, triggerThickness, verticalPosition, panelHeight, locationHint, fullscreenProtection } = prefs
  const phase = relocation?.phase
  const sendSound = useCallback((effect: EdgeSound) => {
    if (isTauri()) void invoke('edge_sound', { effect, sequence: ++soundSequence.current }).catch(() => undefined)
  }, [])
  const clearQueuedSliderTick = useCallback(() => {
    window.clearTimeout(sliderTick.current.timer)
    sliderTick.current.timer = undefined
  }, [])
  useEffect(() => clearQueuedSliderTick, [clearQueuedSliderTick, prefs.sounds, view])

  const playSliderTick = useCallback((crossedMarks = 1) => {
    if (!prefs.sounds || !isTauri()) return
    const playback = sliderTick.current
    if (playback.timer !== undefined) return

    const play = () => {
      playback.timer = undefined
      playback.nextAt = performance.now() + sliderTickInterval
      sendSound('tick')
    }
    const wait = playback.nextAt - performance.now()
    if (wait > 0) {
      playback.timer = window.setTimeout(play, wait)
      return
    }

    play()
    // A fast sweep may cross several marks in one event. Keep one follow-up tick.
    if (crossedMarks > 1) playback.timer = window.setTimeout(play, sliderTickInterval)
  }, [prefs.sounds, sendSound])

  const playEdgeSound = useCallback((effect: EdgeSound, soundPreferenceChanged = false) => {
    if ((!prefs.sounds && !soundPreferenceChanged) || !isTauri()) return
    clearQueuedSliderTick()
    sendSound(effect)
  }, [clearQueuedSliderTick, prefs.sounds, sendSound])
  useEffect(() => {
    if (!isTauri() || view !== 'settings') return
    let disposed = false
    const readDisplays = () => void invoke<DisplayInfo[]>('list_displays').then((next) => {
      if (disposed) return
      setDisplays((current) => current.length === next.length
        && current.every((display, index) => display.id === next[index]?.id
          && display.name === next[index]?.name
          && display.width === next[index]?.width && display.height === next[index]?.height
          && display.primary === next[index]?.primary)
        ? current : next)
      const selected = localStorage.getItem('sajda.edge.display') ?? ''
      if (selected && !next.some((display) => display.id === selected)) {
        localStorage.removeItem('sajda.edge.display')
        setPrefs((current) => current.displayId === selected ? { ...current, displayId: '' } : current)
      }
    }).catch(() => undefined)
    readDisplays()
    const interval = window.setInterval(readDisplays, 3000)
    return () => {
      disposed = true
      window.clearInterval(interval)
    }
  }, [view])
  const collapse = useCallback(() => {
    setClosing(false)
    setDraggingSlider(null)
    setPreviewingBounds(false)
    open(false)
    setPointer(null)
  }, [])
  function close() {
    setClosing(true)
  }
  function navigate(changeView: () => void) {
    setClosing(false)
    setDraggingSlider(null)
    changeView()
  }
  const canOpenPanel = useCallback(async () => {
    if (!isTauri() || !fullscreenProtection) return true
    return invoke<boolean>('edge_can_open', { displayId: prefs.displayId }).catch(() => false)
  }, [fullscreenProtection, prefs.displayId])
  const fullscreenBlocked = fullscreenProtection && Boolean(pointer?.fullscreenBlocked)
  const handleAction = useEffectEvent(async (action: EdgeAction | null) => {
    if (!action) return
    notify(null)
    if (action === 'close' || (action === 'toggle' && (pinned || opened))) {
      if (pinned || opened) close()
    } else if (await canOpenPanel()) {
      navigate(action === 'settings' ? showSettings : showPrayers)
      setPinned(false)
      open(true)
      setActivation((previous) => previous + 1)
    }
  })
  const handleAlert = useEffectEvent((occurrence: Occurrence) => {
    setAlertLeaving(false)
    notify(occurrence)
    if (!pinned && view === 'prayers') collapse()
  })
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    const readAction = () => void invoke<EdgeAction | null>('take_edge_action').then((action) => {
      if (!disposed) void handleAction(action)
    }).catch(() => undefined)
    const listeners = Promise.all([
      listen('edge-action', readAction),
      listen<Occurrence>('prayer-alert', (event) => handleAlert(event.payload)),
      listen<EdgeHover | null>('edge-hover', (event) => setPointer(event.payload)),
    ])
    void listeners.then(readAction).catch(() => undefined)
    return () => {
      disposed = true
      void listeners.then((stops) => stops.forEach((stop) => stop())).catch(() => undefined)
    }
  },[])
  function updatePrefs(next: EdgePrefs) {
    const currentEdge = prefs.position === 'off' ? lastEdge : prefs.position
    const movingEdge = next.position !== 'off' && next.position !== currentEdge
    const movingDisplay = next.displayId !== prefs.displayId
    if (movingEdge || movingDisplay) {
      setRelocation({ from: currentEdge, previousPosition: prefs.position, previousDisplayId: prefs.displayId, phase: 'retracting' })
    }
    if (next.verticalPosition !== prefs.verticalPosition || next.panelHeight !== prefs.panelHeight) {
      settingsPointerEntered.current = false
      setPreviewingBounds(true)
    }
    setPrefs(next)
    if (next.position !== 'off') setLastEdge(next.position)
  }
  const edge = relocation?.phase === 'retracting' ? relocation.from
    : prefs.position === 'off' && (pinned || opened) ? lastEdge : prefs.position
  const workspace = !hasLocation || view !== 'prayers'
  const mode = !ready ? 'hidden'
    : pinned || opened ? 'panel'
    : alert ? 'alert'
    : !hasLocation || edge === 'off' ? 'hidden' : 'handle'
  const canPaint = !isTauri() || paintedMode === mode
  const interactive = mode === 'panel' && (pinned || workspace)
  const settingsWorkspace = hasLocation && workspace
  const settingsView = settingsWorkspace && view === 'settings'
  const showingPrayers = mode === 'panel' && canPaint && !workspace
  const trackHover = !pinned || settingsWorkspace
  useEffect(() => {
    if (interactive && canPaint) frame.current?.focus({ preventScroll: true })
  }, [interactive, activation, canPaint])
  useEffect(() => {
    const returningToPrayers = previousView.current !== 'prayers' && view === 'prayers'
    previousView.current = view
    if (returningToPrayers && document.hasFocus()) {
      content.current?.focus({ preventScroll: true })
    } else if (interactive && !frame.current?.contains(document.activeElement)) {
      frame.current?.focus({ preventScroll: true })
    }
  }, [interactive, view])
  useEffect(() => {
    if (!showingPrayers) return
    tick(Date.now())
    const timer = setInterval(()=>tick(Date.now()),500)
    return ()=>clearInterval(timer)
  },[showingPrayers])
  useEffect(() => {
    if (!alert) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(
      () => alertLeaving ? notify(null) : setAlertLeaving(true),
      alertLeaving ? (reducedMotion ? 0 : reminderExitDuration) : reminderDuration,
    )
    return () => clearTimeout(timer)
  }, [alert, alertLeaving])
  const previousPaintedMode = useEffectEvent(() => paintedMode)
  const boundsPreviewPending = useEffectEvent(() => previewingBounds)
  useEffect(() => {
    if (phase && relocation?.phase !== 'relocating') return

    const layOutWindow = (position = verticalPosition) => {
      appliedVerticalPosition.current = position
      return isTauri()
        ? invoke<ViewportSize | null>('edge_layout', {
          edge, mode, hoverSize, triggerThickness, interactive, trackHover, locationHint, fullscreenProtection,
          verticalPosition: position, panelHeight, displayId: prefs.displayId,
        })
        : Promise.resolve(null)
    }

    const previous = previousPaintedMode()
    const changingMode = isTauri() && previous !== mode
    if (!relocation && (!changingMode || mode === 'hidden')) {
      if (mode === 'hidden' && previous !== 'hidden') setPaintedMode('hidden')
      let disposed = false
      let nextFrame = 0
      let idle: number | undefined
      const start = appliedVerticalPosition.current
      const animate = isTauri() && mode === 'panel' && isSideEdge(edge) && !verticalDragging
        && start !== verticalPosition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const startTime = performance.now()

      function finishPreview() {
        if (disposed || !boundsPreviewPending()) return
        // Let the native hover tracker sample the settled bounds before re-arming dismissal.
        idle = window.setTimeout(() => setPreviewingBounds(false), 60)
      }

      async function moveFrame(time: number) {
        const progress = animate ? Math.min(1, (time - startTime) / verticalMoveDuration) : 1
        const position = progress === 1 ? verticalPosition
          : start + (verticalPosition - start) * (1 - (1 - progress) ** 3)
        try {
          await layOutWindow(position)
          if (!disposed && progress < 1) nextFrame = requestAnimationFrame(moveFrame)
          else finishPreview()
        } catch {
          finishPreview()
        }
      }

      if (animate) nextFrame = requestAnimationFrame(moveFrame)
      else void moveFrame(startTime)
      return () => {
        disposed = true
        cancelAnimationFrame(nextFrame)
        clearTimeout(idle)
      }
    }

    if (changingMode) setPaintedMode('hidden')
    let disposed = false
    let paint = 0
    let timer: number | undefined
    let waitForResize: (() => void) | undefined

    function afterPaint(callback: () => void) {
      cancelAnimationFrame(paint)
      paint = requestAnimationFrame(() => {
        paint = requestAnimationFrame(callback)
      })
    }

    function layOutAndReveal() {
      void layOutWindow().then((size) => {
        if (disposed) return

        function revealWhenSized() {
          if (disposed) return
          const scale = window.devicePixelRatio
          const width = window.innerWidth * scale
          const height = window.innerHeight * scale
          const tolerance = Math.max(2, scale)
          if (size && (Math.abs(width - size.width) > tolerance || Math.abs(height - size.height) > tolerance)) return
          if (waitForResize) window.removeEventListener('resize', waitForResize)
          setPaintedMode(mode)
          if (relocation) setRelocation((move) => move && { ...move, phase: 'revealing' })
        }
        waitForResize = () => afterPaint(revealWhenSized)
        window.addEventListener('resize', waitForResize)
        afterPaint(revealWhenSized)
      }).catch(() => {
        if (disposed) return
        if (!relocation) {
          if (mode === 'panel') finishClosing()
          return
        }
        localStorage.setItem('sajda.edge', relocation.previousPosition)
        if (relocation.previousDisplayId) localStorage.setItem('sajda.edge.display', relocation.previousDisplayId)
        else localStorage.removeItem('sajda.edge.display')
        setPrefs((current) => ({ ...current, position: relocation.previousPosition, displayId: relocation.previousDisplayId }))
        setLastEdge(relocation.from)
        setRelocation(null)
      })
    }

    if (relocation) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      timer = window.setTimeout(() => afterPaint(layOutAndReveal), reducedMotion ? 0 : relocationPause)
    } else if (previous !== 'hidden') {
      // Clear the outgoing surface before changing the visible window's bounds.
      afterPaint(layOutAndReveal)
    } else {
      layOutAndReveal()
    }
    return () => {
      disposed = true
      clearTimeout(timer)
      cancelAnimationFrame(paint)
      if (waitForResize) window.removeEventListener('resize', waitForResize)
    }
  }, [edge, mode, hoverSize, triggerThickness, interactive, trackHover, activation, relocation, phase, verticalDragging,
    verticalPosition, panelHeight, locationHint, fullscreenProtection, prefs.displayId])
  const showPanel = useCallback(async () => {
    if (!await canOpenPanel()) return
    setClosing(false)
    open(true)
  }, [canOpenPanel])
  const playRelocationSound = useEffectEvent((effect: 'expand' | 'retract') => playEdgeSound(effect))
  useEffect(() => {
    if (phase !== 'retracting' && phase !== 'revealing') return
    const retracting = phase === 'retracting'
    playRelocationSound(retracting ? 'retract' : 'expand')
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const duration = retracting ? relocationRetract : relocationReveal
    const timer = window.setTimeout(() => {
      setRelocation((move) => retracting && move ? { ...move, phase: 'relocating' } : null)
    }, reducedMotion ? 0 : duration)
    return () => clearTimeout(timer)
  }, [phase])
  const finishClosing = useEffectEvent(() => {
    if (settingsWorkspace) showPrayers()
    setPinned(false)
    collapse()
  })
  useEffect(() => {
    if (!closing || phase) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => finishClosing(), reducedMotion ? 0 : retractDuration)
    return () => clearTimeout(timer)
  }, [closing, phase])
  useEffect(() => {
    if (!settingsWorkspace || phase || verticalDragging || previewingBounds) settingsPointerEntered.current = false
    if (!canPaint || fullscreenBlocked || closing || phase || draggingSlider || previewingBounds || selectMenuOpen
      || pointer?.mode !== mode || !trackHover) return
    if (mode === 'panel' && settingsWorkspace) {
      // Wait for entry when Settings was opened from the tray or moved to another edge.
      if (pointer.inside) settingsPointerEntered.current = true
      if (!settingsPointerEntered.current) return
    } else if (interactive) {
      return
    }
    const timer = mode === 'handle' && pointer.inside ? window.setTimeout(showPanel, prefs.delay)
      : mode === 'panel' && !pointer.inside ? window.setTimeout(() => setClosing(true), exitGrace)
      : undefined
    return () => clearTimeout(timer)
  }, [pointer, mode, interactive, canPaint, closing, phase, fullscreenBlocked, prefs.delay, showPanel, settingsWorkspace, trackHover, selectMenuOpen,
    draggingSlider, verticalDragging, previewingBounds])
  const alertName = alert && (ar ? arabicPrayers[alert.name] : alert.name)
  const reminder = alert && <button key={alert.instant} type="button" className={'reminder ' + alert.name}
    data-leaving={alertLeaving} onClick={() => setAlertLeaving(true)}
    aria-label={ar ? `إغلاق تذكير ${alertName}، ${alert.time}` : `Dismiss ${alertName} reminder, ${alert.time}`}>
    <img className="reminder-art" src={prayerArtwork[alert.name]} alt="" />
    <span className="reminder-copy">
      <small>{ar ? 'حان وقت الصلاة' : 'Time to pray'}</small>
      <span className="reminder-details">
        <strong>{alertName}</strong>
        <time><bdi>{alert.time}</bdi></time>
      </span>
    </span>
    <span className="reminder-dismiss" aria-hidden="true">×</span>
  </button>
  return <div className={['edge', edge, mode, closing && !phase ? 'closing' : ''].join(' ')}
    data-relocation={phase} data-fullscreen-blocked={fullscreenBlocked && (mode === 'handle' || mode === 'panel')}
    dir={ar ? 'rtl' : 'ltr'} style={{
      '--edge-radius': `${prefs.radius}px`, '--retract-duration': `${retractDuration}ms`,
      '--reminder-duration': `${reminderDuration}ms`, '--reminder-exit-duration': `${reminderExitDuration}ms`,
      '--relocation-retract': `${relocationRetract}ms`, '--relocation-reveal': `${relocationReveal}ms`,
    } as CSSProperties}
    onClickCapture={({ target }) => {
      if (!(target instanceof Element)) return
      const button = target.closest('button')
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true'
        || button.getAttribute('aria-pressed') === 'true' || button.getAttribute('role') === 'tab') return
      const feedback = button.dataset.uiSound
      if (feedback === 'none') return
      if (feedback === 'tab' || feedback === 'enable' || feedback === 'disable') playEdgeSound(feedback)
      else playEdgeSound('press')
    }}
    onPointerDownCapture={({ target }) => {
      if (target instanceof HTMLSelectElement) setSelectMenuOpen(true)
    }}
    onBlurCapture={({ target }) => {
      if (target instanceof HTMLSelectElement) setSelectMenuOpen(false)
    }}
    onChangeCapture={({ target }) => {
      if (target instanceof HTMLSelectElement) {
        setSelectMenuOpen(false)
        playEdgeSound('select')
      }
      if (target instanceof HTMLInputElement && target.type === 'checkbox') {
        playEdgeSound(target.checked ? 'enable' : 'disable', Boolean(target.closest('[data-sound-preference]')))
      }
    }}>
    {mode==='handle' && canPaint && <button className="grip" data-engaged={locationHint && pointer?.mode === 'handle' && pointer.nearEdge}
      disabled={fullscreenBlocked} data-ui-sound="none" aria-label={ar ? 'فتح سجدة' : 'Open Sajda'} onClick={() => {
      void showPanel()
      setPinned(false)
    }}/>}
    {mode==='panel' && canPaint && <main ref={frame} tabIndex={-1} className="app-window" data-theme={theme}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && selectMenuOpen) {
          setSelectMenuOpen(false)
          return
        }
        if (event.key !== 'Escape' || event.defaultPrevented || phase) return
        if (back) {
          if (view !== 'settings') playEdgeSound('tab')
          back()
        } else {
          close()
        }
      }}>
      {workspace && <Chrome ar={ar} settings={settingsWorkspace}
        close={settingsWorkspace ? () => navigate(showPrayers) : close} />}
      {reminder && <div className="edge-notice" role="status">{reminder}</div>}
      <div ref={content} key={view} tabIndex={settingsView ? undefined : 0}
        className={`panel-content ${settingsView ? 'settings-content' : workspace ? 'workspace-content view-content' : 'prayer-content view-content'}`}>
        {workspace ? renderWorkspace((section) => <EdgePicker section={section} ar={ar} prefs={prefs} displays={displays} visibleEdge={edge === 'off' ? lastEdge : edge}
          moving={Boolean(phase)} onChange={updatePrefs} onSliderDrag={setDraggingSlider}
          tick={playSliderTick} />, () => playEdgeSound('tab'))
          : renderPrayers(now, () => navigate(showSettings))}
      </div>
    </main>}
    {mode==='alert' && canPaint && <div className="toast" role="status">{reminder}</div>}
  </div>
}
