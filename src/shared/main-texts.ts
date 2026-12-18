// The main-process texts in every UI language (main has no i18n): the tray menu,
// its tooltip and the tray balloons. Chosen by `settings.locale`; en, lt and pl have the same keys and `{name}`
// placeholders. Balloon titles stay within 63 characters, bodies within 255 (Windows limits).
import { normalizeLocale, type AppLocale } from './locale'

const EN = {
  trayShow: 'Show',
  trayQuit: 'Quit',
  trayTooltip: 'Night Harvest',
  trayHintTitle: 'Night Harvest is still running',
  trayHintBody: 'The window is hidden in the tray and downloads continue. To exit, right-click the tray icon and choose Quit.',
  idleTitle: 'Downloads finished',
  idleBody: 'Downloaded: {downloaded}. Failed: {failed}.',
  diskFullTitle: 'Downloads paused: the disk is full',
  diskFullBody: 'Free up space on the output drive, then resume downloads in the app.',
  outputMissingTitle: 'Downloads paused: output folder not available',
  outputMissingBody: 'Reconnect the output drive or folder, then resume downloads in the app.'
}

export type MainTexts = typeof EN

export const MAIN_TEXTS: Record<AppLocale, MainTexts> = {
  en: EN,
  lt: {
    trayShow: 'Rodyti',
    trayQuit: 'Išeiti',
    trayTooltip: 'Night Harvest',
    trayHintTitle: 'Night Harvest toliau veikia fone',
    trayHintBody: 'Langas paslėptas į tray, atsisiuntimai tęsiasi. Norėdami išeiti, dešiniuoju pelės mygtuku spustelėkite tray ikoną ir pasirinkite „Išeiti“.',
    idleTitle: 'Atsisiuntimai baigti',
    idleBody: 'Atsisiųsta: {downloaded}. Nepavyko: {failed}.',
    diskFullTitle: 'Atsisiuntimai pristabdyti: diskas pilnas',
    diskFullBody: 'Atlaisvinkite vietos išvesties diske, tada programoje tęskite atsisiuntimus.',
    outputMissingTitle: 'Atsisiuntimai pristabdyti: aplankas nepasiekiamas',
    outputMissingBody: 'Vėl prijunkite išvesties diską ar aplanką, tada programoje tęskite atsisiuntimus.'
  },
  // Informal imperative, impersonal past, Polish quotes „…”.
  pl: {
    trayShow: 'Pokaż',
    trayQuit: 'Zakończ',
    trayTooltip: 'Night Harvest',
    trayHintTitle: 'Night Harvest nadal działa w tle',
    trayHintBody: 'Okno jest ukryte w zasobniku systemowym, a pobieranie trwa dalej. Aby zakończyć, kliknij prawym przyciskiem myszy ikonę w zasobniku i wybierz „Zakończ”.',
    idleTitle: 'Pobieranie zakończone',
    idleBody: 'Pobrano: {downloaded}. Nieudane: {failed}.',
    diskFullTitle: 'Pobieranie wstrzymane: dysk jest pełny',
    diskFullBody: 'Zwolnij miejsce na dysku docelowym, a następnie wznów pobieranie w aplikacji.',
    outputMissingTitle: 'Pobieranie wstrzymane: folder docelowy niedostępny',
    outputMissingBody: 'Podłącz ponownie dysk lub folder docelowy, a następnie wznów pobieranie w aplikacji.'
  }
}

/** The texts for a stored locale; anything that is not a UI locale reads en. */
export function mainTexts(locale: unknown): MainTexts {
  return MAIN_TEXTS[normalizeLocale(locale)]
}

/** `{name}` placeholders filled from `vars`; an unknown name stays as written. */
export function formatMainText(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}
