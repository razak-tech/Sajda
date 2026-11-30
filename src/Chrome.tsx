import closeIcon from './assets/Close.svg'
import niche from './assets/PrayerNiche.svg'
import sun from './assets/Sun.svg'

export function Chrome({ ar, close, settings }: {
  ar: boolean
  close: () => void
  settings: boolean
}) {
  return <header className="chrome">
    <span className="mark" aria-hidden="true">
      <img className="mark-niche" src={niche} alt="" />
      <img className="mark-sun" src={sun} alt="" />
    </span>
    {settings ? <h1 className="brand">{ar ? 'الإعدادات' : 'Settings'}</h1>
      : <span className="brand">{ar ? 'سجدة' : 'Sajda'}</span>}
    <button className="icon" data-ui-sound={settings ? 'tab' : 'none'} onClick={close}
      aria-label={settings ? (ar ? 'إغلاق الإعدادات' : 'Close settings') : (ar ? 'إغلاق اللوحة' : 'Close panel')}>
      <img src={closeIcon} alt="" />
    </button>
  </header>
}
