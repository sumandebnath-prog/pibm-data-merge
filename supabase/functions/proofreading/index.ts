import { createProofHandler } from './service.js'

const url = Deno.env.get('SUPABASE_URL')
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!url || !key) throw new Error('Missing Supabase function environment.')

const origins = (Deno.env.get('PROOFREADING_ORIGINS') ?? 'http://127.0.0.1:5173,http://localhost:5173')
  .split(',').map((origin) => origin.trim()).filter(Boolean)

Deno.serve(createProofHandler({ url, key, origins }))
