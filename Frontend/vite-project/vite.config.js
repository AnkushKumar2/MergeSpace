import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from "@tailwindcss/vite"
import path from "node:path"
import { fileURLToPath } from "node:url"


// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const envDir = path.resolve(here, "../..")
  // Read .env files from the repo root AND from Frontend/vite-project (the second one wins),
  // then fall back to real environment variables (used by Docker / Render builds).
  const env = { ...loadEnv(mode, envDir, ""), ...loadEnv(mode, here, "") }
  const runtimeEnv = globalThis.process?.env || {}
  const pick = (...names) => {
    for (const name of names) { const value = env[name] || runtimeEnv[name]; if (value) return value.trim() }
    return undefined
  }
  const supabaseUrl = pick("VITE_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL")
  const supabaseKey = pick("VITE_SUPABASE_ANON_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY")

  return {
    envDir,
    define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(supabaseUrl),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(supabaseKey),
    },
    server: {
      port: 5173,
      proxy: {
        '/api': { target: 'http://localhost:3000' },
        '/socket.io': {
          target: 'http://localhost:3000',
          ws: true,
        },
      },
    },
    plugins: [react(), tailwindcss()],
    resolve: {
      dedupe: ['react', 'react-dom'],
    },
  }
})
