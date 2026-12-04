import { supabase } from "./insforge"

// One shared Supabase Realtime channel per workspace. Several parts of the app listen to the same
// room at once (editor, chat, members), so the channel is reference-counted: it opens on first use
// and closes when the last user of it lets go.
const rooms = new Map()
const CLOSE_DELAY_MS = 1500 // keep it briefly so quick re-subscribes (React strict mode, effect re-runs) reuse it

function createRoom(workspaceId) {
  const listeners = new Map() // event name -> Set of callbacks
  let refs = 0
  let closeTimer = null
  const channel = supabase.channel(`workspace:${workspaceId}`, { config: { private: true, broadcast: { self: false, ack: false } } })
  channel.on("broadcast", { event: "*" }, (message) => {
    const callbacks = listeners.get(message.event)
    if (callbacks) callbacks.forEach((callback) => { try { callback(message.payload) } catch (error) { console.error(error) } })
  })
  const ready = new Promise((resolve, reject) => {
    channel.subscribe((status, error) => {
      if (status === "SUBSCRIBED") resolve()
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") reject(error || new Error("Unable to join workspace room"))
    })
  })
  ready.catch(() => rooms.delete(workspaceId))
  const room = {
    ready,
    retain() { refs += 1; if (closeTimer) { clearTimeout(closeTimer); closeTimer = null } },
    release() {
      refs = Math.max(0, refs - 1)
      if (refs > 0 || closeTimer) return
      closeTimer = setTimeout(() => {
        closeTimer = null
        if (refs === 0) { rooms.delete(workspaceId); supabase.removeChannel(channel) }
      }, CLOSE_DELAY_MS)
    },
    on(event, callback) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(callback) },
    off(event, callback) { listeners.get(event)?.delete(callback) },
    async send(event, payload) {
      const result = await channel.send({ type: "broadcast", event, payload })
      if (result !== "ok") throw new Error("Could not send the update")
    },
  }
  return room
}

/** Returns a ready room for the workspace. Call room.release() when you are done with it. */
export async function getRoom(workspaceId) {
  if (!supabase) throw new Error("The backend is not configured.")
  let room = rooms.get(workspaceId)
  if (!room) {
    await supabase.realtime.setAuth() // private rooms need the signed-in user's token
    room = createRoom(workspaceId)
    rooms.set(workspaceId, room)
  }
  room.retain()
  try { await room.ready } catch (error) { room.release(); throw error }
  return room
}
