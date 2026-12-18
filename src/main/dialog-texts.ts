import { mainDialogTexts, type MainDialogTexts } from '../shared/main-dialog-texts'
import { getSettings } from './settings-store'

// The native dialog texts in the UI language. Every dialog site calls
// this when it shows the dialog (after the startup settings repair, so the store opens a repaired file or defaults);
// a read-only or failed settings load gives the stored or default locale, and any throw gives en.
export function dialogTexts(): MainDialogTexts {
  try {
    return mainDialogTexts(getSettings().locale)
  } catch {
    return mainDialogTexts('en')
  }
}
