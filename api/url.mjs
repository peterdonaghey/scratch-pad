/**
 * POST /api/url  —  { "md": "# markdown", "name": "optional" }
 * GET  /api/url?md=<encoded>&name=<optional>
 *   → 200 { "url": "https://scratch-pad-beryl.vercel.app/?id=abc..." }
 *
 * GET is for agents whose fetch tool only supports GET requests.
 * The ?md= is only used as input to the API — the returned URL
 * always uses the short ?id= scheme.
 *
 * Content stored in Upstash Redis auto-expires after 7 days.
 */
import { Redis } from "@upstash/redis"
import crypto from "node:crypto"

const redis = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN,
})

const BASE = process.env.SCRATCH_PAD_BASE_URL || "https://scratch-pad-beryl.vercel.app"
const TTL_SECONDS = 7 * 24 * 60 * 60 // 7 days
const MAX_BODY_BYTES = 2 * 1024 * 1024 // 2 MB — guards against runaway payloads
const MAX_NAME_LENGTH = 200

function json(res, status, body) {
  res.statusCode = status
  res.setHeader("Content-Type", "application/json; charset=utf-8")
  res.setHeader("Cache-Control", "no-store")
  res.end(JSON.stringify(body))
}

function normaliseName(name) {
  if (typeof name !== "string") return null
  const clean = name.trim().slice(0, MAX_NAME_LENGTH)
  return clean || null
}

async function storeAndRespond(res, md, name) {
  if (!md || typeof md !== "string") {
    return json(res, 400, { error: 'Missing "md" parameter' })
  }
  if (Buffer.byteLength(md, "utf8") > MAX_BODY_BYTES) {
    return json(res, 413, { error: "Content too large" })
  }

  const safeName = normaliseName(name)
  try {
    const id = crypto.randomUUID()
    await redis.set(
      `sp:${id}`,
      { md, name: safeName, ts: Date.now() },
      { ex: TTL_SECONDS },
    )

    const url = new URL(BASE + (safeName ? `/${encodeURIComponent(safeName)}` : "/"))
    url.searchParams.set("id", id)

    return json(res, 200, { url: url.toString() })
  } catch (err) {
    console.error("Redis store error:", err)
    return json(res, 500, { error: "Failed to store content" })
  }
}

/** Parse query parameters properly (old code split on "?", truncating values that contained one). */
function queryParams(req) {
  try {
    return new URL(req.url, "http://localhost").searchParams
  } catch {
    return new URLSearchParams()
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
  res.setHeader("Access-Control-Allow-Headers", "Content-Type")

  if (req.method === "OPTIONS") return res.status(200).end()

  // POST — for agents that can send JSON bodies
  if (req.method === "POST") {
    // Collect Buffers, not strings: decoding each TCP chunk separately would
    // split multi-byte UTF-8 characters that straddle a chunk boundary.
    const chunks = []
    let size = 0
    let tooLarge = false

    await new Promise((resolve) => {
      req.on("data", (c) => {
        size += c.length
        if (size > MAX_BODY_BYTES) {
          tooLarge = true
          return
        }
        chunks.push(c)
      })
      req.on("end", resolve)
      req.on("error", resolve)
    })

    if (tooLarge) {
      return json(res, 413, { error: "Request body too large" })
    }

    let payload
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    } catch {
      return json(res, 400, { error: "Invalid JSON body" })
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return json(res, 400, { error: "Invalid JSON body" })
    }

    return await storeAndRespond(res, payload.md, payload.name)
  }

  // GET — for agents whose fetch tool only supports GET
  // The ?md= param is the input — the returned URL never contains it
  if (req.method === "GET") {
    const qs = queryParams(req)
    return await storeAndRespond(res, qs.get("md"), qs.get("name"))
  }

  return json(res, 405, { error: "Method not allowed" })
}
