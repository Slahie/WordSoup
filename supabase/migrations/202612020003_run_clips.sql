insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('run-clips', 'run-clips', false, 6291456, array['video/mp4', 'video/webm']);

create table word_soup.run_clips (
  id uuid primary key,
  owner uuid not null,
  mime text not null check (mime in ('video/mp4', 'video/webm')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 minutes',
  bytes bigint check (bytes between 1 and 6291456)
);
alter table word_soup.run_clips enable row level security;
create index run_clips_owner_created on word_soup.run_clips (owner, created_at);
create index run_clips_expiry on word_soup.run_clips (expires_at);

create function public.ws_clip_can_upload(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from word_soup.run_clips
    where id = case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then p_name::uuid end
      and owner = auth.uid() and bytes is null and expires_at > now()
  );
$$;
revoke all on function public.ws_clip_can_upload(text) from public, anon, authenticated;
grant execute on function public.ws_clip_can_upload(text) to authenticated;
create policy "Upload a reserved run clip" on storage.objects for insert to authenticated
  with check (bucket_id = 'run-clips' and public.ws_clip_can_upload(name));

create function public.ws_clip_reserve(p_id uuid, p_owner uuid, p_mime text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  clip word_soup.run_clips;
begin
  perform pg_catalog.pg_advisory_xact_lock(932214720);
  select * into clip from word_soup.run_clips where id = p_id;
  if found then
    if clip.owner <> p_owner or clip.mime <> p_mime or clip.expires_at <= now() then return null; end if;
    return jsonb_build_object('published', clip.bytes is not null, 'mime', clip.mime);
  end if;
  if (select count(*) from word_soup.run_clips where owner = p_owner and created_at > now() - interval '24 hours') >= 3
    or (select coalesce(sum(coalesce(bytes, 6291456)), 0) from word_soup.run_clips) + 6291456 > 754974720 then
    return null;
  end if;
  insert into word_soup.run_clips (id, owner, mime) values (p_id, p_owner, p_mime);
  return jsonb_build_object('published', false, 'mime', p_mime);
end;
$$;

create function public.ws_clip_pending(p_id uuid, p_owner uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('published', bytes is not null, 'mime', mime)
  from word_soup.run_clips where id = p_id and owner = p_owner and expires_at > now();
$$;

create function public.ws_clip_publish(p_id uuid, p_owner uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update word_soup.run_clips as c
    set bytes = (o.metadata->>'size')::bigint, expires_at = now() + interval '7 days'
    from storage.objects as o
    where c.id = p_id and c.owner = p_owner and c.expires_at > now() and c.bytes is null
      and o.bucket_id = 'run-clips' and o.name = c.id::text and o.metadata->>'mimetype' = c.mime
      and (o.metadata->>'size')::bigint between 1 and 6291456;
  return exists (select 1 from word_soup.run_clips where id = p_id and owner = p_owner and bytes is not null and expires_at > now());
end;
$$;

create function public.ws_clip_watch(p_id uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select least(3600, greatest(1, floor(extract(epoch from expires_at - now()))::integer))
  from word_soup.run_clips where id = p_id and bytes is not null and expires_at > now();
$$;

create function public.ws_clip_expired()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(id), '[]'::jsonb)
  from (select id from word_soup.run_clips where expires_at <= now() order by expires_at limit 100) expired;
$$;

create function public.ws_clip_purge(p_ids uuid[])
returns void language sql security definer set search_path = '' as $$
  delete from word_soup.run_clips
    where id = any(p_ids) and expires_at <= now()
      and not exists (select 1 from storage.objects where bucket_id = 'run-clips' and name = run_clips.id::text);
$$;

revoke all on function public.ws_clip_reserve(uuid, uuid, text), public.ws_clip_pending(uuid, uuid),
  public.ws_clip_publish(uuid, uuid), public.ws_clip_watch(uuid), public.ws_clip_expired(),
  public.ws_clip_purge(uuid[]) from public, anon, authenticated;
grant execute on function public.ws_clip_reserve(uuid, uuid, text), public.ws_clip_pending(uuid, uuid),
  public.ws_clip_publish(uuid, uuid), public.ws_clip_watch(uuid), public.ws_clip_expired(),
  public.ws_clip_purge(uuid[]) to service_role;
