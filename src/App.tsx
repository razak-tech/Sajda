import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Edge } from './Edge'
import { CityPicker } from './CityPicker'
import { LanguagePicker } from './LanguagePicker'
import { PrayerPanel } from './PrayerPanel'
import { StartupSwitch } from './StartupSwitch'
import { cityLabel, type City, type Language } from './cities'
import type { Schedule } from './prayers'
import { themes, type Theme } from './themes'

type View = 'prayers' | 'setup' | 'startup' | 'settings' | 'picker' | 'setup-load' | 'change-load'
type Location = { city: City; schedule: Schedule }
const reminderSounds = [
  { id: 'chime', en: 'Chime', ar: 'جرس' },
  { id: 'soft', en: 'Soft', ar: 'نغمة هادئة' },
  { id: 'deep-chime', en: 'Deep Chime', ar: 'جرس عميق' },
  { id: 'level-up', en: 'Level Up', ar: 'ترقية' },
  { id: 'notification', en: 'Notification', ar: 'إشعار' },
  { id: 'glass', en: 'Glass', ar: 'رنين زجاجي' },
  { id: 'echo', en: 'Echo', ar: 'صدى' },
  { id: 'warm-bell', en: 'Warm Bell', ar: 'جرس دافئ' },
  { id: 'bright-ping', en: 'Bright Ping', ar: 'رنين صافٍ' },
  { id: 'gentle-rise', en: 'Gentle Rise', ar: 'نغمة صاعدة' },
  { id: 'silent', en: 'Silent', ar: 'صامت' },
] as const
type Sound = (typeof reminderSounds)[number]['id']
const settingsSections = [
  { id: 'appearance', en: 'Appearance', ar: 'المظهر' },
  { id: 'behavior', en: 'Behavior', ar: 'السلوك' },
  { id: 'personal', en: 'Personal', ar: 'شخصي' },
] as const
type SettingsSection = (typeof settingsSections)[number]['id']
type Detection = { phase: 'idle' | 'loading' | 'failed' } | { phase: 'found'; city: City }
type Snapshot = {
  location: Location | null
  language: Language
  offline: boolean
  refreshing: boolean
  startup: boolean
  setup_city: City | null
  sound: Sound
  revision: number
}

function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const heading = useId()
  return <section className="settings-group" aria-labelledby={heading}>
    <h2 id={heading}>{title}</h2>
    <div className="settings-card settings-rows">{children}</div>
  </section>
}

