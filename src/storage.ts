import type { ProseConfig, ScratchPadState } from "./types"
import {
  STORAGE_KEY,
  CONTENT_CLASS,
  DEFAULT_PROSE,
  WELCOME_MARKDOWN,
  FONT_FAMILIES,
  MONO_FONTS,
} from "./types"
import { parseFrontmatter } from "./frontmatter"

function storageKey(sheetName?: string): string {
  return sheetName ? `${STORAGE_KEY}:${sheetName}` : STORAGE_KEY
}

const COLOR_HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const COLOR_FUNC = /^(?:rgba?|hsla?)\(\s*[0-9a-zA-Z.%\s,/+-]+\)$/

/** True for colour values that are safe to interpolate into generated CSS. */
export function isValidColor(value: unknown): value is string {
  if (typeof value !== "string") return false
  const v = value.trim()
  return COLOR_HEX.test(v) || COLOR_FUNC.test(v)
}

function sanitizeColor(value: unknown, fallback: string): string {
  return isValidColor(value) ? value.trim() : fallback
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * Coerce anything that looks like a ProseConfig into a valid one.
 * Fonts must come from the known lists and colours must be valid CSS colours,
 * so a tampered localStorage entry cannot inject rules into the <style> tag.
 */
export function sanitizeProseConfig(input: unknown): ProseConfig {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const fontFamily =
    typeof raw.fontFamily === "string" && FONT_FAMILIES.some((f) => f.value === raw.fontFamily)
      ? raw.fontFamily
      : DEFAULT_PROSE.fontFamily
  const monoFont =
    typeof raw.monoFont === "string" && MONO_FONTS.some((f) => f.value === raw.monoFont)
      ? raw.monoFont
      : DEFAULT_PROSE.monoFont

  return {
    fontFamily,
    monoFont,
    textColor: sanitizeColor(raw.textColor, DEFAULT_PROSE.textColor),
    backgroundColor: sanitizeColor(raw.backgroundColor, DEFAULT_PROSE.backgroundColor),
    headingColor: sanitizeColor(raw.headingColor, DEFAULT_PROSE.headingColor),
    linkColor: sanitizeColor(raw.linkColor, DEFAULT_PROSE.linkColor),
    fontSize: Math.round(clampNumber(raw.fontSize, 10, 28, DEFAULT_PROSE.fontSize)),
    lineHeight:
      Math.round(clampNumber(raw.lineHeight, 1.0, 2.5, DEFAULT_PROSE.lineHeight) * 10) / 10,
    codeBg: sanitizeColor(raw.codeBg, DEFAULT_PROSE.codeBg),
  }
}

export function loadFromStorage(sheetName?: string): ScratchPadState | null {
  try {
    const raw = localStorage.getItem(storageKey(sheetName))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return null
    const record = parsed as { markdown?: unknown; prose?: unknown; savedAt?: unknown }
    if (typeof record.markdown !== "string") return null
    return {
      markdown: record.markdown,
      // Fill in / repair anything missing or malformed rather than crashing on it.
      prose: sanitizeProseConfig(record.prose),
      savedAt: typeof record.savedAt === "number" ? record.savedAt : undefined,
    }
  } catch {
    return null
  }
}

export function saveToStorage(state: ScratchPadState, sheetName?: string): void {
  try {
    localStorage.setItem(storageKey(sheetName), JSON.stringify({ ...state, savedAt: Date.now() }))
  } catch {
    // localStorage full or unavailable — silently fail
  }
}

export function deleteSheet(sheetName?: string): void {
  try {
    localStorage.removeItem(storageKey(sheetName))
  } catch {
    // silently fail
  }
}

export function parseNameFromUrl(): string | null {
  // Read name from path: /name-here → "name-here"
  // Names are stored decoded (matching what the Save prompt accepts) and
  // percent-encoded in the URL, so decode here — otherwise "my%20notes" and
  // "my notes" would be two different localStorage keys.
  const raw = window.location.pathname.replace(/^\/+/, "").replace(/\/+$/, "")
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** Read the ?id= parameter from the URL (short shared ID via Upstash Redis). */
export function parseIdFromUrl(): string | null {
  const id = new URLSearchParams(window.location.search).get("id")
  return id && id.trim() ? id.trim() : null
}

/**
 * Fetch stored markdown content from the API by its short ID.
 * Times out instead of leaving the loading spinner up forever, and validates
 * the response shape so the caller never stores `undefined` as markdown.
 */
export async function fetchContentById(
  id: string,
): Promise<{ md: string; name: string | null } | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(`/api/content?id=${encodeURIComponent(id)}`, {
      signal: controller.signal,
    })
    if (!res.ok) return null
    const data: unknown = await res.json()
    if (!data || typeof data !== "object") return null
    const record = data as { md?: unknown; name?: unknown }
    if (typeof record.md !== "string") return null
    return {
      md: record.md,
      name: typeof record.name === "string" && record.name ? record.name : null,
    }
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export interface SheetInfo {
  name: string | null       // null for unnamed, string for named
  title: string              // first # heading, or sheet name, or "Untitled"
  snippet: string            // first ~120 chars of plain-ish text
  savedAt: number | null
}

/** Exclude default welcome text from the unnamed sheet listing. */
const WELCOME_MARKDOWN_COMPACT = WELCOME_MARKDOWN.replace(/\s+/g, " ").trim()

function isWelcomePage(md: string): boolean {
  return md.replace(/\s+/g, " ").trim() === WELCOME_MARKDOWN_COMPACT
}

function extractTitle(md: string, name: string | null): string {
  // First # Heading
  const match = md.match(/^#\s+(.+)/m)
  if (match) return match[1].trim()
  // Fall back to sheet name
  if (name) return name
  return "Untitled"
}

function extractSnippet(md: string): string {
  // Strip headings, code blocks, blockquotes, horizontal rules, images
  const clean = md
    .replace(/^```[\s\S]*?```$/gm, "")
    .replace(/^#+\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/^---+$/gm, "")
    .replace(/!\[.*?\]\(.*?\)/g, "")
    .replace(/\[([^\]]+)\]\(.*?\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .replace(/\n{2,}/g, " ")
    .trim()
  return clean.substring(0, 120).replace(/\s+$/, "") + (clean.length > 120 ? "…" : "")
}

/**
 * List all saved sheets from localStorage.
 * Returns unnamed first, then named sheets alphabetically.
 */
export function listSavedSheets(): SheetInfo[] {
  const results: SheetInfo[] = []

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key) continue

    // Match scratch-pad-state or scratch-pad-state:<name>
    let name: string | null = null
    if (key === STORAGE_KEY) {
      // unnamed sheet — name stays null
    } else if (key.startsWith(STORAGE_KEY + ":")) {
      name = key.slice(STORAGE_KEY.length + 1)
    } else {
      continue
    }

    try {
      const raw = localStorage.getItem(key)
      if (!raw) continue
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== "object") continue
      const record = parsed as { markdown?: unknown; savedAt?: unknown }
      if (typeof record.markdown !== "string") continue

      // Skip unnamed sheets that are just the welcome page
      if (name === null && isWelcomePage(record.markdown)) continue

      // YAML front matter is metadata, not content — keep it out of the title/snippet.
      const { body } = parseFrontmatter(record.markdown)
      const content = body.trim() ? body : record.markdown

      results.push({
        name,
        title: extractTitle(content, name),
        snippet: extractSnippet(content),
        savedAt: typeof record.savedAt === "number" && Number.isFinite(record.savedAt)
          ? record.savedAt
          : null,
      })
    } catch {
      // skip unparseable entries
    }
  }

  // Sort: unnamed first, then alphabetical by title
  results.sort((a, b) => {
    if (a.name === null && b.name === null) return 0
    if (a.name === null) return -1
    if (b.name === null) return 1
    return a.title.localeCompare(b.title)
  })

  return results
}

/**
 * Generate a <style> tag content string for the prose config.
 * Every rule uses !important to override MDXEditor's internal styles.
 */
export function proseConfigToCss(config: ProseConfig): string {
  // Always sanitise before interpolating into CSS: the config may come from
  // localStorage (user-editable) or an uncontrolled text field.
  const {
    fontFamily,
    monoFont,
    textColor,
    backgroundColor,
    headingColor,
    linkColor,
    fontSize,
    lineHeight,
    codeBg,
  } = sanitizeProseConfig(config)

  return `
.${CONTENT_CLASS} {
  font-family: ${fontFamily} !important;
  color: ${textColor} !important;
  font-size: ${fontSize}px !important;
  line-height: ${lineHeight} !important;
  background-color: ${backgroundColor} !important;
}

.${CONTENT_CLASS} h1,
.${CONTENT_CLASS} h2,
.${CONTENT_CLASS} h3,
.${CONTENT_CLASS} h4,
.${CONTENT_CLASS} h5,
.${CONTENT_CLASS} h6 {
  color: ${headingColor} !important;
  font-weight: bold !important;
  text-shadow: none !important;
  text-transform: none !important;
  letter-spacing: normal !important;
}

.${CONTENT_CLASS} h1 { font-size: ${fontSize * 2.0}px !important; }
.${CONTENT_CLASS} h2 { font-size: ${fontSize * 1.5}px !important; }
.${CONTENT_CLASS} h3 { font-size: ${fontSize * 1.25}px !important; }

.${CONTENT_CLASS} a {
  color: ${linkColor} !important;
  text-decoration: underline !important;
}

.${CONTENT_CLASS} code,
.${CONTENT_CLASS} pre {
  font-family: ${monoFont} !important;
  background-color: ${codeBg} !important;
  color: ${textColor} !important;
}

.${CONTENT_CLASS} pre {
  padding: 12px !important;
  border-radius: 4px !important;
  overflow-x: auto !important;
}

.${CONTENT_CLASS} code {
  padding: 2px 6px !important;
  border-radius: 3px !important;
  font-size: 0.9em !important;
}

.${CONTENT_CLASS} blockquote {
  border-left: 3px solid ${linkColor} !important;
  padding-left: 16px !important;
  margin-left: 0 !important;
  color: ${textColor} !important;
  opacity: 0.85 !important;
}

.${CONTENT_CLASS} table {
  border-collapse: collapse !important;
  width: 100% !important;
}

.${CONTENT_CLASS} th,
.${CONTENT_CLASS} td {
  border: 1px solid #ccc !important;
  padding: 6px 10px !important;
  text-align: left !important;
}

.${CONTENT_CLASS} th {
  font-weight: bold !important;
  background-color: ${codeBg} !important;
}

.${CONTENT_CLASS} ul,
.${CONTENT_CLASS} ol {
  padding-left: 24px !important;
}

.${CONTENT_CLASS} img {
  max-width: 100% !important;
  height: auto !important;
}

.${CONTENT_CLASS} p {
  margin: 0 0 ${lineHeight * 0.5}em !important;
}
`
}

export function getInitialState(): {
  markdown: string
  prose: ProseConfig
  loadedFromUrl: boolean
  sheetName: string | null
} {
  const sheetName = parseNameFromUrl()

  const saved = loadFromStorage(sheetName ?? undefined)
  if (saved) {
    return { markdown: saved.markdown, prose: saved.prose, loadedFromUrl: false, sheetName }
  }

  const welcome = sheetName
    ? `# ${sheetName}\n\nStart typing — this sheet auto-saves under the name **${sheetName}**.`
    : WELCOME_MARKDOWN

  return { markdown: welcome, prose: { ...DEFAULT_PROSE }, loadedFromUrl: false, sheetName }
}
