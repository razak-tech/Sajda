export const themes = [
  { id: 'light', en: 'Light', ar: 'فاتح' },
  { id: 'dark', en: 'Dark', ar: 'داكن' },
  { id: 'sand', en: 'Sand', ar: 'رملي' },
  { id: 'mint', en: 'Mint', ar: 'نعناعي' },
  { id: 'lavender', en: 'Lavender', ar: 'خزامى' },
  { id: 'midnight', en: 'Midnight', ar: 'منتصف الليل' },
  { id: 'ember', en: 'Ember', ar: 'جمري' },
  { id: 'ocean', en: 'Ocean', ar: 'محيطي' },
] as const

export type Theme = (typeof themes)[number]['id']
