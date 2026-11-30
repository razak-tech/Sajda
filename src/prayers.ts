export type Prayer = 'Fajr' | 'Dhuhr' | 'Asr' | 'Maghrib' | 'Isha'

export type Occurrence = {
  name: Prayer
  date: string
  time: string
  instant: string
}

export type Schedule = { fetched_at: string; prayers: Occurrence[] }

export const arabicPrayers: Record<Prayer, string> = {
  Fajr: 'الفجر', Dhuhr: 'الظهر', Asr: 'العصر', Maghrib: 'المغرب', Isha: 'العشاء',
}

export function localDate(now: number, timezone: string) {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const part = (name: string) => date.find(({ type }) => type === name)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function nextPrayer(schedule: Schedule | null, now: number, timezone: string) {
  const today = localDate(now, timezone)
  const lastToday = schedule?.prayers.find(({ date, name }) => date === today && name === 'Isha')
  if (!lastToday) return null
  const next = schedule?.prayers.find(({ instant }) => Date.parse(instant) > now)
  if (!next) return null
  const tomorrow = new Date(`${today}T00:00:00Z`)
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  if (next.date !== today && next.date !== tomorrow.toISOString().slice(0, 10)) return null
  return { ...next, tomorrow: next.date !== today }
}

function formatDuration(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, '0')).join(':')
}

export function prayerTimeOffset(prayers: Occurrence[], next: Occurrence, now: number) {
  const previous = prayers.reduce<Occurrence | null>((latest, prayer) =>
    Date.parse(prayer.instant) <= now && (!latest || Date.parse(prayer.instant) > Date.parse(latest.instant))
      ? prayer : latest, null)
  const remainingMs = Date.parse(next.instant) - now
  if (previous) {
    const elapsedMs = now - Date.parse(previous.instant)
    const overnight = previous.name === 'Isha' && next.name === 'Fajr'
    const showElapsed = overnight ? elapsedMs <= 4 * 60 * 60 * 1000 : elapsedMs < remainingMs
    if (showElapsed) {
      return { prayer: previous, text: `+ ${formatDuration(Math.floor(elapsedMs / 1000))}`, mode: 'elapsed' as const }
    }
  }
  return { prayer: next, text: `- ${formatDuration(Math.max(0, Math.ceil(remainingMs / 1000)))}`, mode: 'remaining' as const }
}
