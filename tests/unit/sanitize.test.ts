import { describe, expect, it } from 'vitest'
import { makeMessageHandler, MESSAGE_CSP, messageDocument, messageUrl, parseMessageUrl } from '../../src/main/message-protocol'
import { sanitizeEmailHtml } from '../../src/main/sanitize'

const R = 'http://tracker.example/p.gif'

// [name, dirty html, pattern that must NOT survive]
const XSS: [string, string, RegExp][] = [
  ['script tag', '<p>hi</p><script>alert(1)</script>', /<script|alert/i],
  ['script with odd casing', '<ScRiPt>alert(1)</sCrIpT>', /script|alert/i],
  ['img onerror', '<img src=x onerror=alert(1)>', /onerror|alert/i],
  ['body onload', '<body onload=alert(1)>x</body>', /onload|alert/i],
  ['svg onload', '<svg onload=alert(1)><circle/></svg>', /svg|onload|alert/i],
  ['svg script', '<svg><script>alert(1)</script></svg>', /svg|script|alert/i],
  ['math mxss', '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>', /onerror|alert|<math|<style/i],
  ['javascript: link', '<a href="javascript:alert(1)">x</a>', /javascript:|href/i],
  ['javascript: with entities', '<a href="jav&#x09;ascript:alert(1)">x</a>', /ascript|href/i],
  ['javascript: uppercase', '<a href="JAVASCRIPT:alert(1)">x</a>', /javascript|href/i],
  ['vbscript: link', '<a href="vbscript:msgbox(1)">x</a>', /vbscript|href/i],
  ['data:text/html link', '<a href="data:text/html,<script>alert(1)</script>">x</a>', /data:|href|script/i],
  ['iframe', '<iframe src="https://evil.example"></iframe>', /iframe|evil/i],
  ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>', /iframe|srcdoc|alert/i],
  ['object/embed', '<object data="x.swf"></object><embed src="x.swf">', /object|embed|swf/i],
  ['form and inputs', '<form action="https://evil.example"><input name=p><button>Go</button></form>', /form|input|button|evil/i],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=https://evil.example">', /meta|refresh|evil/i],
  ['base href', '<base href="https://evil.example/">', /base|evil/i],
  ['link stylesheet', '<link rel=stylesheet href="https://evil.example/a.css">', /link|evil/i],
  ['style block', '<style>body{background:url(https://evil.example/x)}</style><p>t</p>', /style|url|evil/i],
  ['inline style url()', '<p style="background:url(https://evil.example/x)">t</p>', /url\(|evil/i],
  ['inline style url() escaped', '<p style="background:u\\72l(https://evil.example/x)">t</p>', /evil|\\72/i],
  ['inline style image-set', '<p style="background:image-set(\'https://evil.example/x\' 1x)">t</p>', /evil/i],
  ['inline style expression', '<p style="width:expression(alert(1))">t</p>', /expression|alert/i],
  ['inline style @import', '<p style="@import \'https://evil.example\'">t</p>', /import|evil/i],
  ['background attribute', '<table background="https://evil.example/x.png"><tr><td>t</td></tr></table>', /background|evil/i],
  ['remote image', `<img src="${R}">`, /tracker|<img/i],
  ['protocol-relative image', '<img src="//tracker.example/p.gif">', /tracker|<img/i],
  ['protocol-relative link', '<a href="//evil.example/x">x</a>', /evil|href/i],
  ['srcset image', `<img src="data:image/png;base64,AA==" srcset="${R} 2x">`, /srcset|tracker/i],
  ['video poster', `<video poster="${R}"><source src="${R}"></video>`, /video|poster|tracker/i],
  ['audio', `<audio src="${R}" autoplay></audio>`, /audio|tracker/i],
  ['noscript smuggling', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>', /onerror|alert/i],
  ['template', '<template><img src=x onerror=alert(1)></template>', /onerror|alert/i],
  ['title text', '<title>hidden</title><p>shown</p>', /hidden/],
  ['event handler on allowed tag', '<div onclick="alert(1)" onmouseover="x()">t</div>', /onclick|onmouseover|alert/i],
  ['formaction', '<button formaction="javascript:alert(1)">x</button>', /formaction|javascript/i],
]

describe('sanitizeEmailHtml XSS corpus', () => {
  it.each(XSS)('neutralizes %s', (_name, dirty, forbidden) => {
    expect(sanitizeEmailHtml(dirty).html).not.toMatch(forbidden)
  })

  it('output never contains an attribute starting with "on"', () => {
    const all = sanitizeEmailHtml(XSS.map((x) => x[1]).join('\n')).html
    expect(all).not.toMatch(/\son[a-z]+\s*=/i)
  })
})

describe('sanitizeEmailHtml keeps normal email content', () => {
  it('keeps text, tables, safe inline styles and links (with noopener)', () => {
    const { html } = sanitizeEmailHtml(
      '<table width="600"><tr><td style="color:#333;padding:8px"><b>Hello</b> <a href="https://example.com/x">link</a> <a href="mailto:a@example.com">mail</a></td></tr></table>',
    )
    expect(html).toContain('<b>Hello</b>')
    expect(html).toContain('style="color:#333;padding:8px"')
    expect(html).toContain('href="https://example.com/x"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('href="mailto:a@example.com"')
  })

  it('keeps inline data: images and counts blocked remote ones', () => {
    const r = sanitizeEmailHtml(`<img src="data:image/png;base64,AAAA" alt="ok"><img src="${R}"><img src="https://x.example/a.png">`)
    expect(r.html).toContain('src="data:image/png;base64,AAAA"')
    expect(r.remoteImagesBlocked).toBe(2)
  })
})

describe('message protocol', () => {
  const A = '0b6c1f8e-1d2a-4b3c-8d4e-5f6a7b8c9d0e'
  const lookup = (a: string, m: string) => (a === A && m === 'abc123' ? { html: '<p>x</p>', text: null } : null)

  it('round-trips ids and rejects anything else', () => {
    expect(parseMessageUrl(messageUrl(A, 'abc123'))).toEqual({ accountId: A, messageId: 'abc123' })
    for (const bad of [
      `mailpilot-message://${A}/../etc`,
      `mailpilot-message://not-a-uuid/abc123`,
      `mailpilot-message://${A}/ABC!`,
      `mailpilot-message://${A}/abc123?x=1`,
      `https://${A}/abc123`,
      'garbage',
    ]) {
      expect(parseMessageUrl(bad)).toBeNull()
    }
  })

  it('serves the body with a CSP that blocks scripts and all network loads', async () => {
    const res = makeMessageHandler(lookup)({ url: messageUrl(A, 'abc123'), method: 'GET' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBe(MESSAGE_CSP)
    expect(MESSAGE_CSP).toContain("default-src 'none'")
    expect(MESSAGE_CSP).not.toMatch(/script-src|https?:|\*/)
    expect(await res.text()).toContain('<p>x</p>')
  })

  it('404s unknown messages, other methods and malformed URLs', () => {
    const h = makeMessageHandler(lookup)
    expect(h({ url: messageUrl(A, 'ffff'), method: 'GET' }).status).toBe(404)
    expect(h({ url: messageUrl(A, 'abc123'), method: 'POST' }).status).toBe(404)
    expect(h({ url: 'mailpilot-message://x/y', method: 'GET' }).status).toBe(404)
  })

  it('escapes plain-text bodies', () => {
    expect(messageDocument(null, '<script>alert(1)</script> & "q"')).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;')
  })
})
