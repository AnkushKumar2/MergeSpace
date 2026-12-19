import { supabase } from "./insforge"

// Where the AI endpoint lives: the same server that serves the site (or VITE_SOCKET_URL if you
// host the editing server separately).
const base = (import.meta.env.VITE_SOCKET_URL || "").replace(/\/+$/, "")

/**
 * Sends the conversation to the server and calls onToken with each piece of the answer as it
 * arrives. Resolves with the full answer text. Throws an Error with a readable message.
 */
export async function askAssistant({ messages, context, signal, onToken }) {
  const session = supabase ? (await supabase.auth.getSession()).data.session : null
  if (!session) throw new Error("Please sign in to use the AI assistant.")
  let response
  try {
    response = await fetch(`${base}/api/ai/chat`, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ messages, context }),
    })
  } catch (error) {
    if (error?.name === "AbortError") throw error
    throw new Error("Could not reach the AI assistant. Check your connection.")
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(data.error || "The AI assistant could not answer right now.")
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const piece = decoder.decode(value, { stream: true })
    text += piece
    onToken?.(text)
  }
  return text
}
