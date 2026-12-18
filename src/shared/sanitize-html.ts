import DOMPurify from 'dompurify'

/**
 * Sanitizer for Civitai model/version HTML descriptions (third-party content).
 * Policy: formatting tags only; no inline handlers, style, class or id;
 * links and images must be https. Links always open outside the app (main-process URL policy).
 */

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup',
  'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'figure', 'figcaption', 'mark', 'small'
]
const ALLOWED_ATTR = ['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'start']
const HTTPS_URL = /^https:\/\//i

type Purifier = ReturnType<typeof DOMPurify>
let purifier: Purifier | null = null

function getPurifier(): Purifier | null {
  if (purifier) return purifier
  if (typeof window === 'undefined') return null
  const instance = DOMPurify(window)
  if (!instance.isSupported) return null
  instance.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element
    if (el.nodeType !== 1) return
    const tag = el.tagName.toLowerCase()
    // DOMPurify allows data: images by default; the policy is https only.
    if (el.hasAttribute('src') && !HTTPS_URL.test(el.getAttribute('src') ?? '')) el.removeAttribute('src')
    if (el.hasAttribute('href') && !HTTPS_URL.test(el.getAttribute('href') ?? '')) el.removeAttribute('href')
    if (tag === 'a' && el.hasAttribute('href')) {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer')
    }
  })
  purifier = instance
  return instance
}

export function sanitizeCivitaiHtml(html: string): string {
  const instance = getPurifier()
  // Fail closed: never return unsanitized third-party HTML.
  if (!instance) return ''
  return instance
    .sanitize(html, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOWED_URI_REGEXP: HTTPS_URL,
      // Plain values, not URLs: without this DOMPurify tests them against ALLOWED_URI_REGEXP and drops them.
      ADD_URI_SAFE_ATTR: ['colspan', 'rowspan', 'start'],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      RETURN_TRUSTED_TYPE: false
    })
    .trim()
}
