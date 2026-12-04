// Backend connection layer. The file keeps its old name so the rest of the app did not need to change,
// but it now talks to Supabase (Postgres + Auth + Realtime) instead of InsForge.
import { createClient } from "@supabase/supabase-js"
import { getRoom } from "./realtime"

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const backendConfigured = Boolean(url && anonKey)
export const insforgeConfigured = backendConfigured // old name, still imported by App.jsx
export const supabase = backendConfigured ? createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null

function requireClient() {
  if (!supabase) {
    throw new Error("The backend is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.local.")
  }
  return supabase
}

function unwrap(result) {
  if (result.error) throw result.error
  return result.data
}

// Attach the public.profiles row so the app can read user.profile.name like before.
async function withProfile(user) {
  if (!user) return null
  let profile = null
  try {
    const result = await requireClient().from("profiles").select("id, name, avatar_url").eq("id", user.id).maybeSingle()
    profile = result.data || null
  } catch { /* the profile is optional; the app falls back to the email name */ }
  const metaName = user.user_metadata?.name || user.user_metadata?.full_name
  return { ...user, profile: profile || (metaName ? { name: metaName } : {}) }
}

export async function getCurrentUser() {
  const client = requireClient()
  const { data, error } = await client.auth.getSession()
  if (error) {
    const message = (error.message || "").toLowerCase()
    if (error.status === 401 || message.includes("refresh token") || message.includes("jwt")) return null
    throw error
  }
  return withProfile(data.session?.user)
}

export async function signUp({ name, email, password }) {
  const client = requireClient()
  const { data, error } = await client.auth.signUp({ email, password, options: { data: { name }, emailRedirectTo: window.location.origin } })
  if (error) throw error
  // Supabase hides "already registered" by returning a user with no identities.
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error("An account with this email already exists. Log in instead.")
  }
  if (!data.session) return { requireEmailVerification: true, user: data.user }
  return { user: await withProfile(data.user) }
}

export async function signIn({ email, password }) {
  const client = requireClient()
  const data = unwrap(await client.auth.signInWithPassword({ email, password }))
  return { user: await withProfile(data.user) }
}

export async function signInWithProvider(provider) {
  const client = requireClient()
  return unwrap(await client.auth.signInWithOAuth({
    provider,
    options: { redirectTo: window.location.origin, queryParams: provider === "google" ? { prompt: "select_account" } : undefined },
  }))
}

export async function requestEmailCode(email) {
  const client = requireClient()
  unwrap(await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: window.location.origin } }))
  return { message: "Check your email for the sign-in code." }
}

export async function verifyEmailCode(email, code) {
  const client = requireClient()
  const data = unwrap(await client.auth.verifyOtp({ email, token: code, type: "email" }))
  return { user: await withProfile(data.user) }
}

export async function signOut() {
  const client = requireClient()
  const result = await client.auth.signOut()
  if (result.error) throw result.error
}

export async function updateProfile(profile) {
  const client = requireClient()
  const { id, name, color } = profile
  if (!id) throw new Error("Your profile could not be identified. Please sign in again.")
  const changes = { name, avatar_url: color, updated_at: new Date().toISOString() }
  const existing = unwrap(await client.from("profiles").select("id").eq("id", id).maybeSingle())
  if (existing) return unwrap(await client.from("profiles").update(changes).eq("id", id).select().single())
  return unwrap(await client.from("profiles").insert([{ id, ...changes }]).select().single())
}

export async function ensureProfileExists({ id, name, email }) {
  const client = requireClient()
  if (!id) return
  const existing = unwrap(await client.from("profiles").select("id").eq("id", id).maybeSingle())
  if (existing) return existing
  const displayName = name || email?.split("@")[0] || "Member"
  return unwrap(await client.from("profiles").insert([{ id, name: displayName }]).select().single())
}

export async function listWorkspaces() {
  const client = requireClient()
  return unwrap(await client.from("workspaces").select().order("created_at", { ascending: false })) || []
}

export async function createWorkspace({ name, description, color }) {
  const client = requireClient()
  const created = unwrap(await client.rpc("create_workspace", {
    workspace_name: name,
    workspace_description: description,
    workspace_color: color,
  }))
  return Array.isArray(created) ? created[0] : created
}

export async function deleteWorkspace(workspaceId) {
  const client = requireClient()
  return unwrap(await client.from("workspaces").delete().eq("id", workspaceId))
}

export async function updateWorkspace(workspaceId, changes) {
  const client = requireClient()
  return unwrap(await client.from("workspaces").update({ ...changes, updated_at: new Date().toISOString() }).eq("id", workspaceId).select().single())
}

export async function listFiles(workspaceId) {
  const client = requireClient()
  return unwrap(await client.from("files").select().eq("workspace_id", workspaceId).order("created_at", { ascending: true })) || []
}

