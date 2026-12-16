import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { marked } from "marked"

import { ProseConfigPanel } from "./ProseConfigPanel"
import { findEncodingIssues } from "./encoding"
import { parseFrontmatter, renderFrontmatterHtml } from "./frontmatter"
import { sanitizeHtml } from "./sanitize"
import { SheetsPanel } from "./SheetsPanel"
import type { ProseConfig, ScratchPadState } from "./types"
import {
  saveToStorage,
  proseConfigToCss,
  getInitialState,
  parseIdFromUrl,
  fetchContentById,
} from "./storage"
import { CONTENT_CLASS, WELCOME_MARKDOWN } from "./types"
import { useMediaQuery } from "./useMediaQuery"

const SKILL_URL =
  "https://gist.github.com/peterdonaghey/dd31cedd0445f094ed0fd5af505ef768"

type CopyStatus = "idle" | "ok" | "error"
type UrlStatus = "idle" | "working" | "ok" | "error"

/** Legacy execCommand copy: used when the async Clipboard API is unavailable or rejects. */
function legacyCopyText(text: string): boolean {
  const ta = document.createElement("textarea")
  ta.value = text
  ta.setAttribute("readonly", "")
  ta.style.position = "fixed"
  ta.style.top = "-1000px"
  ta.style.opacity = "0"
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand("copy") || false
  } catch {
    // stays false
  }
  ta.remove()
  return ok
}

async function writeTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the legacy path
  }
  return legacyCopyText(text)
}

