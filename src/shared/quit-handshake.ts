// The quit handshake between main and the renderer. Main sends `app:quitRequest`
// with a request id; the renderer flushes pending Settings edits and replies on `app:quitReply` with its dirty
// editors and the dialog strings in its locale.

export const QUIT_REQUEST_CHANNEL = 'app:quitRequest'
export const QUIT_REPLY_CHANNEL = 'app:quitReply'

export interface QuitDialogText {
  title: string
  message: string
  detail: string
  goBack: string
  quitWithoutSaving: string
}

export interface QuitRendererReply {
  dirty: Array<{ id: string; label: string }>
  dialog?: Partial<QuitDialogText>
}
