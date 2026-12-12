begin;

create table studio_proof.assets (
  task uuid references studio_proof.working on delete cascade,
  id uuid,
  actor text not null,
  kind text not null check (kind in ('portrait','logo')),
  size integer not null check (size between 1 and 4194304),
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  cutout text check (cutout ~ '^[a-f0-9]{64}$'),
  ready boolean not null default false,
  primary key(task,id)
);
create table studio_proof.asset_parts (
  task uuid,
  asset uuid,
  part integer,
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  ready boolean not null default false,
  lease uuid,
  lease_until timestamptz,
  primary key(task,asset,part),
  foreign key(task,asset) references studio_proof.assets(task,id) on delete cascade
);
alter table studio_proof.assets enable row level security;
alter table studio_proof.asset_parts enable row level security;

create function studio_proof.check_asset_cleanup()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.status = 'cleaning' and old.status <> 'cleaning' and exists (
    select 1 from studio_proof.asset_parts where task=new.id and lease_until > clock_timestamp()
  ) then
    raise exception using errcode='PT409', message='A replacement image is still uploading. Retry completion shortly.';
  end if;
  return new;
end
$$;
create trigger pause_cleanup_for_upload before update of status on studio_proof.tasks
for each row execute function studio_proof.check_asset_cleanup();

