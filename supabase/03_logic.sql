-- MergeSpace on Supabase - STEP 3 of 3: rules, security and live features
-- Run this AFTER 01_tables.sql and 02_restore_data.sql.

set check_function_bodies = off;

CREATE FUNCTION public.accept_workspace_invitation(target_invitation uuid) RETURNS public.workspace_members
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  invitation public.invitations;
  membership public.workspace_members;
  recipient_email text := lower(coalesce(
    auth.jwt() ->> 'email',
    (select email from auth.users where id = auth.uid())
  ));
begin
  select * into invitation
  from public.invitations
  where id = target_invitation
    and status = 'pending'
    and lower(email) = recipient_email
  for update;

  if invitation.id is null then
    raise exception 'Invitation not found or it does not belong to this account';
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (invitation.workspace_id, auth.uid(), invitation.role)
  on conflict (workspace_id, user_id) do update set role = excluded.role
  returning * into membership;

  update public.invitations set status = 'accepted' where id = invitation.id;
  return membership;
end;
$$;

CREATE FUNCTION public.create_owner_membership() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  insert into public.workspace_members (workspace_id, user_id, role) values (new.id, new.owner_id, 'owner');
  insert into public.files (workspace_id, name, language, content) values
    (new.id, 'index.html', 'html', '<main class="welcome">\n  <h1>Build together.</h1>\n</main>'),
    (new.id, 'styles.css', 'css', '.welcome { font-family: sans-serif; }'),
    (new.id, 'app.js', 'javascript', 'console.log("Hello, MergeSpace");');
  return new;
end;
$$;

CREATE FUNCTION public.create_workspace(workspace_name text, workspace_description text DEFAULT ''::text, workspace_color text DEFAULT 'coral'::text) RETURNS public.workspaces
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
	created_workspace public.workspaces;
	authenticated_user uuid;
begin
	authenticated_user := nullif(auth.jwt() ->> 'sub', '')::uuid;
	if authenticated_user is null then
		raise exception 'You must be signed in to create a workspace';
	end if;

	insert into public.workspaces (name, description, color, owner_id)
	values (workspace_name, workspace_description, workspace_color, authenticated_user)
	returning * into created_workspace;

	return created_workspace;
end;
$$;

CREATE FUNCTION public.decline_workspace_invitation(target_invitation uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  update public.invitations
  set status = 'declined'
  where id = target_invitation
    and status = 'pending'
    and lower(email) = lower(auth.jwt() ->> 'email');
  if not found then raise exception 'Invitation not found or it does not belong to this account'; end if;
end;
$$;

CREATE FUNCTION public.is_workspace_member(target_workspace uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspaces
    WHERE id = target_workspace AND owner_id = auth.uid()
  ) OR EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = target_workspace AND user_id = auth.uid()
  );
$$;

CREATE FUNCTION public.is_workspace_owner(target_workspace uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspaces
    WHERE id = target_workspace AND owner_id = auth.uid()
  ) OR EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = target_workspace AND user_id = auth.uid() AND role = 'owner'
  );
$$;

CREATE FUNCTION public.list_workspace_messages(target_workspace uuid, before_ts timestamp with time zone DEFAULT NULL::timestamp with time zone, page_size integer DEFAULT 50) RETURNS TABLE(id uuid, workspace_id uuid, user_id uuid, body text, created_at timestamp with time zone, edited_at timestamp with time zone, name text, avatar_url text)
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  select m.id, m.workspace_id, m.user_id, m.body, m.created_at, m.edited_at, p.name, p.avatar_url
  from public.messages m
  left join public.profiles p on p.id = m.user_id
  where m.workspace_id = target_workspace
    and (before_ts is null or m.created_at < before_ts)
  order by m.created_at desc
  limit least(greatest(page_size, 1), 100)
$$;

CREATE FUNCTION public.messages_guard_update() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.user_id is distinct from old.user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Only the message text can be edited';
  end if;
  if new.body is distinct from old.body then
    new.edited_at := now();
  end if;
  return new;
end;
$$;

CREATE FUNCTION public.messages_rate_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
begin
  if (select count(*) from public.messages m
        where m.user_id = new.user_id
          and m.workspace_id = new.workspace_id
          and m.created_at > now() - interval '10 seconds') >= 10 then
    raise exception 'You are sending messages too quickly. Please wait a moment.';
  end if;
  return new;
end;
$$;

