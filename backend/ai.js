import express from "express"
import path from "node:path"
import { fileURLToPath } from "node:url"

// Local development: read GROQ_API_KEY and the Supabase settings from .env.local in the repo root
// (or backend/). On Render/Docker the real environment variables are used and nothing is read.
const here = path.dirname(fileURLToPath(import.meta.url))
for (const file of [path.join(here, ".env.local"), path.join(here, "..", ".env.local"), path.join(here, "..", ".env")]) {
  try { process.loadEnvFile?.(file) } catch { /* file missing: fine */ }
}

// AI coding assistant. The browser never sees the Groq key: it calls this endpoint with the
// user's Supabase login token, and the server checks the token, applies limits, calls Groq and
// streams the answer back as plain text.

const GROQ_URL = process.env.GROQ_API_URL || "https://api.groq.com/openai/v1/chat/completions"
const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b"

const LIMITS = {
  perMinute: Number(process.env.AI_RATE_PER_MINUTE) || 12,
  perDay: Number(process.env.AI_RATE_PER_DAY) || 150,
  messages: 8,
  messageChars: 4000,
  codeChars: 12000,
  selectionChars: 4000,
  maxTokens: 2500, // gpt-oss "thinks" first, and thinking tokens count toward this limit
}

const SYSTEM_PROMPT = `You are the MergeSpace coding assistant, built into a collaborative editor where people write HTML, CSS and JavaScript together.
- Answer questions about the code and about web development clearly and briefly.
- When you suggest code, put it in a fenced code block with the language name, and make it complete enough to run or paste.
- Prefer minimal changes to the user's existing code. Explain what you changed in one or two sentences.
- If the question is unrelated to programming, politely say you can only help with coding.
- Never claim to have run the code. If you are unsure, say so.`

const supabaseUrl = () => (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").replace(/\/+$/, "")
const supabaseKey = () => process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || ""

// ---- sign-in check (cached for a minute so we do not call Supabase on every request) ----
const tokenCache = new Map()
async function userIdFromToken(token) {
  const cached = tokenCache.get(token)
  if (cached && cached.expires > Date.now()) return cached.id
  const base = supabaseUrl()
  if (!base || !supabaseKey()) throw Object.assign(new Error("Server auth is not configured"), { status: 503 })
  const response = await fetch(`${base}/auth/v1/user`, { headers: { Authorization: `Bearer ${token}`, apikey: supabaseKey() } })
  if (!response.ok) return null
  const user = await response.json()
  if (!user?.id) return null
  tokenCache.set(token, { id: user.id, expires: Date.now() + 60_000 })
  if (tokenCache.size > 500) for (const [key, value] of tokenCache) if (value.expires < Date.now()) tokenCache.delete(key)
  return user.id
}

// ---- per-user rate limit (in memory; fine for a single server) ----
const usage = new Map()
function allowRequest(userId) {
  const now = Date.now()
  const record = usage.get(userId) || { minute: [], day: [] }
  record.minute = record.minute.filter((time) => now - time < 60_000)
  record.day = record.day.filter((time) => now - time < 86_400_000)
  if (record.minute.length >= LIMITS.perMinute) return "You are sending questions too quickly. Please wait a moment."
  if (record.day.length >= LIMITS.perDay) return "You have reached today's limit for the AI assistant. Try again tomorrow."
  record.minute.push(now); record.day.push(now)
  usage.set(userId, record)
  return null
}

const clip = (value, max) => String(value ?? "").slice(0, max)

function buildMessages(body) {
  const history = Array.isArray(body?.messages) ? body.messages.slice(-LIMITS.messages) : []
  const messages = history
    .filter((message) => message && (message.role === "user" || message.role === "assistant") && typeof message.content === "string" && message.content.trim())
    .map((message) => ({ role: message.role, content: clip(message.content, LIMITS.messageChars) }))
  if (!messages.length || messages[messages.length - 1].role !== "user") return null
  const context = body?.context || {}
  const code = clip(context.code, LIMITS.codeChars)
  const selection = clip(context.selection, LIMITS.selectionChars)
  let contextText = ""
  if (code) contextText += `The user is editing the file "${clip(context.fileName, 80) || "untitled"}" (${clip(context.language, 20) || "text"}). Current file contents:\n\`\`\`\n${code}\n\`\`\`\n`
  if (selection) contextText += `The user has selected this part:\n\`\`\`\n${selection}\n\`\`\`\n`
  return [{ role: "system", content: SYSTEM_PROMPT + (contextText ? `\n\n${contextText}` : "") }, ...messages]
}

export const aiRouter = express.Router()
aiRouter.use(express.json({ limit: "100kb" }))

aiRouter.get("/status", (_req, res) => res.json({ enabled: Boolean(process.env.GROQ_API_KEY), model: MODEL }))

aiRouter.post("/chat", async (req, res) => {
  const fail = (status, message) => { if (!res.headersSent) res.status(status).json({ error: message }); else res.end() }
  try {
    if (!process.env.GROQ_API_KEY) return fail(503, "The AI assistant is not set up yet.")
    const token = (req.get("authorization") || "").replace(/^Bearer\s+/i, "").trim()
    if (!token) return fail(401, "Please sign in to use the AI assistant.")
    const userId = await userIdFromToken(token)
    if (!userId) return fail(401, "Your session has expired. Please sign in again.")
    const limited = allowRequest(userId)
    if (limited) return fail(429, limited)
    const messages = buildMessages(req.body)
    if (!messages) return fail(400, "Please type a question first.")

    const controller = new AbortController()
    res.on("close", () => controller.abort())
    const upstream = await fetch(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL, messages, stream: true, temperature: 0.3, max_tokens: LIMITS.maxTokens,
        // gpt-oss models can reason before answering; "low" keeps replies fast and cheap.
        ...(MODEL.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
      }),
      signal: controller.signal,
    })
    if (!upstream.ok || !upstream.body) {
      console.error("Groq error", upstream.status, (await upstream.text().catch(() => "")).slice(0, 300))
      return fail(upstream.status === 429 ? 429 : 502, upstream.status === 429 ? "The AI is busy right now. Try again in a moment." : "The AI assistant could not answer right now.")
    }

    res.status(200).set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" })
    const decoder = new TextDecoder()
    let buffer = ""
    for await (const chunk of upstream.body) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith("data:")) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === "[DONE]") continue
        try {
          const delta = JSON.parse(data).choices?.[0]?.delta?.content
          if (delta) res.write(delta)
        } catch { /* ignore a partial or non-JSON line */ }
      }
    }
    res.end()
  } catch (error) {
    if (error?.name === "AbortError") return
    console.error("AI route error", error?.message || error)
    fail(error?.status || 500, "The AI assistant ran into a problem. Please try again.")
  }
})