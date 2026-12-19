# MergeSpace

**MergeSpace is a collaborative code editor with built-in team chat and an AI assistant.** Create a workspace, invite friends or teammates, and write HTML, CSS and JavaScript together in the same files at the same time. See everyone's named cursor, **talk in the workspace chat while you code**, and ask the **AI assistant to review your code and help** when you get stuck.

> Live app: [https://mergespace-ub49.onrender.com](https://mergespace-ub49.onrender.com)

## Highlights

- **Real-time co-editing.** Several people edit the same file at once without overwriting each other. Yjs (a CRDT) merges every change, so documents never diverge.
- **Workspace chat.** Every workspace has a chat panel next to the editor, so you can talk to your collaborators without leaving the code. Messages appear instantly for everyone in the workspace, history loads when you open it, every message shows who sent it, and you can edit or delete your own messages (owners can remove any message).
- **AI code review and help.** Open the AI panel in any workspace to ask questions, get the open file reviewed, find bugs and get suggested fixes. The assistant sees the file you have open (and any text you select). Every code block in an answer has **Insert at cursor**, **Replace selection** and **Copy** buttons, and inserted code syncs to your collaborators like normal typing. Answers stream in as they are written.
- **Named live cursors.** Each collaborator gets a colour and a name label on their cursor and selection, so you always know who is typing where.
- **Teams and roles.** Workspaces have an **owner** and **editors**. Owners manage files, members and settings; editors edit file contents. Invitations are sent by email address and accepted from the invitee's dashboard.
- **Instant preview.** One click renders your HTML, CSS and JavaScript together in a sandboxed preview.
- **Sign in your way.** One-time email code, email and password, Google, or GitHub.
- **Built to deploy.** Animated landing page, privacy policy, terms, cookie consent, 404 page, SEO files, mobile layout, in-app contact-support form and a single Docker image.

## Tech stack

| Area | Technology |
| --- | --- |
| Frontend | React 19, Vite, Monaco Editor (`@monaco-editor/react`), plain CSS |
| Live editing | Yjs, `y-monaco`, `y-socket.io`, Socket.IO |
| Server | Node.js, Express 5, Socket.IO (also serves the built website) |
| Backend platform | [Supabase](https://supabase.com): PostgreSQL with Row-Level Security, Auth, Realtime |
| Chat and room events | Supabase Realtime Broadcast on private per-workspace channels |
| AI assistant | [Groq](https://groq.com) API (OpenAI-compatible) with the `openai/gpt-oss-120b` model, called from the Node server with plain `fetch` and streamed to the browser |
| Deployment | Docker (one image runs the site and the live-editing server), Render or any Docker host |

## How it works

```text
            Browser (React 19 + Monaco)
                 |                |
   WebSocket (Socket.IO)     HTTPS + Realtime (WebSocket)
                 |                |
   Node / Express server      Supabase
   - Yjs document rooms       - PostgreSQL + Row-Level Security
   - serves the website       - Auth (email code, password, Google, GitHub)
   - cursor / presence        - Realtime channels: chat and member updates
   - /api/ai/chat  ----->  Groq API (AI model)
```

- **Document text** is synchronised through Yjs rooms on the Node server. Files, workspaces, members, invitations and chat messages are stored in PostgreSQL.
- **The AI assistant** never talks to Groq from the browser. The browser calls `POST /api/ai/chat` on your own server with the user's Supabase login token. The server checks the token, applies per-user rate limits, sends the question and file context to Groq, and streams the reply back as plain text. The Groq key exists only on the server.
- **Security** is enforced in the database. Row-Level Security policies and SQL functions make sure people only see workspaces they belong to, only owners change structure or members, and only members can read or post chat messages. Realtime channels are private and checked against the same membership rules.

## Getting started (local development)

### Requirements
- Node.js 20 or newer
- A free Supabase project

### 1. Set up the database
In your Supabase dashboard open **SQL Editor** and run, in order:
1. `supabase/01_tables.sql`
2. `supabase/02_restore_data.sql` (only if you are restoring existing accounts; skip for a fresh project)
3. `supabase/03_logic.sql`

Then, under **Authentication**: set the Site URL to `http://localhost:5173`, add `http://localhost:5173/**` to the Redirect URLs, enable the sign-in methods you want, and configure custom SMTP so email codes and invitations are delivered.

### 2. Add your keys
Create `.env.local` in the repository root:

```
VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR-ANON-KEY
```

Use the public **anon / publishable** key only. Never put the `service_role` key in this file or in the frontend.

To turn on the AI assistant, create a key in the [Groq console](https://console.groq.com) and add it to the same file. It has no `VITE_` prefix, so it stays on the server and is never sent to the browser:

```
GROQ_API_KEY=your-groq-key
```

The model defaults to `openai/gpt-oss-120b`. Set `GROQ_MODEL` to use a different one if Groq retires it, and `AI_RATE_PER_MINUTE` / `AI_RATE_PER_DAY` to change the per-user limits (defaults 12 and 150).

### 3. Install and run
```
npm install
npm --prefix backend install
npm --prefix Frontend/vite-project install
npm run dev
```

Open **http://localhost:5173**. The backend runs on port 3000 and the frontend on 5173. Restart `npm run dev` whenever you change `.env.local`.

## Using MergeSpace

1. Open the app and sign in with an email code, password, Google or GitHub.
2. Create a workspace from the dashboard.
3. Add files (`.html`, `.css`, `.js`) and invite collaborators by email from **Workspace Settings**.
4. Open the same workspace together. You will see each other's named cursors, and everything you type syncs live.
5. Use the **chat panel** to talk while you work, and toggle the **preview** to see the result.
6. Click **AI** in the top bar to ask the assistant about your code, get a review of the open file, and insert its suggestions into the editor.
7. Need help? Click **Need a hand?** in the sidebar to contact support.

## Project structure

```text
.
├── Frontend/vite-project/      React 19 app
│   └── src/
│       ├── app/                Main application, dashboard, editor, settings, auth
│       ├── landing/            Animated landing page
│       ├── components/         Chat panel and AI assistant panel
│       ├── hooks/              Chat and remote-cursor hooks
│       ├── lib/                Supabase client, realtime rooms, chat API, AI API client
│       └── site/               Privacy, terms, cookie banner, 404, toasts, support form
├── backend/                    Express 5 server, Socket.IO, Yjs room provider, AI route (ai.js)
├── supabase/                   Database setup: tables, data restore, security and realtime
├── migrations/                 Original migration history (kept for reference)
├── scripts/                    Helper scripts (set-site-url)
├── Dockerfile                  Production image
└── docker-compose.yml          Local container setup
```

## Security notes

- Row-Level Security is on for every table. The public anon key is safe to ship in the browser; the `service_role` key is not.
- Never commit `.env.local` or database backups.
- The Groq key (`GROQ_API_KEY`) is a server secret. Do not give it a `VITE_` name, which would publish it in the browser bundle. The AI route only answers signed-in users and rate-limits each one.
- When someone uses the AI assistant, their question, recent conversation and the open file (plus any selected text) are sent to Groq to produce the answer. Nothing is sent unless they ask. The privacy policy says so. Tell users not to paste secrets into code they send to the assistant.
- The live-editing socket server does not yet verify who is connecting. Document content is also protected by workspace membership in the database, but if you host this publicly, consider adding token verification to the socket server before treating it as production-hardened.
- Support messages go through an email-forwarding service so they reach the site owner; the privacy policy mentions this. Review the privacy policy and terms with a qualified person before launch, as they are templates.

## Contributing

Issues and pull requests are welcome. Please run `npm --prefix Frontend/vite-project run lint` before opening a pull request.

## License

See [LICENSE](LICENSE).