CREATE FUNCTION public.my_pending_workspace_invitations() RETURNS TABLE(id uuid, workspace_id uuid, email text, role text, invited_by uuid, status text, created_at timestamp with time zone, inviter_email text, workspace_name text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select invitation.id,
    invitation.workspace_id,
    invitation.email,
    invitation.role,
    invitation.invited_by,
    invitation.status,
    invitation.created_at,
    (select account.email from auth.users account where account.id = invitation.invited_by),
    workspace.name
  from public.invitations invitation
  join public.workspaces workspace on workspace.id = invitation.workspace_id
  where invitation.status = 'pending'
    and lower(invitation.email) = lower(coalesce(
      auth.jwt() ->> 'email',
      (select account.email from auth.users account where account.id = auth.uid())
    ))
  order by invitation.created_at desc;
$$;

CREATE FUNCTION public.notify_chat_message_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
declare
  ws uuid;
  evt text;
  payload jsonb;
begin
  if tg_op = 'DELETE' then
    ws := old.workspace_id;
    evt := 'chat_message_deleted';
    payload := jsonb_build_object('id', old.id, 'workspace_id', old.workspace_id);
  else
    ws := new.workspace_id;
    evt := case when tg_op = 'INSERT' then 'chat_message' else 'chat_message_updated' end;
    payload := jsonb_build_object(
      'id', new.id,
      'workspace_id', new.workspace_id,
      'user_id', new.user_id,
      'body', new.body,
      'created_at', new.created_at,
      'edited_at', new.edited_at,
      'name', (select p.name from public.profiles p where p.id = new.user_id),
      'avatar_url', (select p.avatar_url from public.profiles p where p.id = new.user_id)
    );
  end if;
  begin
    perform realtime.send(payload, evt, 'workspace:' || ws::text, true);
  exception when others then
    null; -- never fail the message because realtime is unavailable
  end;
  return coalesce(new, old);
end;
$$;

CREATE FUNCTION public.notify_workspace_membership_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
begin
  perform realtime.send(jsonb_build_object('workspace_id', coalesce(new.workspace_id, old.workspace_id)), 'workspace_members_changed', 'workspace:' || coalesce(new.workspace_id, old.workspace_id)::text, true);
  return coalesce(new, old);
end;
$$;

CREATE FUNCTION public.restrict_editor_file_changes() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
begin
  if not public.is_workspace_owner(old.workspace_id)
     and (new.workspace_id is distinct from old.workspace_id
       or new.name is distinct from old.name
       or new.language is distinct from old.language) then
    raise exception 'Editors may edit file content only';
  end if;
  return new;
end;
$$;

CREATE FUNCTION public.send_workspace_invitation(p_workspace_id uuid, p_email text, p_role text DEFAULT 'editor'::text, p_invited_by uuid DEFAULT NULL::uuid) RETURNS public.invitations
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
declare
  v_invitation public.invitations;
  v_caller_id  uuid := auth.uid();
  v_email      text := lower(trim(p_email));
  v_role       text := coalesce(p_role, 'editor');
begin
  -- Caller must be authenticated
  if v_caller_id is null then
    raise exception 'Not authenticated';
  end if;

  -- Validate email
  if v_email = '' then
    raise exception 'Email address is required';
  end if;

  -- Validate role
  if v_role not in ('owner', 'editor') then
    raise exception 'Role must be owner or editor';
  end if;

  -- Only workspace owners may invite
  if not public.is_workspace_owner(p_workspace_id) then
    raise exception 'Only workspace owners can send invitations';
  end if;

  -- Upsert: if a pending invitation already exists for this email+workspace, update it
  insert into public.invitations (workspace_id, email, role, invited_by, status)
  values (p_workspace_id, v_email, v_role, v_caller_id, 'pending')
  on conflict (workspace_id, email)
    do update set role = excluded.role, invited_by = excluded.invited_by, status = 'pending'
  returning * into v_invitation;

  return v_invitation;
end;
$$;

CREATE TRIGGER files_restrict_editor_changes BEFORE UPDATE ON public.files FOR EACH ROW EXECUTE FUNCTION public.restrict_editor_file_changes();

CREATE TRIGGER messages_guard_update BEFORE UPDATE ON public.messages FOR EACH ROW EXECUTE FUNCTION public.messages_guard_update();

CREATE TRIGGER messages_notify AFTER INSERT OR DELETE OR UPDATE ON public.messages FOR EACH ROW EXECUTE FUNCTION public.notify_chat_message_changed();

CREATE TRIGGER messages_rate_limit BEFORE INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.messages_rate_limit();

CREATE TRIGGER workspace_members_membership_changed AFTER INSERT OR DELETE OR UPDATE OF role ON public.workspace_members FOR EACH ROW EXECUTE FUNCTION public.notify_workspace_membership_changed();

CREATE TRIGGER workspace_owner_setup AFTER INSERT ON public.workspaces FOR EACH ROW EXECUTE FUNCTION public.create_owner_membership();

ALTER TABLE public.files ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

CREATE POLICY files_delete_owner ON public.files FOR DELETE TO authenticated USING (public.is_workspace_owner(workspace_id));

CREATE POLICY files_insert_owner ON public.files FOR INSERT TO authenticated WITH CHECK (public.is_workspace_owner(workspace_id));

CREATE POLICY files_read_member ON public.files FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));

