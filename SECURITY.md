# Security notes

Technical notes for people who read or change the code. The [README](README.md) covers using the app.

## How the app is protected

- The window runs sandboxed, with context isolation and without Node.js; a strict Content Security Policy limits what
  the page may load and run. The page reaches the app only through a fixed list of IPC calls.
- Every permission request from the page (camera, notifications, …) is denied. Navigation away from the app and new
  windows are blocked; Civitai links open in your browser, other sites only after you confirm the address.
- The Civitai API key goes only to Civitai over https, is encrypted with your Windows account and is removed from
  every log line.
- Requests name neither the app nor Electron: Chromium requests use the plain Chrome User-Agent and the Civitai
  download call uses the generic one that Node.js sends.

## Chromium switches

The app starts Chromium with two command-line switches, HTTP/2 off and a list of two disabled
features, so three settings below (`src/main/index.ts`). Any change to the list is deliberate. All three date
from the first version of the app; the crashes they work around cannot be reproduced offline,
so none is removed without a supervised overnight run.

- `disable-http2`: Chromium talks HTTP/1.1 only, because HTTP/2 connections dropped during long
  overnight downloads (`ERR_HTTP2_PROTOCOL_ERROR`). Model files were downloaded through Chromium
  then; they are now downloaded by Node.js in the main process, which this switch does not change.
  Today it covers only Chromium's own requests (the window and the preview protocol), so it is the
  first candidate for removal. Trade-off: no request multiplexing, so many small preview requests
  are a little slower.

- `NetworkServiceSandbox` (in `disable-features`): fewer blank-window crashes when Chromium's
  network service restarts on Windows. Trade-off: the network service runs without its Windows
  sandbox, so a flaw in Chromium's network code would be less contained. It is the next candidate
  once an overnight run without it is clean.

- `CalculateNativeWinOcclusion` (in `disable-features`): Chromium does not stop painting a window
  that Windows reports as covered, which avoids a window coming back blank. Trade-off: a covered
  window keeps painting, using a little more CPU and GPU.

## Show in folder

"Show in folder" opens Explorer only for a library folder, a path inside one
(LoRA, checkpoint and tag folders) or a file the library database lists. Anything else is ignored
and one line is logged, without the path.