create function public.studio_proof_edit(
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
  context jsonb;
  v_actor text;
  v_work studio_proof.working%rowtype;
  v_asset studio_proof.assets%rowtype;
  v_part studio_proof.asset_parts%rowtype;
  v_entry studio_proof.entries%rowtype;
  v_id uuid := (p_data->>'id')::uuid;
  v_kind text := p_data->>'kind';
  v_digest text := p_data->>'digest';
  v_cutout text := p_data->>'cutout';
  v_changes jsonb;
  v_change jsonb;
  v_value jsonb;
  v_target text;
  v_page integer;
  v_count integer;
  v_size integer;
  v_index integer;
begin
  -- Reuse the same invitation, current window lease, owner and task lock as proof reads.
  context := public.studio_proof_command('snapshot',p_owner,p_task,p_invite,p_window,p_data);
  p_task := (context->'task'->>'id')::uuid;
  if context->'task'->>'status' <> 'review'
    or (p_action <> 'asset_read' and context->>'role' not in ('owner','edit')) then
    raise exception using errcode='PT403', message='An active editing link is required.';
  end if;
  if v_id is null then
    raise exception using errcode='PT400', message='A change or image ID is required.';
  end if;
  if p_owner is not null then
    v_actor := p_owner::text;
  else
    select id::text || ':' || studio_proof.digest(p_data->>'client') into v_actor
    from studio_proof.invites where digest=studio_proof.digest(p_invite);
  end if;
  select * into v_work from studio_proof.working where task=p_task;

  if p_action = 'patch' then
    select * into v_entry from studio_proof.entries where task=p_task and id=v_id;
    if found then
      if v_entry.actor <> v_actor or v_entry.data->>'type' <> 'patch' then
        raise exception using errcode='PT409', message='This change ID is already in use.';
      end if;
      return jsonb_build_object('id',v_id,'version',v_entry.version);
    end if;
    if v_work.version >= 5000 or coalesce(length(btrim(p_data->>'author')),0) not between 1 and 50
      or jsonb_typeof(p_data->'changes') is distinct from 'array'
      or jsonb_array_length(p_data->'changes') not between 1 and 500 then
      raise exception using errcode='PT400', message='Choose a valid set of changes.';
    end if;
    if (p_data->>'baseVersion')::integer is distinct from v_work.version then
      raise exception using errcode='PT409', message='The proof changed. Refresh and compare before applying the batch.';
    end if;
    v_changes := '[]'::jsonb;
    v_count := (context->'task'->>'pages')::integer;
    for v_change in select * from jsonb_array_elements(p_data->'changes') loop
      v_page := coalesce((v_change->>'page')::integer,0);
      v_target := coalesce(v_change->>'target','');
      v_value := v_change->'value';
      if v_page not between 1 and v_count or v_value is null
        or exists (select 1 from jsonb_array_elements(v_changes) c where
          (c->>'page')::integer=v_page and c->>'target'=v_target) then
        raise exception using errcode='PT400', message='A page or duplicated change is outside this batch.';
      end if;
      if v_target in ('name','role','sector','package','course','specialization','city','state','college') then
        if v_value <> 'null'::jsonb and (jsonb_typeof(v_value)<>'string'
          or length(btrim(v_change->>'value')) not between 1 and 240) then
          raise exception using errcode='PT400', message='Provide a supported text value.';
        end if;
      elsif v_target in ('portraitLayout','logoLayout') then
        if v_value <> 'null'::jsonb and (jsonb_typeof(v_value) <> 'object'
          or coalesce(v_value->>'fit','') not in ('fit','fill')
          or coalesce((v_value->>'zoom')::numeric,-1) not between .5 and 2
          or coalesce((v_value->>'x')::numeric,-2) not between -1 and 1
          or coalesce((v_value->>'y')::numeric,-2) not between -1 and 1
          or (v_value-array['fit','zoom','x','y'])<>'{}'::jsonb) then
          raise exception using errcode='PT400', message='The image adjustment is outside its allowed frame.';
        end if;
      elsif v_target in ('portrait','logo') then
        if v_value <> 'null'::jsonb then
          select * into v_asset from studio_proof.assets
          where task=p_task and id=(v_value->>'id')::uuid and ready and kind=v_target;
          if not found or (v_asset.cutout is not null and (v_value->>'approvedCutout') is distinct from v_asset.cutout) then
            raise exception using errcode='PT409', message='Finish uploading and reviewing the replacement image.';
          end if;
          v_value := jsonb_build_object('id',v_asset.id,'size',v_asset.size,'digest',v_asset.digest,'cutout',v_asset.cutout);
        end if;
      else
        raise exception using errcode='PT400', message='This placement field is unavailable for editing.';
      end if;
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('page',v_page,'target',v_target,'value',v_value));
    end loop;
    insert into studio_proof.entries(task,id,actor,version,data)
    values (p_task,v_id,v_actor,v_work.version+1,
      jsonb_build_object('type','patch','author',btrim(p_data->>'author'),'changes',v_changes))
    returning * into v_entry;
    update studio_proof.working set version=v_entry.version where task=p_task;
    return jsonb_build_object('id',v_entry.id,'version',v_entry.version);
  end if;

  if p_action = 'asset_start' then
    v_size := coalesce((p_data->>'size')::integer,0);
    if coalesce(v_kind,'') not in ('portrait','logo') or v_size not between 1 and 4194304
      or coalesce(v_digest,'') !~ '^[a-f0-9]{64}$'
      or (v_cutout is not null and (v_kind <> 'portrait' or v_cutout !~ '^[a-f0-9]{64}$')) then
      raise exception using errcode='PT400', message='Invalid prepared image.';
    end if;
    if coalesce((select sum(size) from studio_proof.assets where task=p_task and id<>v_id),0)+v_size > 67108864 then
      raise exception using errcode='PT429', message='This proof has reached its replacement image allowance.';
    end if;
    insert into studio_proof.assets(task,id,actor,kind,size,digest,cutout)
    values(p_task,v_id,v_actor,v_kind,v_size,v_digest,v_cutout) on conflict do nothing;
  end if;
  select * into v_asset from studio_proof.assets where task=p_task and id=v_id;
  if not found or (p_action <> 'asset_read' and v_asset.actor<>v_actor) then
    raise exception using errcode='PT404', message='This replacement image is unavailable.';
  end if;
  if p_action = 'asset_start' then
    if v_asset.digest<>v_digest or v_asset.size<>v_size or v_asset.kind<>v_kind or v_asset.cutout is distinct from v_cutout then
      raise exception using errcode='PT409', message='This replacement image does not match its staged upload.';
    end if;
    return '{}'::jsonb;
  end if;
  if p_action = 'asset_publish' then
    if (select count(*) from studio_proof.asset_parts where task=p_task and asset=v_id and ready)<>(v_asset.size+1048575)/1048576 then
      raise exception using errcode='PT409', message='Finish uploading the replacement image.';
    end if;
    update studio_proof.assets set ready=true where task=p_task and id=v_id;
    return '{}'::jsonb;
  end if;

  v_index := coalesce((p_data->>'part')::integer,-1);
  if v_index not between 0 and (v_asset.size-1)/1048576 then
    raise exception using errcode='PT400', message='Unknown replacement image part.';
  end if;
  v_size := least(1048576,v_asset.size-v_index*1048576);
  if p_action = 'asset_begin_part' then
    if coalesce(v_digest,'') !~ '^[a-f0-9]{64}$' or (p_data->>'size')::integer is distinct from v_size then
      raise exception using errcode='PT400', message='Invalid replacement image part.';
    end if;
    insert into studio_proof.asset_parts(task,asset,part,digest) values(p_task,v_id,v_index,v_digest) on conflict do nothing;
  end if;
  select * into v_part from studio_proof.asset_parts where task=p_task and asset=v_id and part=v_index;
  if not found or (p_action<>'asset_read' and v_part.digest is distinct from v_digest) then
    raise exception using errcode='PT409', message='This image part conflicts with the reserved upload.';
  end if;
  if p_action='asset_begin_part' and not v_part.ready then
    if v_part.lease_until > clock_timestamp() then
      raise exception using errcode='PT409', message='This image part is already uploading.';
    end if;
    update studio_proof.asset_parts set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '3 minutes'
    where task=p_task and asset=v_id and part=v_index returning * into v_part;
  elsif p_action in ('asset_ack_part','asset_fail_part') then
    if v_part.lease is null or v_part.lease is distinct from (p_data->>'lease')::uuid then
      raise exception using errcode='PT409', message='This image upload attempt is stale.';
    end if;
    update studio_proof.asset_parts set ready=(p_action='asset_ack_part'),lease=null,lease_until=null
    where task=p_task and asset=v_id and part=v_index;
  elsif p_action='asset_read' then
    if not v_asset.ready or not v_part.ready or (v_asset.actor<>v_actor and p_owner is null and not exists (
      select 1 from studio_proof.entries e cross join lateral jsonb_array_elements(e.data->'changes') c
      where e.task=p_task and e.data->>'type'='patch' and c->'value'->>'id'=v_id::text
    )) then
      raise exception using errcode='PT404', message='This image has not been shared in the review.';
    end if;
    perform studio_proof.charge(v_size*2);
  end if;
  return jsonb_build_object('path',p_task||'/assets/'||v_id||'/'||v_index,'size',v_size,
    'digest',v_part.digest,'ready',v_part.ready,'lease',v_part.lease);
end
$$;

revoke execute on function public.studio_proof_edit(text,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.studio_proof_edit(text,uuid,uuid,text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