CREATE POLICY files_update_member ON public.files FOR UPDATE TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));

CREATE POLICY invitations_insert_owner ON public.invitations FOR INSERT TO authenticated WITH CHECK (public.is_workspace_owner(workspace_id));

CREATE POLICY invitations_read_invitee ON public.invitations FOR SELECT TO authenticated USING ((lower(email) = lower((auth.jwt() ->> 'email'::text))));

CREATE POLICY invitations_read_member ON public.invitations FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));

CREATE POLICY invitations_update_owner ON public.invitations FOR UPDATE TO authenticated USING (public.is_workspace_owner(workspace_id));

CREATE POLICY members_delete_owner ON public.workspace_members FOR DELETE TO authenticated USING (public.is_workspace_owner(workspace_id));

CREATE POLICY members_insert_owner ON public.workspace_members FOR INSERT TO authenticated WITH CHECK (public.is_workspace_owner(workspace_id));

CREATE POLICY members_read_member ON public.workspace_members FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));

CREATE POLICY members_update_owner ON public.workspace_members FOR UPDATE TO authenticated USING (public.is_workspace_owner(workspace_id)) WITH CHECK (public.is_workspace_owner(workspace_id));

CREATE POLICY messages_delete_own_or_owner ON public.messages FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR public.is_workspace_owner(workspace_id)));

CREATE POLICY messages_insert_member ON public.messages FOR INSERT TO authenticated WITH CHECK ((public.is_workspace_member(workspace_id) AND (user_id = auth.uid())));

CREATE POLICY messages_read_member ON public.messages FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));

CREATE POLICY messages_update_own ON public.messages FOR UPDATE TO authenticated USING (((user_id = auth.uid()) AND public.is_workspace_member(workspace_id))) WITH CHECK (((user_id = auth.uid()) AND public.is_workspace_member(workspace_id)));

CREATE POLICY profiles_read ON public.profiles FOR SELECT TO authenticated USING (true);

CREATE POLICY profiles_update_self ON public.profiles TO authenticated USING ((id = auth.uid())) WITH CHECK ((id = auth.uid()));

CREATE POLICY workspaces_delete_owner ON public.workspaces FOR DELETE TO authenticated USING (public.is_workspace_owner(id));

CREATE POLICY workspaces_insert_owner ON public.workspaces FOR INSERT TO authenticated WITH CHECK ((owner_id = (NULLIF((auth.jwt() ->> 'sub'::text), ''::text))::uuid));

CREATE POLICY workspaces_read_member ON public.workspaces FOR SELECT TO authenticated USING (public.is_workspace_member(id));

CREATE POLICY workspaces_update_owner ON public.workspaces FOR UPDATE TO authenticated USING (public.is_workspace_owner(id));

-- ---------- extras needed on Supabase ----------

-- Create a profile row automatically whenever someone signs up or signs in for the first time.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(new.email, '@', 1), 'Member'))
  on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Only signed-in users may call these functions.
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated, service_role;

-- Private realtime rooms: only members of a workspace may listen or send in "workspace:<id>".
drop policy if exists "workspace members receive" on realtime.messages;
create policy "workspace members receive" on realtime.messages for select to authenticated
using (
  realtime.messages.extension in ('broadcast', 'presence')
  and (select realtime.topic()) like 'workspace:%'
  and public.is_workspace_member(nullif(split_part((select realtime.topic()), ':', 2), '')::uuid)
);
drop policy if exists "workspace members send" on realtime.messages;
create policy "workspace members send" on realtime.messages for insert to authenticated
with check (
  realtime.messages.extension in ('broadcast', 'presence')
  and (select realtime.topic()) like 'workspace:%'
  and public.is_workspace_member(nullif(split_part((select realtime.topic()), ':', 2), '')::uuid)
);
