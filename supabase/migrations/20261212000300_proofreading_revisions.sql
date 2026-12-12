begin;

create table studio_proof.revisions (
  task uuid references studio_proof.working on delete cascade,
  id uuid,
  source_version integer not null,
  pdf jsonb not null,
  manifest jsonb not null,
  number integer,
  published_version integer,
  discarding boolean not null default false,
  primary key (task,id),
  unique (task,number)
);
create unique index one_staged_revision on studio_proof.revisions(task) where number is null;

create table studio_proof.revision_parts (
  task uuid,
  revision uuid,
  kind text check (kind in ('pdf','manifest')),
  part integer,
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  ready boolean not null default false,
  lease uuid,
  lease_until timestamptz,
  primary key (task,revision,kind,part),
  foreign key (task,revision) references studio_proof.revisions(task,id) on delete cascade
);
alter table studio_proof.revisions enable row level security;
alter table studio_proof.revision_parts enable row level security;

create function studio_proof.check_revision_cleanup()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.status = 'cleaning' and old.status <> 'cleaning' and exists (
    select 1 from studio_proof.revision_parts where task=new.id and lease_until > clock_timestamp()
  ) then
    raise exception using errcode='PT409', message='A revised proof is still uploading. Retry completion shortly.';
  end if;
  return new;
end
$$;
create trigger pause_cleanup_for_revision before update of status on studio_proof.tasks
for each row execute function studio_proof.check_revision_cleanup();

