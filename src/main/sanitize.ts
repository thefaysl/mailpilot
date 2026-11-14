// Email HTML is untrusted. Allow-list sanitizer: no scripts, event handlers, forms, frames, embeds,
// <style> blocks or remote resources. Remote images are removed and counted. The result is additionally
// rendered in a sandboxed iframe under a CSP that blocks network loads (see message-protocol.ts).
import sanitizeHtml from 'sanitize-html'

const TAGS = [
  'a', 'abbr', 'address', 'b', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup',
  'dd', 'del', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i',
  'img', 'ins', 'li', 'ol', 'p', 'pre', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'table', 'tbody',
  'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]
const COMMON_ATTRS = ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'dir', 'lang', 'title',
  'colspan', 'rowspan', 'cellpadding', 'cellspacing', 'border']
// Dropped together with their contents, so e.g. <title> or <script> text never leaks into the body.
const DROP_WITH_CONTENT = ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'head', 'template', 'iframe',
  'object', 'embed', 'svg', 'math', 'xmp', 'noembed', 'noframes', 'select', 'button']
// Anything that can fetch, execute or escape inside an inline style.
const UNSAFE_STYLE = /url\s*\(|image-set|expression\s*\(|@import|behaviou?r|-moz-binding|javascript:|\\/i
const LOCAL_IMG = /^(data:image\/[a-z0-9.+-]+[;,]|cid:)/i

export interface Sanitized {
  html: string
  remoteImagesBlocked: number
}

export function sanitizeEmailHtml(dirty: string): Sanitized {
  let remoteImagesBlocked = 0
  const html = sanitizeHtml(dirty, {
    allowedTags: TAGS,
    allowedAttributes: { '*': COMMON_ATTRS, a: ['href', 'name', 'rel'], img: ['src', 'alt'], font: ['face', 'size'] },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowedSchemesByTag: { img: ['data', 'cid'] },
    allowProtocolRelative: false,
    nonTextTags: DROP_WITH_CONTENT,
    parseStyleAttributes: false,
    transformTags: {
      '*': (tagName, attribs) => {
        if (attribs.style !== undefined && UNSAFE_STYLE.test(attribs.style)) delete attribs.style
        return { tagName, attribs }
      },
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, rel: 'noopener noreferrer' } }),
    },
    exclusiveFilter: (frame) => {
      if (frame.tag !== 'img') return false
      if (LOCAL_IMG.test(frame.attribs.src ?? '')) return false
      remoteImagesBlocked++
      return true
    },
  })
  return { html, remoteImagesBlocked }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeText(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!)
}
