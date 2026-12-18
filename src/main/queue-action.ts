// Background `download:queue` sends wait up to a second (DownloadQueue.sendQueueState). A handler wrapped
// here is a user action: the waiting queue state goes out as soon as it returns (also after a throw or an async end).
import type { IpcMainInvokeEvent } from 'electron'

type QueueActionContext = { readonly downloadQueue: { flushQueueState(): void } }

export function queueAction<A extends unknown[], R>(
  ctx: QueueActionContext,
  listener: (event: IpcMainInvokeEvent, ...args: A) => R
): (event: IpcMainInvokeEvent, ...args: A) => R {
  return (event, ...args) => {
    let settlesLater = false
    try {
      const result = listener(event, ...args)
      if (result instanceof Promise) {
        settlesLater = true
        return result.finally(() => ctx.downloadQueue.flushQueueState()) as R
      }
      return result
    } finally {
      if (!settlesLater) ctx.downloadQueue.flushQueueState()
    }
  }
}
