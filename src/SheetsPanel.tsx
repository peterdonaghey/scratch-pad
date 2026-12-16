import { useEffect, useRef, useState } from "react"
import { listSavedSheets, deleteSheet } from "./storage"
import type { SheetInfo } from "./storage"

interface Props {
  onClose: () => void
}

// Mounted only while open, so the list is read fresh on every open.
export function SheetsPanel({ onClose }: Props) {
  const [sheets, setSheets] = useState<SheetInfo[]>(() => listSavedSheets())
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 0)

    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.clearTimeout(focusTimer)
      previousFocus?.focus?.()
    }
  }, [onClose])

  const handleOpen = (name: string | null) => {
    window.location.assign(name ? `/${encodeURIComponent(name)}` : "/")
  }

  const handleDelete = (name: string | null) => {
    const label = name ?? "Untitled"
    if (!window.confirm(`Delete "${label}"? This cannot be undone.`)) return
    deleteSheet(name ?? undefined)
    setSheets(listSavedSheets())
  }

  const formatDate = (ts: number | null): string => {
    if (!ts) return ""
    const d = new Date(ts)
    const now = new Date()
    const diffMs = Math.max(0, now.getTime() - d.getTime())
    const diffMin = Math.floor(diffMs / 60000)
    if (diffMin < 1) return "just now"
    if (diffMin < 60) return `${diffMin}m ago`
    const diffHrs = Math.floor(diffMin / 60)
    if (diffHrs < 24) return `${diffHrs}h ago`
    return d.toLocaleDateString()
  }

  return (
    <div className="panel-overlay" onClick={onClose}>
      <div
        className="panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheets-panel-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-header">
          <h2 id="sheets-panel-title">My Sheets</h2>
          <button
            ref={closeRef}
            type="button"
            className="panel-close"
            aria-label="Close sheets"
            onClick={onClose}
          >
            &times;
          </button>
        </div>

        <div className="panel-body sheets-body">
          {sheets.length === 0 && (
            <p className="sheets-empty">
              No saved sheets yet. Type some markdown and it will auto-save, or use{" "}
              <strong>💾 Save</strong> to name a sheet.
            </p>
          )}

          {sheets.map((sheet) => (
            <div className="sheet-card" key={sheet.name ?? "__unnamed__"}>
              <button
                type="button"
                className="sheet-card-body"
                onClick={() => handleOpen(sheet.name)}
                title="Open sheet"
              >
                <div className="sheet-card-title">{sheet.title}</div>
                {sheet.name !== null && sheet.title !== sheet.name && (
                  <div className="sheet-card-name">{sheet.name}</div>
                )}
                <div className="sheet-card-snippet">{sheet.snippet}</div>
                <div className="sheet-card-meta">
                  {sheet.savedAt ? formatDate(sheet.savedAt) : "Unsaved"}
                </div>
              </button>
              <div className="sheet-card-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => handleOpen(sheet.name)}
                  title="Open sheet"
                >
                  Open
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger-soft"
                  onClick={() => handleDelete(sheet.name)}
                  title="Delete sheet"
                  aria-label={`Delete sheet ${sheet.name ?? sheet.title}`}
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
