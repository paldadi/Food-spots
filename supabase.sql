-- In Supabase: SQL Editor -> New query -> einfügen -> Run
create table if not exists public.learning_research (
  place_id text primary key,
  researched_at timestamptz not null default now(),
  score integer,
  confidence text,
  summary text,
  criteria jsonb,
  sources jsonb
);

-- Keine öffentlichen Rechte: Nur der geheime Service-Key (nur in Vercel) darf lesen und schreiben.
alter table public.learning_research enable row level security;

create index if not exists learning_research_researched_at_idx
  on public.learning_research (researched_at);
