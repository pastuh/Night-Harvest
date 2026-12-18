// The app's page needs no web permission (notifications, camera, microphone,
// geolocation, clipboard read, fullscreen, ...), so every request is refused and every check answers false.
// Electron's default grants them all.
import type { Session } from 'electron'

export function installPermissionGuard(ses: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>): void {
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
}