export function App() {
  const [view, setView] = useState<View>(() => isTauri() ? 'prayers' : 'setup')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance')
  const [language, setLanguage] = useState<Language>('en')
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('sajda.theme')
    return themes.find(({ id }) => id === saved)?.id
      ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  })
  const [active, setActive] = useState<Location | null>(null)
  const [candidate, setCandidate] = useState<City | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [offline, setOffline] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [preferenceError, setPreferenceError] = useState(false)
  const [startup, setStartup] = useState(false)
  const [startupChoice, setStartupChoice] = useState(false)
  const [savingStartup, setSavingStartup] = useState(false)
  const [sound, setSound] = useState<Sound>('chime')
  const [savingSound, setSavingSound] = useState(false)
  const [detection, setDetection] = useState<Detection>({ phase: 'idle' })
  const [ready, setReady] = useState(!isTauri())
  const request = useRef(0)
  const revision = useRef(-1)
  const ar = language === 'ar'
  const errorLabel = ar ? 'إعادة المحاولة' : 'Retry'
  const changeLabel = ar ? 'تغيير المدينة' : 'Change city'
  const detectLabel = ar ? 'اكتشاف مدينتي تلقائيًا' : 'Detect my city automatically'
  const cancelLabel = ar ? 'إلغاء' : 'Cancel'
  const sectionIndex = settingsSections.findIndex(({ id }) => id === settingsSection)
  const selectedTheme = themes.find(({ id }) => id === theme) ?? themes[0]

  function selectSettingsSection(section: SettingsSection, playTab: () => void) {
    if (section === settingsSection) return
    setSettingsSection(section)
    playTab()
  }

  function navigateSettingsTabs(event: KeyboardEvent<HTMLDivElement>, playTab: () => void) {
    const count = settingsSections.length
    let next = sectionIndex
    switch (event.key) {
      case 'ArrowLeft': next += ar ? 1 : -1; break
      case 'ArrowRight': next += ar ? -1 : 1; break
      case 'Home': next = 0; break
      case 'End': next = count - 1; break
      default: return
    }
    event.preventDefault()
    const section = settingsSections[(next + count) % count]
    selectSettingsSection(section.id, playTab)
    event.currentTarget.querySelector<HTMLButtonElement>(`#settings-tab-${section.id}`)?.focus()
  }

  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    const listener = listen<Snapshot>('state-changed', ({ payload }) => applySnapshot(payload))
    void listener.then(() => invoke<Snapshot>('get_state')).then((snapshot) => {
      if (disposed) return
      applySnapshot(snapshot)
      if (snapshot.location) return
      if (snapshot.setup_city) void load(snapshot.setup_city, true)
      else setView('setup')
    }).catch(() => {
      if (!disposed) {
        setView('setup')
        setPreferenceError(true)
      }
    }).finally(() => {
      if (!disposed) setReady(true)
    })
    return () => {
      disposed = true
      void listener.then((stop) => stop()).catch(() => undefined)
    }
  }, [])

  useLayoutEffect(() => {
    document.documentElement.lang = language
    document.documentElement.dir = ar ? 'rtl' : 'ltr'
  }, [language, ar])

  function applySnapshot(snapshot: Snapshot) {
    if (snapshot.revision <= revision.current) return
    revision.current = snapshot.revision
    setActive(snapshot.location)
    setLanguage(snapshot.language)
    setOffline(snapshot.offline)
    setRefreshing(snapshot.refreshing)
    setStartup(snapshot.startup)
    setSound(snapshot.sound)
  }

  async function detect() {
    setDetection({ phase: 'loading' })
    try {
      const city = await invoke<City>('detect_city')
      setDetection({ phase: 'found', city })
    } catch {
      setDetection({ phase: 'failed' })
    }
  }

  function selectSetupCity(city: City) {
    setCandidate(city)
    setStartupChoice(startup)
    setView('startup')
  }

  async function chooseSound(choice: Sound) {
    if (!isTauri()) {
      setSound(choice)
      return
    }
    setSavingSound(true)
    try {
      applySnapshot(await invoke<Snapshot>('save_sound', { sound: choice }))
      setPreferenceError(false)
    } catch {
      setPreferenceError(true)
    } finally {
      setSavingSound(false)
    }
  }

  async function chooseLanguage(language: Language) {
    if (!isTauri()) {
      setLanguage(language)
      return
    }
    try {
      await invoke('save_language', { language })
      setPreferenceError(false)
    } catch {
      setPreferenceError(true)
    }
  }

  async function saveStartup(enabled: boolean, city: City | null = null) {
    setSavingStartup(true)
    try {
      const snapshot = await invoke<Snapshot>('save_startup', { enabled, setupCity: city })
      applySnapshot(snapshot)
      setPreferenceError(false)
      if (city) void load(city, true)
    } catch {
      setPreferenceError(true)
    } finally {
      setSavingStartup(false)
    }
  }

  async function load(city: City, setup: boolean) {
    const id = ++request.current
    setCandidate(city)
    setFailed(false)
    setLoading(true)
    setView(setup ? 'setup-load' : 'change-load')
    try {
      const schedule = await invoke<Schedule>('load_schedule', { city })
      if (request.current !== id) return
      setCommitting(true)
      const snapshot = await invoke<Snapshot>('save_location', { location: { city, schedule } })
      applySnapshot(snapshot)
      setDetection({ phase: 'idle' })
      setView((current) => setup || current === 'prayers' ? 'prayers' : 'settings')
    } catch {
      if (request.current === id) setFailed(true)
    } finally {
      if (request.current === id) {
        setLoading(false)
        setCommitting(false)
      }
    }
  }

  async function cancel() {
    if (!active && view === 'setup-load') {
      try {
        await invoke('clear_setup')
      } catch {
        setPreferenceError(true)
        return
      }
    }
    ++request.current
    setCandidate(null)
    setFailed(false)
    setLoading(false)
    setView(active ? 'settings' : 'setup')
  }

  function showPrayers() {
    setView((current) => current === 'settings' || current === 'picker' || current === 'change-load' ? 'prayers' : current)
  }

  function showSettings() {
    setView((current) => current === 'prayers' ? 'settings' : current)
  }

  const locationDetection = (setup: boolean) => isTauri() && <div className="detection">
    {detection.phase === 'loading' && <p className="caption" role="status">{ar ? 'جارٍ اقتراح المدينة حسب اتصال الإنترنت…' : 'Finding a city from your internet connection…'}</p>}
    {detection.phase === 'found' && <>
      <p className="caption">{ar ? 'المدينة المقترحة' : 'Suggested city'} · <bdi>{cityLabel(detection.city, language)}</bdi></p>
      <button className="action secondary" onClick={() => setup ? selectSetupCity(detection.city) : void load(detection.city, false)}>
        {ar ? 'استخدام هذه المدينة' : 'Use this city'}
      </button>
    </>}
    {detection.phase === 'failed' && <p className="caption" role="status">
      {ar ? 'تعذّر تحديد المدينة تلقائيًا. يمكنك البحث عنها يدويًا.' : 'Automatic detection failed. You can search for your city manually.'}
    </p>}
    {detection.phase !== 'loading' && detection.phase !== 'found' && <>
      <p className="caption">{ar
        ? 'يستخدم الاكتشاف التلقائي عنوان IP العام عبر ipapi.co لاقتراح مدينة تقريبية.'
        : 'Automatic detection uses your public IP via ipapi.co to suggest an approximate city.'}</p>
      {setup && <button className="action secondary" onClick={() => void detect()}>{detectLabel}</button>}
    </>}
  </div>

  const back = view === 'settings' ? showPrayers
    : view === 'picker' || (view === 'change-load' && !committing) ? () => void cancel()
    : undefined

  return <Edge ar={ar} ready={ready} hasLocation={Boolean(active)} view={view} theme={theme} back={back}
    showSettings={showSettings} showPrayers={showPrayers}
    renderPrayers={(now, openSettings) => active && <PrayerPanel ar={ar}
      city={cityLabel(active.city, language)} timezone={active.city.timezone} schedule={active.schedule}
      now={now} offline={offline} openSettings={openSettings}
      loading={refreshing} retry={() => void invoke('refresh_schedule').catch(() => undefined)} />}
    renderWorkspace={(renderEdgeSettings, playTab) => <>
    {preferenceError && <p className="notice error" role="alert">
      {ar ? 'تعذّر حفظ التفضيلات أو قراءتها.' : 'Couldn’t save or read your preferences.'}
    </p>}
    {ready && view === 'setup' && <>
      <p className="note">{ar ? 'الإعداد · ١ من ٣' : 'SETUP / 1 OF 3'}</p>
      <h1>{ar ? 'اختر مدينتك' : 'Choose your city'}</h1>
      <p className="description">{ar ? 'مواقيت الصلاة حسب التوقيت المحلي لمدينتك.' : 'Prayer times in your city’s local time.'}</p>
      <section className="settings-card setup-section" aria-label={ar ? 'اللغة' : 'Language'}>
        <LanguagePicker language={language} select={(choice) => void chooseLanguage(choice)} />
      </section>
      <div className="setup-options">
        <section className="settings-card setup-section">
          <h2>{ar ? 'البحث عن مدينة' : 'Find a city'}</h2>
          <CityPicker key={language} language={language} select={selectSetupCity} />
        </section>
        {isTauri() && <section className="settings-card setup-section">
          <h2>{ar ? 'الموقع التقريبي' : 'Approximate location'}</h2>
          {locationDetection(true)}
        </section>}
      </div>
    </>}
    {view === 'startup' && candidate && <>
      <p className="note">{ar ? 'الإعداد · ٢ من ٣' : 'SETUP / 2 OF 3'}</p>
      <h1>{ar ? 'ابدأ مع ويندوز' : 'Start with Windows'}</h1>
      <p className="description">{ar ? 'شغّل سجدة تلقائيًا عند تسجيل الدخول لتبقى التذكيرات فعّالة في الخلفية.'
        : 'Launch Sajda at sign-in to keep prayer reminders running in the background.'}</p>
      <StartupSwitch ar={ar} enabled={startupChoice} disabled={savingStartup} change={setStartupChoice} />
      <p className="notice">{ar ? 'المدينة المختارة: ' : 'Selected city: '}<bdi>{cityLabel(candidate, language)}</bdi></p>
      <button className="action" disabled={savingStartup} onClick={() => void saveStartup(startupChoice, candidate)}>
        {ar ? 'متابعة' : 'Continue'}
      </button>
      <button className="action secondary" disabled={savingStartup} onClick={() => void cancel()}>
        {ar ? 'تغيير المدينة ←' : '← Change city'}
      </button>
    </>}
    {view === 'settings' && active && <>
        <div className="settings-menu" role="tablist" aria-label={ar ? 'أقسام الإعدادات' : 'Settings sections'}
          onKeyDown={(event) => navigateSettingsTabs(event, playTab)}
          style={{ '--active-tab': sectionIndex, '--tab-count': settingsSections.length } as CSSProperties}>
          {settingsSections.map((section) => <button key={section.id} role="tab" id={`settings-tab-${section.id}`}
            aria-selected={settingsSection === section.id} aria-controls={`settings-panel-${section.id}`}
            tabIndex={settingsSection === section.id ? 0 : -1}
            onClick={() => selectSettingsSection(section.id, playTab)}>
            {ar ? section.ar : section.en}
          </button>)}
        </div>
        {settingsSections.filter(({ id }) => id !== settingsSection).map(({ id }) =>
          <div key={id} role="tabpanel" id={`settings-panel-${id}`} aria-labelledby={`settings-tab-${id}`} hidden />)}
        <section className="settings-body" key={settingsSection} role="tabpanel" tabIndex={0}
          id={`settings-panel-${settingsSection}`} aria-labelledby={`settings-tab-${settingsSection}`}>
          <div className="settings-groups view-content">
            {settingsSection === 'appearance' && <>
              <SettingsGroup title={ar ? 'السمة' : 'Theme'}>
                <details className="theme-picker">
                  <summary>
                    <span className="theme-swatch" data-theme={theme} aria-hidden="true" />
                    <span>{ar ? selectedTheme.ar : selectedTheme.en}</span>
                  </summary>
                  <div className="theme-options">
                    {themes.map(({ id, en, ar: label }) => <button type="button" key={id} aria-pressed={theme === id}
                      onClick={() => {
                        localStorage.setItem('sajda.theme', id)
                        setTheme(id)
                      }}>
                      <span className="theme-swatch" data-theme={id} aria-hidden="true" />
                      {ar ? label : en}
                    </button>)}
                  </div>
                </details>
              </SettingsGroup>
              <SettingsGroup title={ar ? 'الموضع' : 'Position'}>{renderEdgeSettings('position')}</SettingsGroup>
              <SettingsGroup title={ar ? 'الشكل' : 'Shape'}>{renderEdgeSettings('shape')}</SettingsGroup>
            </>}
            {settingsSection === 'behavior' && <>
              <SettingsGroup title={ar ? 'بدء التشغيل' : 'Startup'}>
                <StartupSwitch ar={ar} enabled={startup} disabled={savingStartup} change={(value) => void saveStartup(value)} />
              </SettingsGroup>
              <SettingsGroup title={ar ? 'الاختصارات والتحويم' : 'Shortcuts & Hover'}>{renderEdgeSettings('hover')}</SettingsGroup>
              <SettingsGroup title={ar ? 'التفعيل' : 'Trigger'}>{renderEdgeSettings('trigger')}</SettingsGroup>
              <SettingsGroup title={ar ? 'الاستجابة' : 'Response'}>{renderEdgeSettings('response')}</SettingsGroup>
            </>}
            {settingsSection === 'personal' && <>
              <SettingsGroup title={ar ? 'المنطقة' : 'Region'}>
                <div className="edge-control">
                  <LanguagePicker language={language} select={(choice) => void chooseLanguage(choice)} />
                </div>
                <div className="edge-control settings-location">
                  <div className="sound-choice">
                    <div className="settings-city">
                      <strong>{ar ? 'المدينة' : 'City'}</strong>
                      <bdi title={cityLabel(active.city, language)}>{cityLabel(active.city, language)}</bdi>
                    </div>
                    <div className="settings-actions">
                      <button className="action secondary" aria-label={changeLabel} onClick={() => setView('picker')}>
                        {ar ? 'تغيير' : 'Change'}
                      </button>
                      {isTauri() && <button className="action secondary" aria-label={detectLabel}
                        disabled={detection.phase === 'loading'} onClick={() => void detect()}>{ar ? 'اكتشاف' : 'Detect'}</button>}
                    </div>
                  </div>
                  {locationDetection(false)}
                </div>
              </SettingsGroup>
              <SettingsGroup title={ar ? 'الأصوات' : 'Sounds'}>
                <div className="sound-choice">
                  <label htmlFor="settings-reminder-sound"><strong>{ar ? 'تذكير الصلاة' : 'Prayer Reminder'}</strong></label>
                  <div className="settings-actions reminder-sound-actions">
                    <select id="settings-reminder-sound" value={sound} disabled={savingSound}
                      onChange={(event) => {
                        const selected = reminderSounds.find(({ id }) => id === event.target.value)
                        if (selected) void chooseSound(selected.id)
                      }}>
                      {reminderSounds.map(({ id, en, ar: label }) =>
                        <option key={id} value={id}>{ar ? label : en}</option>)}
                    </select>
                    <button className="action secondary preview-sound" disabled={savingSound || sound === 'silent'}
                      aria-label={ar ? 'استمع إلى تذكير الصلاة' : 'Preview prayer reminder'}
                      onClick={() => void invoke('preview_sound', { sound }).catch(() => setPreferenceError(true))}>
                      <span aria-hidden="true">▶</span>
                    </button>
                  </div>
                </div>
                {renderEdgeSettings('sounds')}
              </SettingsGroup>
            </>}
          </div>
        </section>
    </>}
    {view === 'picker' && active && <>
      <h1>{changeLabel}</h1>
      <p className="notice">{ar ? 'تبقى مواقيت مدينتك الحالية وتذكيراتها فعّالة حتى تجهز المواقيت الجديدة.'
        : `${active.city.name}’s times and reminders stay active until your new schedule is ready.`}</p>
      <CityPicker language={language} select={(city) => void load(city, false)} />
      <button className="action secondary" onClick={cancel}>{cancelLabel}</button>
    </>}
    {(view === 'setup-load' || view === 'change-load') && candidate && <>
      {view === 'setup-load' && <p className="note">{ar ? 'الإعداد · ٣ من ٣' : 'SETUP / 3 OF 3'}</p>}
      <h1>{view === 'change-load' ? changeLabel : ar ? 'مواقيتك، جاهزة قريبًا' : 'Your times, almost ready'}</h1>
      {active && <p className="notice">{ar ? 'تبقى مواقيت مدينتك الحالية وتذكيراتها فعّالة حتى تجهز المواقيت الجديدة.'
        : `${active.city.name}’s times and reminders stay active until your new schedule is ready.`}</p>}
      <h2><bdi>{cityLabel(candidate, language)}</bdi></h2>
      {!active && <p className="caption">{ar
        ? `البدء مع ويندوز: ${startup ? 'مفعّل' : 'متوقف'}`
        : `Start with Windows: ${startup ? 'On' : 'Off'}`}</p>}
      {!active && <p className="notice">{ar ? 'طريقة الحساب الافتراضية لمزوّد المواقيت.' : 'Using the provider’s default calculation method.'}</p>}
      {loading && <h2 role="status">{ar ? 'جارٍ تحميل مواقيت الصلاة…' : 'Loading prayer times…'}</h2>}
      {loading && !active && <p className="caption">{ar ? 'سنفتح سجدة عند اكتمال التحميل.' : 'Sajda will open when your schedule is ready.'}</p>}
      {failed && <>
        <p role="alert" className="notice error">{active
          ? (ar ? 'تعذّر تحميل المواقيت الجديدة. بقيت مدينتك الحالية كما هي.' : `Couldn’t load the new times. ${active.city.name} is still your current city.`)
          : (ar ? 'تعذّر تحميل المواقيت. اتصل بالإنترنت ثم أعد المحاولة.' : 'Couldn’t load prayer times. Connect to the internet and try again.')}</p>
        <button className="action" autoFocus onClick={() => void load(candidate, !active)}>{errorLabel}</button>
      </>}
      {(active || failed) && <button className="action secondary" disabled={committing} onClick={cancel}>{active ? cancelLabel : changeLabel}</button>}
    </>}
  </>} />
}