export async function saveFile(file) {
  const client = requireClient()
  return unwrap(await client.from("files").update({ name: file.name, language: file.language, content: file.content, updated_at: new Date().toISOString() }).eq("id", file.id).select().single())
}

export async function createFile(file) {
  const client = requireClient()
  return unwrap(await client.from("files").insert([file]).select().single())
}

export async function deleteFile(fileId) {
  const client = requireClient()
  return unwrap(await client.from("files").delete().eq("id", fileId))
}

export async function listMembers(workspaceId) {
  const client = requireClient()
  const memberships = unwrap(await client.from("workspace_members").select().eq("workspace_id", workspaceId).order("created_at", { ascending: true })) || []
  const userIds = memberships.map((member) => member.user_id)
  if (!userIds.length) return []
  const profiles = unwrap(await client.from("profiles").select("id, name, avatar_url").in("id", userIds)) || []
  return memberships.map((member) => ({ ...member, profile: profiles.find((profile) => profile.id === member.user_id) }))
}

export async function inviteMember({ workspaceId, email, role, invitedBy }) {
  const client = requireClient()
  const recipientEmail = email.trim().toLowerCase()
  if (!recipientEmail) throw new Error("Enter the collaborator's email address.")
  const result = unwrap(await client.rpc("send_workspace_invitation", {
    p_workspace_id: workspaceId,
    p_email: recipientEmail,
    p_role: role || "editor",
    p_invited_by: invitedBy
  }))
  // Send a magic-link / OTP to the invitee so they can log in and accept.
  // Ignore errors here — the invitation row is already created, and the user
  // can still find it if they log in with the same email.
  const invitation = Array.isArray(result) ? result[0] : result
  if (!invitation) throw new Error("The invitation could not be created. Please try again.")

  // Send a magic-link / OTP to the invitee if available
  await client.auth.signInWithOtp({ email: recipientEmail }).catch(() => undefined)
  return invitation
}

export async function listInvitations(workspaceId) {
  const client = requireClient()
  return unwrap(await client.from("invitations").select().eq("workspace_id", workspaceId).order("created_at", { ascending: false })) || []
}

export async function listMyInvitations() {
  const client = requireClient()
  return unwrap(await client.rpc("my_pending_workspace_invitations")) || []
}

export async function acceptInvitation(invitationId) {
  const client = requireClient()
  return unwrap(await client.rpc("accept_workspace_invitation", { target_invitation: invitationId }))
}

export async function declineInvitation(invitationId) {
  const client = requireClient()
  return unwrap(await client.rpc("decline_workspace_invitation", { target_invitation: invitationId }))
}

export async function updateMemberRole(memberId, role) {
  const client = requireClient()
  return unwrap(await client.from("workspace_members").update({ role }).eq("id", memberId).select().single())
}

export async function removeMember(memberId) {
  const client = requireClient()
  return unwrap(await client.from("workspace_members").delete().eq("id", memberId))
}

// ---- realtime (Supabase Broadcast on a private "workspace:<id>" room) ----
export async function subscribeToWorkspace(workspaceId, handlers = {}) {
  requireClient()
  const room = await getRoom(workspaceId)
  const map = {
    file_changed: handlers.onFileChange,
    file_created: handlers.onFileCreated,
    file_deleted: handlers.onFileDeleted,
    cursor_changed: handlers.onCursorChange,
    presence: handlers.onPresence,
    file_locked: handlers.onFileLock,
    file_unlocked: handlers.onFileUnlock,
    workspace_members_changed: handlers.onMembershipChanged,
  }
  const attached = Object.entries(map).filter(([, callback]) => typeof callback === "function")
  attached.forEach(([event, callback]) => room.on(event, callback))
  handlers.onPresenceSnapshot?.([])
  return () => {
    attached.forEach(([event, callback]) => room.off(event, callback))
    room.release()
  }
}

async function publish(workspaceId, event, payload) {
  const room = await getRoom(workspaceId)
  try { await room.send(event, payload) } finally { room.release() }
}

export const publishFileChange = (workspaceId, file) => publish(workspaceId, "file_changed", file)
export const publishFileCreated = (workspaceId, file) => publish(workspaceId, "file_created", file)
export const publishFileDeleted = (workspaceId, fileId) => publish(workspaceId, "file_deleted", { id: fileId })
export const publishCursorChange = (workspaceId, cursor) => publish(workspaceId, "cursor_changed", cursor)
export const publishFileLock = (workspaceId, lock) => publish(workspaceId, "file_locked", lock)
export const publishFileUnlock = (workspaceId, lock) => publish(workspaceId, "file_unlocked", lock)
export const publishPresence = (workspaceId, user) => publish(workspaceId, "presence", user)
