import { supabase } from "./insforge"
import { getRoom } from "./realtime"

export const MAX_MESSAGE_LENGTH = 2000

function client() {
  if (!supabase) throw new Error("The backend is not configured.")
  return supabase
}

function unwrap(result) {
  if (result.error) throw result.error
  return result.data
}

function cleanBody(body) {
  const text = String(body ?? "").trim()
  if (!text) throw new Error("Write a message first.")
  if (text.length > MAX_MESSAGE_LENGTH) throw new Error(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`)
  return text
}

// Returns messages oldest -> newest. Pass `before` (an ISO timestamp) to load older ones.
export async function listMessages(workspaceId, { before = null, limit = 50 } = {}) {
  const rows = unwrap(await client().rpc("list_workspace_messages", {
    target_workspace: workspaceId,
    before_ts: before,
    page_size: limit,
  })) || []
  return rows.slice().reverse()
}

export async function sendMessage({ workspaceId, userId, body }) {
  return unwrap(await client().from("messages")
    .insert([{ workspace_id: workspaceId, user_id: userId, body: cleanBody(body) }])
    .select().single())
}

export async function editMessage(id, body) {
  return unwrap(await client().from("messages")
    .update({ body: cleanBody(body) }).eq("id", id).select().single())
}

export async function deleteMessage(id) {
  return unwrap(await client().from("messages").delete().eq("id", id))
}

// Listens for chat events on the workspace room. The database sends them when a message is
// added, edited or deleted, so every member of the workspace receives them.
export function onChatEvents(workspaceId, handlers = {}) {
  let disposed = false
  let room = null
  const added = (payload) => handlers.onMessage?.(payload)
  const updated = (payload) => handlers.onUpdate?.(payload)
  const removed = (payload) => handlers.onDelete?.(payload)
  getRoom(workspaceId).then((joined) => {
    if (disposed) { joined.release(); return }
    room = joined
    room.on("chat_message", added)
    room.on("chat_message_updated", updated)
    room.on("chat_message_deleted", removed)
  }).catch(() => undefined)
  return () => {
    disposed = true
    if (!room) return
    room.off("chat_message", added)
    room.off("chat_message_updated", updated)
    room.off("chat_message_deleted", removed)
    room.release()
  }
}
