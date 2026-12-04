import { arabicPrayers, localDate, nextPrayer, prayerTimeOffset, type Prayer, type Schedule } from './prayers'
import { prayerArtwork } from './prayerArtwork'
import locationIcon from './assets/lucide-map-pin.svg'
import settingsIcon from './assets/lucide-settings.svg'

type Props = {
  ar: boolean
  city: string
  timezone: string
  schedule: Schedule
  now: number
  offline: boolean
  loading: boolean
  openSettings: () => void
  retry: () => void
}

export function PrayerPanel({ ar, city, timezone, schedule, now, offline, loading, openSettings, retry }: Props) {
  const today = localDate(now, timezone)
  const prayers = schedule.prayers.filter((prayer) => prayer.date === today)
  const next = nextPrayer(schedule, now, timezone)
  const offset = next ? prayerTimeOffset(schedule.prayers, next, now) : null
  const displayedPrayer = offset?.prayer
  if (displayedPrayer && displayedPrayer.date < today) prayers.unshift(displayedPrayer)
  if (displayedPrayer && displayedPrayer.date > today) prayers.push(displayedPrayer)
  const approaching = next && offset?.mode === 'remaining' && Date.parse(next.instant) - now <= 45 * 60_000
  const prayerName = (name: Prayer) => ar ? arabicPrayers[name] : name
  const dayLabel = (date: string) => {
    if (date === today) return ''
    return ` · ${date < today ? (ar ? 'أمس' : 'Yesterday') : (ar ? 'غدًا' : 'Tomorrow')}`
  }
  const timerLabel = offset?.mode === 'elapsed'
    ? (ar ? 'الوقت منذ الصلاة السابقة' : 'Time since previous prayer')
    : (ar ? 'الوقت المتبقي' : 'Time remaining')
  const localTime = new Intl.DateTimeFormat(ar ? 'ar' : 'en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit',
  }).format(now)
  return <div className="prayer-view">
    <div className="prayer-toolbar">
      <span className="prayer-city" title={city}><img src={locationIcon} alt="" /><bdi>{city}</bdi></span>
      <div className="prayer-clock" dir="ltr">
        <time className="caption local-time">{localTime}</time>
        <button type="button" className="icon" data-ui-sound="none" onClick={openSettings}
          aria-label={ar ? 'الإعدادات' : 'Settings'}>
          <img src={settingsIcon} alt="" />
        </button>
      </div>
    </div>

    {displayedPrayer && offset ? <section className="prayer-hero">
      <img className="prayer-art" src={prayerArtwork[displayedPrayer.name]} alt="" />
      <div className="prayer-hero-details">
        <p className="prayer-kicker">{offset.mode === 'elapsed'
          ? (ar ? 'الصلاة السابقة' : 'Previous prayer')
          : (ar ? 'الصلاة القادمة' : 'Next prayer')}</p>
        <h1>{prayerName(displayedPrayer.name)}</h1>
        <p className="prayer-countdown" role="timer" data-approaching={approaching || undefined}
          aria-label={timerLabel}>
          <bdi dir="ltr">{offset.text}</bdi>
        </p>
        <p className="scheduled-time caption">
          <time dir="ltr" dateTime={displayedPrayer.instant}>{displayedPrayer.time}</time>
          {dayLabel(displayedPrayer.date)}
        </p>
      </div>
    </section> : <section className="prayer-unavailable" role="status">
      <h1>{loading ? (ar ? 'جارٍ تحميل المواقيت…' : 'Loading prayer times…')
        : (ar ? 'المواقيت غير متاحة' : 'Schedule unavailable')}</h1>
      {!loading && <button className="action secondary" onClick={retry}>{ar ? 'إعادة المحاولة' : 'Retry'}</button>}
    </section>}

    {!!prayers.length && <ul className="prayer-times" aria-label={ar ? 'مواقيت الصلاة' : 'Prayer times'}>
      {prayers.map((prayer) => <li key={`${prayer.date}-${prayer.name}`}
        aria-current={displayedPrayer?.instant === prayer.instant ? 'true' : undefined}>
        <span className="prayer-row-name">
          {prayerName(prayer.name)}{prayer.date !== today && <small>{dayLabel(prayer.date)}</small>}
        </span>
        {offset?.prayer.instant === prayer.instant && <span className="prayer-time-offset" dir="ltr" role="timer"
          data-approaching={approaching || undefined}
          aria-label={timerLabel}>
          {offset.text}
        </span>}
        <time dir="ltr" dateTime={prayer.instant}>{prayer.time}</time>
      </li>)}
    </ul>}

    {offline && <p className="prayer-offline caption" role="status">
      {ar ? 'غير متصل · مواقيت محفوظة' : 'Offline · Using saved times'}
    </p>}
  </div>
}
