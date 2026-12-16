/**
 * GET /api/content?id=<key>
 *   → 200 { "md": "# markdown", "name": "optional" }
 *   → 404 { "error": "Not found" }
 *
 * Retrieves markdown content that was previously stored via POST /api/url.
 */
import { Redis } from "@upstash/redis"

const redis = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN,
})

// IDs we generate are UUIDs; anything else cannot exist in the store.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

function json(res, status, body) {
  res.statusCode = status
  res.setHeader("Content-Type", "application/json; charset=utf-8")
  res.setHeader("Cache-Control", "no-store")
  res.end(JSON.stringify(body))
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS")
  res.setHeader("Access-Control-Allow-Headers", "Content-Type")

  if (req.method === "OPTIONS") return res.status(200).end()
  if (req.method !== "GET") {
    return json(res, 405, { error: "Method not allowed" })
  }

  const id = new URL(req.url, "http://localhost").searchParams.get("id")
  if (!id) {
    return json(res, 400, { error: 'Missing "id" parameter' })
  }
  if (!ID_PATTERN.test(id)) {
    return json(res, 400, { error: "Invalid id" })
  }

  try {
    const data = await redis.get(`sp:${id}`)
    if (!data) {
      return json(res, 404, { error: "Not found" })
    }
    return json(res, 200, data)
  } catch (err) {
    console.error("Redis read error:", err)
    return json(res, 500, { error: "Internal server error" })
  }
}
