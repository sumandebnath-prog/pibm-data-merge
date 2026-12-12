begin;

create schema studio_proof;
revoke all on schema studio_proof from public, anon, authenticated;

create table studio_proof.owners (id uuid primary key);

create table studio_proof.tasks (
  id uuid primary key,
  owner uuid not null references studio_proof.owners,
  label text not null check (length(label) between 1 and 80),
  status text not null default 'uploading' check (status in ('uploading','review','cleaning','completed')),
  pages integer not null check (pages between 1 and 500),
  issue_count integer not null default 0,
  outcome text check (outcome in ('marked','clean')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
-- The Free pilot has capacity for one active proof across this project.
create unique index studio_proof_one_active on studio_proof.tasks ((true)) where status <> 'completed';
create index studio_proof_history on studio_proof.tasks (owner, created_at desc);

create table studio_proof.working (
  task uuid primary key references studio_proof.tasks,
  files jsonb not null,
  version integer not null default 0,
  handoff_at timestamptz
);
create table studio_proof.parts (
  task uuid references studio_proof.working on delete cascade,
  kind text not null,
  part integer not null,
  digest text not null,
  ready boolean not null default false,
  lease uuid,
  lease_until timestamptz,
  primary key (task, kind, part)
);
create table studio_proof.invites (
  id uuid primary key default gen_random_uuid(),
  task uuid not null references studio_proof.working on delete cascade,
  digest text unique not null,
  role text not null check (role in ('review','edit')),
  expires timestamptz not null default (now() + interval '7 days'),
  revoked boolean not null default false
);
create index studio_proof_invites_task on studio_proof.invites (task);
create table studio_proof.windows (
  invite uuid references studio_proof.invites on delete cascade,
  digest text not null,
  epoch uuid not null,
  expires timestamptz not null,
  primary key (invite, digest)
);
create table studio_proof.entries (
  task uuid references studio_proof.working on delete cascade,
  id uuid,
  actor text not null,
  version integer not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (task, id),
  unique (task, version)
);
create table studio_proof.downloads (
  id uuid primary key default gen_random_uuid(),
  task uuid not null references studio_proof.working on delete cascade,
  version integer not null,
  outcome text not null check (outcome in ('marked','clean')),
  digest text not null,
  saved_at timestamptz
);
create table studio_proof.traffic (
  day date primary key,
  bytes bigint not null
);

alter table studio_proof.owners enable row level security;
alter table studio_proof.tasks enable row level security;
alter table studio_proof.working enable row level security;
alter table studio_proof.parts enable row level security;
alter table studio_proof.invites enable row level security;
alter table studio_proof.windows enable row level security;
alter table studio_proof.entries enable row level security;
alter table studio_proof.downloads enable row level security;
alter table studio_proof.traffic enable row level security;

insert into storage.buckets (id, name, public, file_size_limit)
values ('studio-proof-private', 'studio-proof-private', false, 1048576);

create policy "Studio proof files require the server"
on storage.objects as restrictive for all to anon, authenticated
using (bucket_id <> 'studio-proof-private')
with check (bucket_id <> 'studio-proof-private');

create function studio_proof.digest(p_value text) returns text
language sql immutable strict set search_path = ''
as $$ select encode(sha256(convert_to(p_value, 'UTF8')), 'hex') $$;

create function studio_proof.charge(p_bytes integer) returns void
language plpgsql set search_path = ''
as $$
declare v_day date := (now() at time zone 'UTC')::date;
begin
  perform pg_advisory_xact_lock(956482910);
  if coalesce((select sum(bytes) from studio_proof.traffic where day > v_day - 30), 0) + p_bytes > 4000000000 then
    raise exception using errcode = 'PT429', message = 'This pilot is at its bandwidth limit.';
  end if;
  insert into studio_proof.traffic values (v_day, p_bytes)
  on conflict (day) do update set bytes = studio_proof.traffic.bytes + excluded.bytes;
  delete from studio_proof.traffic where day <= v_day - 30;
end
$$;

create function public.studio_proof_command(
  p_action text,
  p_owner uuid default null,
  p_task uuid default null,
  p_invite text default null,
  p_window text default null,
  p_data jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_task studio_proof.tasks%rowtype;
  v_work studio_proof.working%rowtype;
  v_invite studio_proof.invites%rowtype;
  v_part studio_proof.parts%rowtype;
  v_entry studio_proof.entries%rowtype;
  v_download studio_proof.downloads%rowtype;
  v_window text;
  v_epoch uuid;
  v_actor text;
  v_kind text := p_data->>'kind';
  v_hash text := p_data->>'digest';
  v_index integer;
  v_size integer;
  v_files jsonb;
  v_payload jsonb;
  v_now timestamptz;
begin
  if p_owner is not null then
    if not exists (select 1 from studio_proof.owners where id = p_owner) then
      raise exception using errcode = 'PT403', message = 'This account is not a proofreading owner.';
    end if;
    if p_action = 'tasks' then
      return coalesce((select jsonb_agg(to_jsonb(t) - 'owner' order by t.created_at desc)
        from studio_proof.tasks t where owner = p_owner), '[]'::jsonb);
    end if;
    if p_action = 'create' then
      v_files := p_data->'files';
      if p_task is null or coalesce(length(btrim(p_data->>'label')),0) not between 1 and 80
        or coalesce((p_data->>'pages')::integer,0) not between 1 and 500
        or jsonb_typeof(v_files) is distinct from 'object'
        or not (v_files ?& array['pdf','workbook','manifest'])
        or (v_files - array['pdf','workbook','manifest']) <> '{}'::jsonb then
        raise exception using errcode = 'PT400', message = 'Invalid proof metadata.';
      end if;
      for v_kind in select jsonb_object_keys(v_files) loop
        v_size := coalesce((v_files->v_kind->>'size')::integer,0);
        if v_size not between 1 and (case v_kind when 'pdf' then 134217728 when 'workbook' then 12582912 else 4194304 end)
          or coalesce(v_files->v_kind->>'digest','') !~ '^[a-f0-9]{64}$' then
          raise exception using errcode = 'PT400', message = 'An artifact exceeds the pilot limit or has an invalid checksum.';
        end if;
      end loop;
      insert into studio_proof.tasks(id, owner, label, pages)
      values (p_task, p_owner, btrim(p_data->>'label'), (p_data->>'pages')::integer) on conflict (id) do nothing;
      insert into studio_proof.working(task, files)
      select id, v_files from studio_proof.tasks where id = p_task and owner = p_owner and status = 'uploading'
      on conflict (task) do nothing;
    end if;
  else
    if coalesce(p_invite,'') !~ '^[a-f0-9]{64}$' or coalesce(p_window,'') !~ '^[a-f0-9]{64}$' then
      raise exception using errcode = 'PT403', message = 'Open a valid proofreading link.';
    end if;
    select * into v_invite from studio_proof.invites where digest = studio_proof.digest(p_invite);
    if not found or (p_task is not null and p_task <> v_invite.task) then
      raise exception using errcode = 'PT403', message = 'This link is unavailable.';
    end if;
    p_task := v_invite.task;
  end if;

  select * into v_task from studio_proof.tasks where id = p_task for update;
  if not found or (p_owner is not null and v_task.owner <> p_owner) then
    raise exception using errcode = 'PT404', message = 'This proof is unavailable.';
  end if;
  select * into v_work from studio_proof.working where task = p_task;

  if p_owner is null then
    select * into v_invite from studio_proof.invites where id = v_invite.id for update;
    v_now := clock_timestamp();
    if not found or v_invite.revoked or v_invite.expires <= v_now or v_task.status <> 'review' then
      raise exception using errcode = 'PT403', message = 'This link has expired, closed, or been revoked.';
    end if;
    v_window := studio_proof.digest(p_window);
    v_epoch := (p_data->>'epoch')::uuid;
    if v_epoch is null or coalesce(p_data->>'client','') !~ '^[a-f0-9]{64}$' then
      raise exception using errcode = 'PT403', message = 'This review window has no valid session.';
    end if;
    v_actor := v_invite.id::text || ':' || studio_proof.digest(p_data->>'client');
    if p_action = 'claim' then
      delete from studio_proof.windows where invite = v_invite.id and expires <= v_now;
      if not exists (select 1 from studio_proof.windows where invite = v_invite.id and digest = v_window)
        and (select count(*) from studio_proof.windows where invite = v_invite.id) >= 2 then
        raise exception using errcode = 'PT409', message = 'Both windows for this link are in use.';
      end if;
      insert into studio_proof.windows values (v_invite.id, v_window, v_epoch, v_now + interval '90 seconds')
      on conflict (invite,digest) do update set expires = excluded.expires, epoch = excluded.epoch;
      p_action := 'snapshot';
    elsif p_action = 'release' then
      delete from studio_proof.windows where invite = v_invite.id and digest = v_window and epoch = v_epoch;
      return '{}'::jsonb;
    else
      if not exists (select 1 from studio_proof.windows where invite = v_invite.id and digest = v_window and epoch = v_epoch and expires > v_now) then
        raise exception using errcode = 'PT410', message = 'This review window lost its slot. Reconnect to continue.';
      end if;
      if p_action = 'heartbeat' then
        update studio_proof.windows set expires = v_now + interval '90 seconds'
        where invite = v_invite.id and digest = v_window;
        return '{}'::jsonb;
      end if;
    end if;
    if p_action not in ('snapshot','entries','event','handoff','part_read') then
      raise exception using errcode = 'PT403', message = 'This link cannot perform that action.';
    end if;
  else
    v_actor := p_owner::text;
  end if;

  if p_action in ('finish','cleanup_done') and v_task.status = 'completed' then
    return jsonb_build_object('status','completed');
  end if;
  if p_action in ('create','snapshot') then
    if p_action = 'create' and (v_task.status <> 'uploading' or v_work.files <> v_files) then
      raise exception using errcode = 'PT409', message = 'This upload was already initialized with different files.';
    end if;
    return jsonb_build_object('task',to_jsonb(v_task)-'owner','files',v_work.files,'version',v_work.version,
      'role',case when p_owner is not null then 'owner' else v_invite.role end,'handoffAt',v_work.handoff_at);
  end if;

  if p_action in ('part_begin','part_ack','part_failed','part_read') then
    if (p_action = 'part_read' and v_task.status <> 'review')
      or (p_action <> 'part_read' and v_task.status <> 'uploading') then
      raise exception using errcode = 'PT409', message = 'This proof is no longer accepting that file action.';
    end if;
    v_index := coalesce((p_data->>'part')::integer,-1);
    v_size := coalesce((v_work.files->v_kind->>'size')::integer,0);
    if v_size <= 0 or v_index < 0 or v_index >= (v_size+1048575)/1048576 then
      raise exception using errcode = 'PT400', message = 'Unknown file part.';
    end if;
    v_size := least(1048576, v_size - v_index*1048576);
    if p_action = 'part_begin' then
      if coalesce(v_hash,'') !~ '^[a-f0-9]{64}$' or (p_data->>'size')::integer is distinct from v_size then
        raise exception using errcode = 'PT400', message = 'Invalid file part.';
      end if;
      insert into studio_proof.parts(task,kind,part,digest)
      values(p_task,v_kind,v_index,v_hash) on conflict do nothing;
    end if;
    select * into v_part from studio_proof.parts where task=p_task and kind=v_kind and part=v_index;
    if not found or (p_action <> 'part_read' and v_part.digest is distinct from v_hash) then
      raise exception using errcode = 'PT409', message = 'This file part conflicts with the reserved upload.';
    end if;
    if p_action = 'part_begin' and not v_part.ready then
      if v_part.lease_until > now() then
        raise exception using errcode = 'PT409', message = 'This file part is already uploading. Retry shortly.';
      end if;
      update studio_proof.parts set lease=gen_random_uuid(), lease_until=now()+interval '3 minutes'
      where task=p_task and kind=v_kind and part=v_index returning * into v_part;
    elsif p_action in ('part_ack','part_failed') then
      if v_part.lease is null or v_part.lease is distinct from (p_data->>'lease')::uuid then
        raise exception using errcode = 'PT409', message = 'This file upload attempt is stale.';
      end if;
      update studio_proof.parts set ready=(p_action='part_ack'), lease=null, lease_until=null
      where task=p_task and kind=v_kind and part=v_index;
    elsif p_action = 'part_read' then
      if not v_part.ready then
        raise exception using errcode = 'PT404', message = 'This file part is unavailable.';
      end if;
      perform studio_proof.charge(v_size * 2);
    end if;
    return jsonb_build_object('path',p_task||'/'||v_kind||'/'||v_index,'size',v_size,'digest',v_part.digest,
      'ready',v_part.ready,'lease',v_part.lease);
  end if;

  if p_action = 'publish' then
    if v_task.status = 'review' then return '{}'::jsonb; end if;
    if v_task.status <> 'uploading' or exists (
      select 1 from jsonb_each(v_work.files) f(kind, info)
      where (select count(*) from studio_proof.parts p where p.task=p_task and p.kind=f.kind and ready)
        <> ((f.info->>'size')::integer + 1048575)/1048576
    ) then
      raise exception using errcode = 'PT409', message = 'Finish uploading all three files before sharing.';
    end if;
    update studio_proof.tasks set status='review' where id=p_task;
    return '{}'::jsonb;
  end if;

  if p_action = 'cleanup_done' and v_task.status = 'cleaning' then
    if exists (select 1 from storage.objects where bucket_id='studio-proof-private' and name like p_task||'/%') then
      raise exception using errcode = 'PT409', message = 'Some working files still need to be removed.';
    end if;
    delete from studio_proof.working where task=p_task;
    update studio_proof.tasks set status='completed', completed_at=now() where id=p_task;
    return jsonb_build_object('status','completed');
  end if;
  if p_action = 'finish' and v_task.status = 'cleaning' then
    return jsonb_build_object('status','cleaning','paths',coalesce(
      (select jsonb_agg(name) from storage.objects where bucket_id='studio-proof-private' and name like p_task||'/%'), '[]'::jsonb));
  end if;

  if v_task.status <> 'review' then
    raise exception using errcode = 'PT409', message = 'This proof is not open for review.';
  end if;
  if p_action = 'invite' then
    if p_data->>'role' not in ('review','edit') or coalesce(p_data->>'secret','') !~ '^[a-f0-9]{64}$' then
      raise exception using errcode = 'PT400', message = 'Invalid invitation.';
    end if;
    if (select count(*) from studio_proof.invites where task = p_task and not revoked and expires > now()) >= 12 then
      raise exception using errcode = 'PT409', message = 'Revoke an unused link before creating another.';
    end if;
    insert into studio_proof.invites(task,digest,role)
    values(p_task,studio_proof.digest(p_data->>'secret'),p_data->>'role') returning * into v_invite;
    return jsonb_build_object('id',v_invite.id,'expires',v_invite.expires);
  elsif p_action = 'invites' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'role',i.role,'expires',i.expires,'revoked',i.revoked,
      'windows',(select count(*) from studio_proof.windows w where w.invite=i.id and w.expires>now())))
      from studio_proof.invites i where i.task=p_task),'[]'::jsonb);
  elsif p_action = 'revoke' then
    update studio_proof.invites set revoked=true where task=p_task and id=(p_data->>'id')::uuid;
    return '{}'::jsonb;
  elsif p_action = 'entries' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'version',e.version,'data',e.data,'at',e.created_at) order by e.version)
      from (select * from studio_proof.entries where task=p_task and version>coalesce((p_data->>'after')::integer,0)
        order by version limit 150) e),'[]'::jsonb);
  elsif p_action in ('event','handoff') then
    select * into v_entry from studio_proof.entries where task=p_task and id=(p_data->>'id')::uuid;
    if found then
      if v_entry.actor <> v_actor or v_entry.data->>'type' <> (case when p_action='handoff' then 'handoff' else p_data->>'type' end) then
        raise exception using errcode = 'PT409', message = 'This change ID is already in use.';
      end if;
      return jsonb_build_object('id',v_entry.id,'version',v_entry.version);
    end if;
    if v_work.version >= 5000 or coalesce(length(btrim(p_data->>'author')),0) not between 1 and 50 then
      raise exception using errcode = 'PT400', message = 'A reviewer label is required and the review must be within its issue limit.';
    end if;
    if p_action = 'handoff' then
      v_payload := jsonb_build_object('type','handoff','author',btrim(p_data->>'author'));
    elsif p_data->>'type' = 'edit' then
      if p_owner is null and v_invite.role <> 'edit' then
        raise exception using errcode = 'PT403', message = 'This link only allows proofreading.';
      end if;
      if coalesce((p_data->>'page')::integer,0) not between 1 and v_task.pages
        or coalesce(p_data->>'field','') not in ('name','role','sector','package','course','specialization','city','state','college')
        or coalesce(length(btrim(p_data->>'value')),0) not between 1 and 240
        or (p_data->>'baseVersion')::integer is distinct from v_work.version then
        raise exception using errcode = 'PT409', message = 'The edit is invalid or the proof has changed. Refresh and compare.';
      end if;
      v_payload := jsonb_build_object('type','edit','author',btrim(p_data->>'author'),'page',(p_data->>'page')::integer,
        'field',p_data->>'field','value',btrim(p_data->>'value'));
    else
      if p_data->>'type' is distinct from 'note' or coalesce((p_data->>'page')::integer,0) not between 1 and v_task.pages
        or coalesce(length(btrim(p_data->>'message')),0) not between 1 and 2000
        or coalesce(p_data->>'mark','') not in ('pin','highlight','box','ink')
        or jsonb_typeof(p_data->'points') is distinct from 'array'
        or jsonb_array_length(p_data->'points') not between 1 and 192
        or exists (select 1 from jsonb_array_elements(p_data->'points') pt
          where jsonb_typeof(pt) is distinct from 'array' or jsonb_array_length(pt) <> 2
            or jsonb_typeof(pt->0) is distinct from 'number' or jsonb_typeof(pt->1) is distinct from 'number'
            or (pt->>0)::numeric not between 0 and 1 or (pt->>1)::numeric not between 0 and 1) then
        raise exception using errcode = 'PT400', message = 'Add a valid page mark and issue note.';
      end if;
      v_payload := jsonb_build_object('type','note','author',btrim(p_data->>'author'),'page',(p_data->>'page')::integer,
        'message',btrim(p_data->>'message'),'mark',p_data->>'mark','points',p_data->'points');
      update studio_proof.tasks set issue_count=issue_count+1 where id=p_task;
    end if;
    insert into studio_proof.entries(task,id,actor,version,data)
    values (p_task,(p_data->>'id')::uuid,v_actor,v_work.version+1,v_payload) returning * into v_entry;
    update studio_proof.working set version=v_entry.version,
      handoff_at=case when p_action='handoff' then now() else handoff_at end where task=p_task;
    return jsonb_build_object('id',v_entry.id,'version',v_entry.version);
  elsif p_action = 'download_start' then
    if v_work.handoff_at is null or (p_data->>'version')::integer is distinct from v_work.version
      or coalesce(v_hash,'') !~ '^[a-f0-9]{64}$' or coalesce(p_data->>'outcome','') not in ('marked','clean') then
      raise exception using errcode = 'PT409', message = 'Refresh the proof and receive a handoff before saving the completion PDF.';
    end if;
    delete from studio_proof.downloads where task=p_task;
    insert into studio_proof.downloads(task,version,outcome,digest)
    values(p_task,v_work.version,p_data->>'outcome',v_hash) returning * into v_download;
    return jsonb_build_object('id',v_download.id);
  elsif p_action in ('download_saved','finish') then
    select * into v_download from studio_proof.downloads where task=p_task and id=(p_data->>'id')::uuid;
    if not found or v_download.version<>v_work.version then
      raise exception using errcode = 'PT409', message = 'Save the current completion PDF first.';
    end if;
    if p_action = 'download_saved' then
      if v_download.digest is distinct from v_hash then
        raise exception using errcode = 'PT409', message = 'The saved file does not match this download.';
      end if;
      update studio_proof.downloads set saved_at=coalesce(saved_at,now()) where id=v_download.id;
      return jsonb_build_object('id',v_download.id);
    end if;
    if v_download.saved_at is null or (p_data->'confirmed') is distinct from 'true'::jsonb then
      raise exception using errcode = 'PT409', message = 'Saving the PDF and confirming deletion are both required.';
    end if;
    update studio_proof.tasks set status='cleaning',outcome=v_download.outcome where id=p_task;
    update studio_proof.invites set revoked=true where task=p_task;
    return jsonb_build_object('status','cleaning','paths',coalesce(
      (select jsonb_agg(name) from storage.objects where bucket_id='studio-proof-private' and name like p_task||'/%'), '[]'::jsonb));
  end if;
  raise exception using errcode = 'PT400', message = 'Unknown proofreading action.';
end
$$;

revoke execute on function public.studio_proof_command(text,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.studio_proof_command(text,uuid,uuid,text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