export default function App() {
  const [state, setState] = useState<
    ScratchPadState & { loadedFromUrl: boolean; sheetName: string | null }
  >(() => {
    const initial = getInitialState()
    return {
      markdown: initial.markdown,
      prose: initial.prose,
      loadedFromUrl: initial.loadedFromUrl,
      sheetName: initial.sheetName,
    }
  })

  const { markdown, prose, loadedFromUrl, sheetName } = state

  const [panelOpen, setPanelOpen] = useState(false)
  const [sheetsOpen, setSheetsOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState<CopyStatus>("idle")
  const [urlStatus, setUrlStatus] = useState<UrlStatus>("idle")
  const [loadingRemote, setLoadingRemote] = useState(() => parseIdFromUrl() !== null)
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [leftWidth, setLeftWidth] = useState(50) // percentage for editor pane
  const [dragging, setDragging] = useState(false)
  const [mobileView, setMobileView] = useState<"edit" | "preview">("edit")
  const [urlRevision, setUrlRevision] = useState(0)

  const isMobile = useMediaQuery("(max-width: 768px)")

  const previewRef = useRef<HTMLDivElement>(null)
  const splitPaneRef = useRef<HTMLDivElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const copyTimer = useRef<number | null>(null)
  const urlTimer = useRef<number | null>(null)
  const dirtyRef = useRef(false)

  const closePanel = useCallback(() => setPanelOpen(false), [])
  const closeSheets = useCallback(() => setSheetsOpen(false), [])

  // On mount (and after history navigation), check for ?id= in the URL and fetch content
  useEffect(() => {
    const id = parseIdFromUrl()
    if (!id) return

    let cancelled = false
    fetchContentById(id).then((data) => {
      if (cancelled) return
      setLoadingRemote(false)
      if (!data) {
        setRemoteError(
          "Content not found — the link may have expired or the server is unreachable. Try requesting a fresh link from the agent.",
        )
        return
      }
      // Don't clobber edits made while the fetch was in flight.
      if (dirtyRef.current) return
      setRemoteError(null)
      setState((prev) => ({
        ...prev,
        markdown: data.md,
        loadedFromUrl: true,
        // If the stored content has a name, use it as the sheet name
        sheetName: data.name ?? prev.sheetName,
      }))
    })

    return () => {
      cancelled = true
    }
  }, [urlRevision])

  // Keep state in sync when the user navigates back/forward (e.g. after Save as).
  useEffect(() => {
    const onPopState = () => {
      dirtyRef.current = false
      const initial = getInitialState()
      setState({
        markdown: initial.markdown,
        prose: initial.prose,
        loadedFromUrl: initial.loadedFromUrl,
        sheetName: initial.sheetName,
      })
      setRemoteError(null)
      setLoadingRemote(parseIdFromUrl() !== null)
      setUrlRevision((v) => v + 1)
    }
    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [])

  // Debounced auto-save — NEVER persists remote content (whether or not the
  // sheet is named) until the user edits or explicitly saves it.
  useEffect(() => {
    if (loadedFromUrl || loadingRemote) return

    const key = sheetName ?? undefined
    const timer = setTimeout(() => {
      saveToStorage({ markdown, prose }, key)
    }, 500)
    return () => clearTimeout(timer)
  }, [markdown, prose, sheetName, loadedFromUrl, loadingRemote])

  // Reflect the current sheet in the tab title.
  useEffect(() => {
    document.title = sheetName ? `${sheetName} — Scratch Pad` : "Scratch Pad"
  }, [sheetName])

  // Clear transient timers on unmount.
  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      if (urlTimer.current !== null) window.clearTimeout(urlTimer.current)
    }
  }, [])

  // Close the mobile menu if the viewport grows past the mobile breakpoint.
  // Subscribed as an external-system callback rather than derived in render.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return
    const mql = window.matchMedia("(max-width: 768px)")
    const onChange = () => {
      if (!mql.matches) setMenuOpen(false)
    }
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  const closeMenu = useCallback(() => {
    setMenuOpen(false)
    menuButtonRef.current?.focus()
  }, [])

  // Escape closes the mobile menu.
  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        closeMenu()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [menuOpen, closeMenu])

  // Move focus to the first menu item when the menu opens.
  useEffect(() => {
    if (!menuOpen || !isMobile) return
    const first = document.querySelector<HTMLElement>("#mobile-actions-menu .menu-item")
    first?.focus()
  }, [menuOpen, isMobile])

  // Handle editor text change
  const handleChange = useCallback((md: string) => {
    dirtyRef.current = true
    setState((prev) => ({
      ...prev,
      markdown: md,
      loadedFromUrl: false,
    }))
  }, [])

  // Handle prose config change
  const handleProseChange = useCallback((next: ProseConfig) => {
    setState((prev) => ({ ...prev, prose: next }))
  }, [])

  // Parse front matter and render markdown to safe HTML
  const renderedHtml = useMemo(() => {
    try {
      const { frontmatter, body } = parseFrontmatter(markdown)
      const bodyHtml = sanitizeHtml(marked.parse(body, { breaks: true, async: false }))
      if (frontmatter) {
        return renderFrontmatterHtml(frontmatter) + bodyHtml
      }
      return bodyHtml
    } catch {
      return "<p>Error rendering markdown</p>"
    }
  }, [markdown])

  // Resizable split pane divider handlers (pointer events cover mouse, touch and pen)
  const handleDividerPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    setDragging(true)
  }, [])

  const handleDividerKeyDown = useCallback((e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 2
    if (e.key === "ArrowLeft") {
      e.preventDefault()
      setLeftWidth((w) => Math.min(90, Math.max(10, w - step)))
    } else if (e.key === "ArrowRight") {
      e.preventDefault()
      setLeftWidth((w) => Math.min(90, Math.max(10, w + step)))
    } else if (e.key === "Home") {
      e.preventDefault()
      setLeftWidth(10)
    } else if (e.key === "End") {
      e.preventDefault()
      setLeftWidth(90)
    }
  }, [])

  useEffect(() => {
    if (!dragging) return

    const handleMove = (e: PointerEvent) => {
      const container = splitPaneRef.current
      if (!container) return
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0) return
      const x = e.clientX - rect.left
      const pct = Math.min(90, Math.max(10, (x / rect.width) * 100))
      setLeftWidth(pct)
    }

    const handleUp = () => {
      setDragging(false)
    }

    window.addEventListener("pointermove", handleMove)
    window.addEventListener("pointerup", handleUp)
    window.addEventListener("pointercancel", handleUp)
    return () => {
      window.removeEventListener("pointermove", handleMove)
      window.removeEventListener("pointerup", handleUp)
      window.removeEventListener("pointercancel", handleUp)
    }
  }, [dragging])

  // Generate the dynamic style tag content
  const styleCss = useMemo(() => proseConfigToCss(prose), [prose])

  // Surface encoding corruption that arrived with the source text
  // (pasted from a PDF, email or legacy export) before it reaches a client.
  const encodingIssues = useMemo(() => findEncodingIssues(markdown), [markdown])

  const flashCopied = useCallback((status: CopyStatus) => {
    setCopied(status)
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => {
      setCopied("idle")
      copyTimer.current = null
    }, 1600)
  }, [])

  const flashUrlStatus = useCallback((status: UrlStatus) => {
    setUrlStatus(status)
    if (urlTimer.current !== null) window.clearTimeout(urlTimer.current)
    if (status === "ok" || status === "error") {
      urlTimer.current = window.setTimeout(() => {
        setUrlStatus("idle")
        urlTimer.current = null
      }, 2000)
    }
  }, [])

  // Copy rendered — grabs the rendered HTML + plain text from the preview div
  // and writes both to the clipboard via the modern Clipboard API.
  const handleCopy = useCallback(async () => {
    const preview = previewRef.current
    if (!preview) return

    // Build a standalone HTML document from the preview content so copied styles
    // (table borders, fonts, colors, etc.) survive the paste into rich text apps.
    // Both charset declarations are present: legacy consumers look for the
    // http-equiv form, modern ones for <meta charset>.
    const html = `
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<style>
  body { margin: 0; padding: 8px; }
</style>
</head>
<body>
${preview.innerHTML}
</body>
</html>`
    const text = preview.innerText

    let ok = false
    try {
      // Bare MIME types only: Chromium rejects parameterised types such as
      // "text/html;charset=utf-8" with NotAllowedError. The charset is
      // carried by the <meta> tags inside the HTML; the Clipboard spec
      // mandates UTF-8 for text/plain.
      if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([text], { type: "text/plain" }),
          }),
        ])
        ok = true
      }
    } catch {
      ok = false
    }

    if (!ok) {
      // Clipboard API unavailable/rejected — fall back to a native selection copy.
      const range = document.createRange()
      range.selectNodeContents(preview)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      try {
        ok = document.execCommand("copy")
      } catch {
        ok = false
      }
      sel?.removeAllRanges()
    }

    flashCopied(ok ? "ok" : "error")
  }, [flashCopied])

  // Export markdown
  const handleExport = useCallback(() => {
    const safeName =
      (sheetName || "scratch-pad")
        .replace(/[\\/:*?"<>|]+/g, "-")
        .replace(/^\.+/, "")
        .trim() || "scratch-pad"
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${safeName}.md`
    a.style.display = "none"
    // Firefox/Safari need the anchor in the document, and revoking the object
    // URL synchronously can cancel the download before it starts.
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [markdown, sheetName])

  // Copy scratch pad URL to clipboard — uses API to get a short ?id= URL
  const handleCopyUrl = useCallback(async () => {
    if (urlStatus === "working") return
    flashUrlStatus("working")
    try {
      const res = await fetch("/api/url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ md: markdown, name: sheetName || undefined }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data: unknown = await res.json()
      const url =
        data && typeof data === "object" && "url" in data
          ? (data as { url?: unknown }).url
          : undefined
      if (typeof url !== "string" || !url) throw new Error("Bad response")
      const ok = await writeTextToClipboard(url)
      flashUrlStatus(ok ? "ok" : "error")
    } catch {
      flashUrlStatus("error")
    }
  }, [markdown, sheetName, urlStatus, flashUrlStatus])

  // Clear
  const handleClear = useCallback(() => {
    if (window.confirm("Clear the editor? This discards current content.")) {
      dirtyRef.current = true
      setState((prev) => ({
        ...prev,
        markdown: WELCOME_MARKDOWN,
        loadedFromUrl: false,
      }))
    }
  }, [])

  // Save as named sheet
  const handleSave = useCallback(() => {
    const name = prompt("Save as:", sheetName || "")
    if (!name) return

    const clean = name.trim()
    if (!clean || clean === "." || clean === "..") return

    saveToStorage({ markdown, prose }, clean)

    // Navigate to the named path (no ?md= since we just saved)
    const path = `/${encodeURIComponent(clean)}`
    window.history.pushState(null, "", path)

    setState((prev) => ({
      ...prev,
      sheetName: clean,
      loadedFromUrl: false,
    }))
  }, [markdown, prose, sheetName])

  const copyLabel =
    copied === "ok" ? "✅ Copied" : copied === "error" ? "⚠ Copy failed" : "📋 Copy rendered"
  const urlLabel =
    urlStatus === "ok"
      ? "✅ URL copied"
      : urlStatus === "error"
        ? "⚠ Copy URL failed"
        : urlStatus === "working"
          ? "Copying URL…"
          : "Copy URL"

  return (
    <div className="app-shell">
      <style>{styleCss}</style>

      {/* Top bar */}
      <header className="topbar">
        <div className="topbar-left">
          <h1 className="app-title">Scratch Pad</h1>
          {sheetName && <span className="badge badge-sheet">{sheetName}</span>}
          {loadedFromUrl && !sheetName && (
            <span className="badge badge-chat">Loaded from chat</span>
          )}
          {loadedFromUrl && sheetName && (
            <span className="badge badge-chat">Viewing shared — edit to save</span>
          )}
        </div>
        <div className="topbar-right">
          <button type="button" className="btn" onClick={handleSave}>
            💾 Save
          </button>
          <button type="button" className="btn" onClick={handleCopy}>
            {copyLabel}
          </button>
          <button type="button" className="btn" onClick={handleCopyUrl}>
            {urlLabel}
          </button>
          <button type="button" className="btn" onClick={() => setSheetsOpen(true)}>
            My Sheets
          </button>
          <a className="btn btn-link" href={SKILL_URL} target="_blank" rel="noopener">
            Skill
          </a>
          <button type="button" className="btn" onClick={() => setPanelOpen(true)}>
            Styles
          </button>
          <button type="button" className="btn" onClick={handleExport}>
            Export .md
          </button>
          <button type="button" className="btn btn-danger" onClick={handleClear}>
            Clear
          </button>
        </div>
        <button
          ref={menuButtonRef}
          type="button"
          className="menu-toggle"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          aria-controls="mobile-actions-menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span aria-hidden="true">{menuOpen ? "✕" : "☰"}</span>
        </button>

        {menuOpen && isMobile && (
          <>
            <div
              className="mobile-menu-backdrop"
              onClick={() => setMenuOpen(false)}
              aria-hidden="true"
            />
            <nav
              id="mobile-actions-menu"
              className="mobile-menu"
              aria-label="Actions"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  closeMenu()
                  handleSave()
                }}
              >
                💾 Save
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  closeMenu()
                  handleCopy()
                }}
              >
                {copyLabel}
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  closeMenu()
                  handleCopyUrl()
                }}
              >
                {urlLabel}
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  closeMenu()
                  setSheetsOpen(true)
                }}
              >
                My Sheets
              </button>
              <a
                className="menu-item"
                href={SKILL_URL}
                target="_blank"
                rel="noopener"
                onClick={closeMenu}
              >
                Skill
              </a>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  closeMenu()
                  setPanelOpen(true)
                }}
              >
                Styles
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  closeMenu()
                  handleExport()
                }}
              >
                Export .md
              </button>
              <button
                type="button"
                className="menu-item menu-item-danger"
                onClick={() => {
                  closeMenu()
                  handleClear()
                }}
              >
                Clear
              </button>
            </nav>
          </>
        )}
      </header>

      {/* Loading / error notice for remote content — non-blocking so the editor stays usable */}
      {loadingRemote && (
        <div className="remote-banner" role="status">
          <span className="loading-dots"><span></span><span></span><span></span></span>
          Loading shared content…
        </div>
      )}
      {remoteError && (
        <div className="remote-banner remote-error" role="alert">
          <span>{remoteError}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRemoteError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Encoding health warning — corruption is in the source text, not the copy */}
      {encodingIssues.length > 0 && (
        <div className="encoding-warning">
          <strong>⚠ Possible text corruption in this content</strong>
          <span>
            It is already present in the source text — copying will carry it
            through unchanged. Check before sending.
          </span>
          <ul>
            {encodingIssues.map((issue) => (
              <li key={issue.kind}>
                {issue.label} — {issue.count}×
                {issue.examples.length > 0 && (
                  <code>{issue.examples.join("  ·  ")}</code>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Mobile view switcher (CSS hides this on desktop) */}
      <div className="mobile-tabs" role="tablist" aria-label="Editor view">
        <button
          type="button"
          role="tab"
          id="tab-edit"
          aria-selected={mobileView === "edit"}
          aria-controls="pane-edit"
          className={`mobile-tab${mobileView === "edit" ? " active" : ""}`}
          onClick={() => setMobileView("edit")}
        >
          Edit
        </button>
        <button
          type="button"
          role="tab"
          id="tab-preview"
          aria-selected={mobileView === "preview"}
          aria-controls="pane-preview"
          className={`mobile-tab${mobileView === "preview" ? " active" : ""}`}
          onClick={() => setMobileView("preview")}
        >
          Preview
        </button>
      </div>

      {/* Split pane: editor + preview */}
      <div
        ref={splitPaneRef}
        className={`split-pane${dragging ? " dragging" : ""}`}
        data-mobile-view={mobileView}
      >
        <div
          id="pane-edit"
          className="pane pane-edit"
          style={{ width: `${leftWidth}%` }}
          onClick={isMobile ? () => setMobileView("edit") : undefined}
        >
          <div className="pane-label">Markdown</div>
          <textarea
            className="md-input"
            aria-label="Markdown source"
            value={markdown}
            onChange={(e) => handleChange(e.target.value)}
            placeholder="Type or paste Markdown here..."
            spellCheck={false}
          />
        </div>
        <div
          className={`divider${dragging ? " active" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize editor and preview"
          aria-valuenow={Math.round(leftWidth)}
          aria-valuemin={10}
          aria-valuemax={90}
          tabIndex={0}
          onPointerDown={handleDividerPointerDown}
          onKeyDown={handleDividerKeyDown}
        />
        <div
          id="pane-preview"
          className="pane pane-preview"
          style={{ width: `${100 - leftWidth}%` }}
          onClick={isMobile ? () => setMobileView("preview") : undefined}
        >
          <div className="pane-label">
            <span>Preview</span>
            <span className="pane-hint" aria-hidden="true">Tap to expand</span>
          </div>
          <div
            ref={previewRef}
            className={`preview ${CONTENT_CLASS}`}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        </div>
      </div>

      {/* Styles panel */}
      <ProseConfigPanel
        open={panelOpen}
        config={prose}
        onChange={handleProseChange}
        onClose={closePanel}
      />

      {/* Sheets panel */}
      {sheetsOpen && <SheetsPanel onClose={closeSheets} />}
    </div>
  )
}
