-- =============================================================================
-- Thaís de Paula Ateliê - Migração 009 (Supabase PostgreSQL)
-- Suporte a Login com Google (OAuth 2.0 + PKCE) mantendo compatibilidade LGPD
-- Não destrutiva: adiciona campos OAuth e permite contas Google sem CPF/senha iniciais.
-- =============================================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS avatar_url TEXT;

ALTER TABLE public.users
  ALTER COLUMN phone DROP NOT NULL,
  ALTER COLUMN cpf_hash DROP NOT NULL,
  ALTER COLUMN cpf_encrypted DROP NOT NULL,
  ALTER COLUMN cpf_masked DROP NOT NULL,
  ALTER COLUMN password_hash DROP NOT NULL;
