// The saved model file takes its extension from the Civitai file name. Civitai's uploader
// offers .ckpt .pt .safetensors .sft .bin .gguf .onnx (weights), .yaml .yml .json .txt (config) and .zip (archive);
// files[].metadata.format is SafeTensor | PickleTensor | GGUF | Diffusers | Core ML | ONNX | Other and files[].type
// Model | Pruned Model | VAE | Config | Archive | Training Data | ... (developer.civitai.com reference and the
// civitai/civitai source). Only the uploader screens the extension, so the name is untrusted: the
// extension must be ^[a-z0-9]{1,12}$ after lower-casing and must not be a type Windows runs or scripts.

const SAFE_EXTENSION_RE = /^[a-z0-9]{1,12}$/

const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'com', 'bat', 'cmd', 'scr', 'pif', 'cpl', 'msi', 'msp', 'mst', 'msc', 'dll', 'ocx', 'sys', 'drv', 'lnk', 'url',
  'scf', 'inf', 'reg', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'wsc', 'hta', 'jar', 'appx',
  'appxbundle', 'msix', 'msixbundle', 'application', 'gadget', 'xll', 'chm', 'sh', 'py', 'pyw',
  // More types Windows runs or opens as code, and disk images (mounting skips Mark-of-the-Web).
  'vb', 'ws', 'sct', 'shs', 'msh', 'ps1xml', 'psc1', 'cab', 'msu', 'appinstaller', 'website', 'xbap', 'iso', 'img', 'vhd',
  'vhdx', 'html', 'htm', 'mht', 'mhtml', 'xht', 'xhtml', 'svg', 'mjs', 'cjs', 'settingcontent'
])

type SavedModelExtension = { ok: true; ext: string } | { ok: false; ext: string }

/** The extension to save `fileName` under, or the refused extension (lower-cased, unsafe characters as '?'). */
export function savedModelExtension(fileName: string): SavedModelExtension {
  const name = typeof fileName === 'string' ? fileName.trim() : ''
  if (!name.includes('.')) return { ok: true, ext: 'safetensors' }
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (SAFE_EXTENSION_RE.test(ext) && !EXECUTABLE_EXTENSIONS.has(ext)) return { ok: true, ext }
  return { ok: false, ext: ext.replace(/[^a-z0-9]/g, '?').slice(0, 16) || '?' }
}
