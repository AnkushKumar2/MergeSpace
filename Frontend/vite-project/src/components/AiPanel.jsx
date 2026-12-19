import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { askAssistant } from "../lib/aiApi"
import "./AiPanel.css"

const QUICK_ACTIONS = [
  ["Explain this code", "Explain what this code does, step by step, in simple words."],
  ["Find bugs", "Look for bugs or mistakes in this code and show how to fix them."],
  ["Improve it", "Suggest improvements to this code (readability, performance, best practices) and show the improved version."],
  ["Add comments", "Add short, helpful comments to this code and show the commented version."],
]

// Splits an answer into plain text and ``` fenced code blocks.
function splitAnswer(text) {
  const parts = []
  const pattern = /```([\w+-]*)\n?([\s\S]*?)(```|$)/g
  let last = 0
  let match
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push({ type: "text", value: text.slice(last, match.index) })
    parts.push({ type: "code", language: match[1], value: match[2].replace(/\n$/, ""), closed: match[3] === "```" })
    last = pattern.lastIndex
    if (match[3] !== "```") break
  }
  if (last < text.length) parts.push({ type: "text", value: text.slice(last) })
  return parts
}

function CodeBlock({ block, hasSelection, onInsert, onReplace }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(block.value); setCopied(true); setTimeout(() => setCopied(false), 1200) } catch { /* clipboard blocked */ }
  }
  return <div className="chat-code ai-code">
    <div className="chat-code-header">
      <span>{block.language || "code"}</span>
      {block.closed && <span className="ai-code-actions">
        <button type="button" onClick={() => onInsert(block.value)}>Insert at cursor</button>
        {hasSelection && <button type="button" onClick={() => onReplace(block.value)}>Replace selection</button>}
        <button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </span>}
    </div>
    <code>{block.value}</code>
  </div>
}

export default function AiPanel({ open, onClose, getContext, onInsert, onReplace }) {
  const [messages, setMessages] = useState([]) // { role, content }
  const [draft, setDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [hasSelection, setHasSelection] = useState(false)
  const abortRef = useRef(null)
  const listRef = useRef(null)
  const stickRef = useRef(true)

  useEffect(() => () => abortRef.current?.abort(), [])
  // The panel is removed from the page while closed, so its scroll position is lost.
  // Jump to the latest message every time it opens, and follow new text while it streams.
  useLayoutEffect(() => {
    if (open) stickRef.current = true
  }, [open])
  useLayoutEffect(() => {
    const list = listRef.current
    if (open && list && stickRef.current) list.scrollTop = list.scrollHeight
  }, [messages, busy, open])
  useEffect(() => {
    if (!open) return undefined
    const refresh = () => setHasSelection(Boolean(getContext?.().selection))
    refresh()
    const timer = setInterval(refresh, 800)
    return () => clearInterval(timer)
  }, [open, getContext])

  if (!open) return null

  const send = async (text) => {
    const question = text.trim()
    if (!question || busy) return
    setError("")
    setDraft("")
    const next = [...messages, { role: "user", content: question }]
    setMessages([...next, { role: "assistant", content: "" }])
    setBusy(true)
    stickRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const answer = await askAssistant({
        messages: next,
        context: getContext?.() || {},
        signal: controller.signal,
        onToken: (partial) => setMessages((current) => [...current.slice(0, -1), { role: "assistant", content: partial }]),
      })
      if (!answer.trim()) setMessages((current) => current.slice(0, -2))
    } catch (failure) {
      if (failure?.name === "AbortError") {
        setMessages((current) => (current[current.length - 1]?.content ? current : current.slice(0, -1)))
      } else {
        setMessages((current) => (current[current.length - 1]?.content ? current : current.slice(0, -1)))
        setError(failure.message)
      }
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }

  const stop = () => abortRef.current?.abort()
  const clear = () => { stop(); setMessages([]); setError("") }
  const onKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(draft) }
  }
  const onScroll = (event) => {
    const el = event.currentTarget
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  return <aside className="chat-panel ai-panel" aria-label="AI assistant">
    <header className="chat-header">
      <h2>AI assistant</h2>
      <span className="ai-header-actions">
        {messages.length > 0 && <button type="button" className="ai-clear" onClick={clear}>Clear</button>}
        <button className="chat-close" type="button" onClick={onClose} aria-label="Close AI assistant">×</button>
      </span>
    </header>
    <div className="ai-list" ref={listRef} onScroll={onScroll} aria-live="polite">
      {messages.length === 0 && <div className="ai-empty">
        <p className="ai-empty-title">Ask about your code</p>
        <p>I can see the file you have open{hasSelection ? " and the part you selected" : ""}. Ask a question, or try one of these:</p>
        <div className="ai-chips">{QUICK_ACTIONS.map(([label, prompt]) => <button key={label} type="button" onClick={() => send(prompt)}>{label}</button>)}</div>
      </div>}
      {messages.map((message, index) => message.role === "user"
        ? <div key={index} className="ai-msg ai-msg--user">{message.content}</div>
        : <div key={index} className="ai-msg ai-msg--assistant">
            {message.content === "" && busy ? <span className="ai-typing" aria-label="Thinking"><i /><i /><i /></span>
              : splitAnswer(message.content).map((part, partIndex) => part.type === "code"
                ? <CodeBlock key={partIndex} block={part} hasSelection={hasSelection} onInsert={onInsert} onReplace={onReplace} />
                : <p key={partIndex}>{part.value}</p>)}
          </div>)}
      {error && <div className="ai-error" role="alert">{error}</div>}
    </div>
    <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); send(draft) }}>
      <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} maxLength={2000} placeholder="Ask a question or describe what you want to build…" aria-label="Message the AI assistant" />
      <div className="chat-composer-footer">
        <span className="ai-note">AI can make mistakes. Review code before using it.</span>
        {busy ? <button type="button" className="chat-send" onClick={stop}>Stop</button> : <button type="submit" className="chat-send" disabled={!draft.trim()}>Ask</button>}
      </div>
    </form>
  </aside>
}