create function public.studio_proof_revision(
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
  v_work studio_proof.working%rowtype;
  revision studio_proof.revisions%rowtype;
  part studio_proof.revision_parts%rowtype;
  kind text := p_data->>'kind';
  revision_id uuid := (p_data->>'revision')::uuid;
  part_no integer;
  byte_count integer;
  next_no integer;
  response jsonb;
begin
  context := public.studio_proof_command('snapshot',p_owner,p_task,p_invite,p_window,p_data);
  p_task := (context->'task'->>'id')::uuid;
  if context->'task'->>'status' <> 'review'
    or (p_action not in ('revision_current','revision_read','revision_note','revision_handoff') and context->>'role' <> 'owner') then
    raise exception using errcode='PT403', message='An active workspace and the appropriate permission are required.';
  end if;
  select * into v_work from studio_proof.working where task=p_task;

  if p_action = 'revision_current' then
    select * into revision from studio_proof.revisions r where task=p_task and number is not null order by number desc limit 1;
    if not found then return jsonb_build_object('id',null,'number',1); end if;
    return jsonb_build_object('id',revision.id,'number',revision.number,'pdf',revision.pdf,
      'manifest',revision.manifest,'version',revision.published_version);
  end if;

  if p_action = 'revision_note' then
    if p_data->>'type' is distinct from 'note' or (revision_id is not null and not exists (
      select 1 from studio_proof.revisions where task=p_task and id=revision_id and number is not null
    )) then
      raise exception using errcode='PT400', message='This note must reference a published proof.';
    end if;
    response := public.studio_proof_command('event',p_owner,p_task,p_invite,p_window,p_data);
    update studio_proof.entries set data=jsonb_set(data,'{revision}',coalesce(to_jsonb(revision_id),'null'::jsonb))
    where task=p_task and id=(response->>'id')::uuid and not (data ? 'revision');
    return response;
  end if;

  if p_action = 'revision_handoff' then
    if p_owner is not null then
      raise exception using errcode='PT403', message='A reviewer must send the handoff.';
    end if;
    select * into revision from studio_proof.revisions where task=p_task and number is not null order by number desc limit 1;
    if revision.id is distinct from revision_id then
      raise exception using errcode='PT409', message='Open the latest proof before sending a handoff.';
    end if;
    return public.studio_proof_command('handoff',p_owner,p_task,p_invite,p_window,p_data);
  end if;

  if p_action = 'revision_pending' then
    select * into revision from studio_proof.revisions where task=p_task and number is null;
    return jsonb_build_object('id',revision.id,'discarding',revision.discarding);
  end if;

  if revision_id is null then
    raise exception using errcode='PT400', message='A proof revision is required.';
  end if;
  if p_action = 'revision_start' then
    if v_work.handoff_at is null or (p_data->>'version')::integer is distinct from v_work.version then
      raise exception using errcode='PT409', message='Get a reviewer handoff and sync the current corrections before publishing.';
    end if;
    if coalesce((p_data->'pdf'->>'size')::integer,0) not between 1 and 134217728
      or coalesce((p_data->'manifest'->>'size')::integer,0) not between 1 and 4194304
      or coalesce(p_data->'pdf'->>'digest','') !~ '^[a-f0-9]{64}$'
      or coalesce(p_data->'manifest'->>'digest','') !~ '^[a-f0-9]{64}$' then
      raise exception using errcode='PT400', message='The revised PDF or manifest is invalid or exceeds the pilot size limit.';
    end if;
    if (select count(*) from studio_proof.revisions where task=p_task and number is not null) >= 2 then
      raise exception using errcode='PT429', message='This pilot retains up to two revised proofs per task.';
    end if;
    if exists(select 1 from studio_proof.revisions where task=p_task and number is null and id<>revision_id) then
      raise exception using errcode='PT409', message='A different revised proof is already staged.';
    end if;
    insert into studio_proof.revisions(task,id,source_version,pdf,manifest)
    values(p_task,revision_id,v_work.version,p_data->'pdf',p_data->'manifest') on conflict do nothing;
  end if;
  select * into revision from studio_proof.revisions where task=p_task and id=revision_id;
  if p_action in ('revision_discard','revision_discard_done') then
    if not found then return '{}'::jsonb; end if;
    if revision.number is not null or exists (
      select 1 from studio_proof.revision_parts where task=p_task and revision_parts.revision=revision_id
        and lease_until>clock_timestamp()
    ) then
      raise exception using errcode='PT409', message='Only an unpublished proof with no active uploads can be discarded.';
    end if;
    if p_action='revision_discard' then
      update studio_proof.revisions set discarding=true where task=p_task and id=revision_id;
      return jsonb_build_object('paths',coalesce((select jsonb_agg(name) from storage.objects
        where bucket_id='studio-proof-private' and name like p_task||'/revisions/'||revision_id||'/%'),'[]'::jsonb));
    end if;
    if not revision.discarding or exists (select 1 from storage.objects where bucket_id='studio-proof-private'
      and name like p_task||'/revisions/'||revision_id||'/%') then
      raise exception using errcode='PT409', message='The previous upload still has working files.';
    end if;
    delete from studio_proof.revisions where task=p_task and id=revision_id;
    return '{}'::jsonb;
  end if;
  if not found then raise exception using errcode='PT404', message='This revised proof is unavailable.'; end if;
  if revision.discarding then raise exception using errcode='PT409', message='This revised proof is being discarded.'; end if;
  if p_action = 'revision_start' then
    if revision.source_version<>v_work.version or revision.pdf<>p_data->'pdf' or revision.manifest<>p_data->'manifest' then
      raise exception using errcode='PT409', message='Refresh before uploading a newer proof.';
    end if;
    return '{}'::jsonb;
  end if;

  if p_action = 'revision_publish' then
    if revision.number is not null then
      return jsonb_build_object('id',revision.id,'number',revision.number,'version',revision.published_version);
    end if;
    if v_work.handoff_at is null or revision.source_version<>v_work.version
      or (select count(*) from studio_proof.revision_parts rp where rp.task=p_task and rp.revision=revision_id and rp.kind='pdf' and rp.ready)
         <> ((revision.pdf->>'size')::integer+1048575)/1048576
      or (select count(*) from studio_proof.revision_parts rp where rp.task=p_task and rp.revision=revision_id and rp.kind='manifest' and rp.ready)
         <> ((revision.manifest->>'size')::integer+1048575)/1048576 then
      raise exception using errcode='PT409', message='The uploaded proof is incomplete or the review changed during upload.';
    end if;
    select coalesce(max(number),1)+1 into next_no from studio_proof.revisions where task=p_task;
    update studio_proof.working set version=v_work.version+1,handoff_at=null where task=p_task;
    update studio_proof.revisions set number=next_no,published_version=v_work.version+1 where task=p_task and id=revision_id;
    insert into studio_proof.entries(task,id,actor,version,data)
    values (p_task,gen_random_uuid(),p_owner::text,v_work.version+1,
      jsonb_build_object('type','revision','number',next_no,'revision',revision_id));
    return jsonb_build_object('id',revision_id,'number',next_no,'version',v_work.version+1);
  end if;

  if coalesce(kind,'') not in ('pdf','manifest') then
    raise exception using errcode='PT400', message='Unknown revision artifact.';
  end if;
  part_no := coalesce((p_data->>'part')::integer,-1);
  byte_count := ((case kind when 'pdf' then revision.pdf else revision.manifest end)->>'size')::integer;
  if part_no not between 0 and (byte_count-1)/1048576 then
    raise exception using errcode='PT400', message='Unknown revised proof part.';
  end if;
  byte_count := least(1048576,byte_count-part_no*1048576);
  if p_action = 'revision_begin_part' then
    if revision.number is not null or revision.source_version <> v_work.version
      or coalesce(p_data->>'digest','') !~ '^[a-f0-9]{64}$'
      or (p_data->>'size')::integer is distinct from byte_count then
      raise exception using errcode='PT409', message='This upload no longer matches the current revision.';
    end if;
    insert into studio_proof.revision_parts(task,revision,kind,part,digest)
    values(p_task,revision_id,kind,part_no,p_data->>'digest') on conflict do nothing;
  end if;
  select * into part from studio_proof.revision_parts rp
  where rp.task=p_task and rp.revision=revision_id and rp.kind=p_data->>'kind' and rp.part=part_no;
  if not found or (p_action<>'revision_read' and part.digest is distinct from p_data->>'digest') then
    raise exception using errcode='PT409', message='This part does not match the staged proof.';
  end if;
  if p_action='revision_begin_part' and not part.ready then
    if part.lease_until > clock_timestamp() then
      raise exception using errcode='PT409', message='This revised file part is already uploading.';
    end if;
    update studio_proof.revision_parts rp set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '3 minutes'
    where rp.task=p_task and rp.revision=revision_id and rp.kind=p_data->>'kind' and rp.part=part_no returning * into part;
  elsif p_action in ('revision_ack_part','revision_fail_part') then
    if part.lease is null or part.lease is distinct from (p_data->>'lease')::uuid then
      raise exception using errcode='PT409', message='This upload attempt is stale.';
    end if;
    update studio_proof.revision_parts rp set ready=(p_action='revision_ack_part'),lease=null,lease_until=null
    where rp.task=p_task and rp.revision=revision_id and rp.kind=p_data->>'kind' and rp.part=part_no;
  elsif p_action='revision_read' then
    if revision.number is null or not part.ready then
      raise exception using errcode='PT404', message='This proof revision has not been published.';
    end if;
    perform studio_proof.charge(byte_count*2);
  end if;
  return jsonb_build_object('path',p_task||'/revisions/'||revision_id||'/'||kind||'/'||part_no,
    'size',byte_count,'digest',part.digest,'ready',part.ready,'lease',part.lease);
end
$$;

revoke execute on function public.studio_proof_revision(text,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.studio_proof_revision(text,uuid,uuid,text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
