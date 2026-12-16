/**
 * Sanitise the HTML produced by `marked` before it reaches the DOM.
 *
 * `marked` passes raw HTML and `javascript:` links straight through, and the
 * preview renders with `dangerouslySetInnerHTML` — so a shared link created
 * through `/api/url` (open to anyone) would otherwise be a stored-XSS vector.
 *
 * The sanitiser is a conservative allowlist: markdown-ish tags only, no
 * event handlers / inline styles, and safe URL schemes only. Unknown tags are
 * unwrapped (their sanitised children survive) so stray wrappers do not lose
 * content; script/style/embed style elements are dropped with their content.
 */

const ALLOWED_TAGS = new Set([
  "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "del", "s", "u", "mark", "sub", "sup",
  "code", "pre", "kbd", "blockquote",
  "ul", "ol", "li",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td",
  "a", "img",
  "span", "div",
  "input", // task-list checkboxes only; attributes are filtered below
])

/** Elements removed together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed",
  "applet", "svg", "math", "template", "noscript", "link", "meta", "base",
  "form", "textarea", "select", "button",
])

const ALLOWED_ATTRS: Record<string, string[]> = {
  a: ["href", "title"],
  img: ["src", "alt", "title"],
  td: ["align", "colspan", "rowspan"],
  th: ["align", "colspan", "rowspan"],
  ol: ["start"],
  li: ["value"],
  code: ["class"],
  pre: ["class"],
  input: ["type", "checked", "disabled"],
}

const SAFE_SCHEMES = /^(?:https?:|mailto:|tel:)/i
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i

/** Strip ASCII control characters and whitespace the way browsers do before parsing a URL. */
function stripControlAndSpace(raw: string): string {
  let out = ""
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    if (code > 0x20 && code !== 0x7f) out += ch
  }
  return out
}

/**
 * Allow only relative URLs / fragments or the safe schemes. Browsers strip
 * control characters and whitespace before parsing `javascript:`, so we do the
 * same before deciding.
 */
export function isSafeUrl(raw: string): boolean {
  const url = stripControlAndSpace(raw)
  if (!url) return false
  if (HAS_SCHEME.test(url)) return SAFE_SCHEMES.test(url)
  return true
}

function sanitizeChildren(parent: Node): void {
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) continue
    if (node.nodeType !== Node.ELEMENT_NODE) {
      node.parentNode?.removeChild(node)
      continue
    }

    const el = node as Element
    const tag = el.tagName.toLowerCase()

    if (DROP_WITH_CONTENT.has(tag)) {
      el.remove()
      continue
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown elements, keeping their (sanitised) children.
      sanitizeChildren(el)
      const container = el.parentNode
      if (container) {
        while (el.firstChild) container.insertBefore(el.firstChild, el)
        el.remove()
      }
      continue
    }

    const allowed = ALLOWED_ATTRS[tag] ?? []
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name === "style" || name.startsWith("on") || !allowed.includes(name)) {
        el.removeAttribute(attr.name)
        continue
      }
      if (name === "href" || name === "src") {
        if (!isSafeUrl(attr.value)) el.removeAttribute(attr.name)
        continue
      }
      if (name === "class" && !/^language-[\w+-]+$/.test(attr.value)) {
        el.removeAttribute(attr.name)
      }
    }

    if (tag === "input") {
      const type = el.getAttribute("type")?.toLowerCase()
      if (type !== "checkbox") {
        el.remove()
        continue
      }
      el.setAttribute("disabled", "")
    }

    if (tag === "a") {
      const href = el.getAttribute("href")
      if (href && /^https?:/i.test(stripControlAndSpace(href))) {
        // Open shared links in a new tab: navigating away would discard an
        // unsaved `?id=` view.
        el.setAttribute("target", "_blank")
        el.setAttribute("rel", "noopener noreferrer")
      }
    }

    sanitizeChildren(el)
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function sanitizeHtml(html: string): string {
  if (!html) return ""
  // DOMParser parses into an inert document: no scripts run, no requests fire.
  if (typeof DOMParser === "undefined") return escapeHtml(html)

  const doc = new DOMParser().parseFromString(
    `<!doctype html><html><body>${html}</body></html>`,
    "text/html",
  )
  sanitizeChildren(doc.body)
  return doc.body.innerHTML
}
