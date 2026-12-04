# Moving MergeSpace from InsForge to Supabase

Your InsForge backup is complete: 2 users, 2 workspaces, 6 files. These steps move it all to Supabase (free tier is enough).
Do them in order. Every step says how to tell it worked.

## 0. Put the new files in your repo
Unzip `supabase-migration.zip` into the repo root (`C:\Users\HP\Desktop\Docker+Aws`) and choose **Replace** for existing files.
You get a new `supabase/` folder (3 SQL files) and updated: `Dockerfile`, `docker-compose.yml`, `start-docker.ps1`,
`Frontend/vite-project/package.json`, `package-lock.json`, `src/lib/insforge.js`, `src/lib/chatApi.js`, and a new `src/lib/realtime.js`.
Work on a new branch first: `git checkout -b supabase-migration`

## 1. Create the Supabase project
1. Go to https://supabase.com, sign in with GitHub, **New project**.
2. Name `mergespace`, choose a strong database password (save it), region **South Asia (Mumbai)**, plan **Free**.
3. Wait about 2 minutes until the dashboard opens.

## 2. Load your database
Dashboard > **SQL Editor** > **New query**. For each file below: open it in Cursor, copy everything, paste, click **Run**.
Run them **in this order**:
1. `supabase/01_tables.sql`
2. `supabase/02_restore_data.sql`  (your 2 accounts and all workspaces/files come back with the same ids)
3. `supabase/03_logic.sql`  (permissions, chat, invitations, realtime; a "destructive operation" warning is normal, confirm it)

Check: **Table Editor** > `workspaces` shows 2 rows, `files` shows 6, and **Authentication > Users** shows both emails.

## 3. Sign-in settings (Authentication)
- **URL Configuration**: Site URL `http://localhost:5173`. Under Redirect URLs add `http://localhost:5173/**` (you add the live address in step 6).
- **Email Templates > Magic Link**: your app signs in with a 6-digit code, so the template must show the code. Replace the body with:
  `<h2>Your MergeSpace code</h2><p>Enter this code to sign in: <b>{{ .Token }}</b></p>`
  Do the same for **Confirm signup** if you want password sign-ups to show a code too.
- **SMTP Settings**: Supabase's built-in email allows only about 2 emails per hour, which breaks code sign-in and invitations.
  Turn on **Custom SMTP** with a free sender such as Resend (resend.com) or Brevo, and enter its host, port, user, password and sender address.
- **Providers > Google** (optional): InsForge supplied shared Google keys; Supabase does not. Create an OAuth client in Google Cloud Console
  (type Web application), set its redirect URI to `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`, then paste the client id and secret into Supabase.
  Do the same for GitHub if you want that button to work. Until then use the email code.

## 4. Connect the app
Dashboard > **Project Settings > API**. Copy the **Project URL** and the **anon / publishable** key.
In `Frontend/vite-project/.env.local` delete the old `VITE_INSFORGE_*` / `NEXT_PUBLIC_INSFORGE_*` lines and add:
```
VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR-ANON-KEY
```
Never use the `service_role` / secret key in the app.

## 5. Test on your computer
```
cd Frontend\vite-project
npm install
cd ..\..
npm --prefix backend install
```
Start the backend and the frontend the way you did before (`npm run dev` in each). Then:
- Log in with **Use a one-time email code** using `ankushgupta97412@gmail.com` or `ankushkr9031@gmail.com`. Your old workspaces should appear.
- Create a workspace, edit a file, open it in a second browser with the other account, send chat messages, check cursor names.
- Old passwords do not exist (those accounts used email codes), so password login works only for accounts created from now on.

## 6. Put it online (Render, free)
1. Push the branch to GitHub and merge it into `main`.
2. https://render.com > **New > Web Service** > connect `AnkushKumar2/MergeSpace`. **Language: Docker**. Instance type **Free**.
3. Add environment variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (same values as step 4). Deploy.
4. Render gives an address like `https://mergespace.onrender.com`. Add it in Supabase **Authentication > URL Configuration**: set it as the Site URL and add `https://mergespace.onrender.com/**` to Redirect URLs.
5. Update the SEO files: `node scripts/set-site-url.mjs https://mergespace.onrender.com`, commit, and let Render redeploy.
The free instance sleeps after 15 minutes without visitors, and the first visit afterwards takes about a minute to wake it.
One Render service serves both the website and the live-editing server, so no other hosting is needed.

## 7. Clean up
Delete `insforge.toml` and `AGENTS.md`, and keep the InsForge backup file somewhere safe. Never commit `.env.local` or any backup file.
