-- Keep every Term One / Term Two list. Old ones without a year become 2026,
-- and each Home Schooling subject gets a Term One 2027 and Term Two 2027 list.
-- The Arts and Languages folders are added so all 8 learning areas have a home.
-- Safe to run again: nothing is duplicated and nothing is removed.
create or replace function hs_private.hs_term_lists_2027(spaces jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  out_spaces jsonb := '[]'::jsonb;
  space jsonb; folders jsonb; out_folders jsonb; folder jsonb; lists jsonb; lst jsonb; out_lists jsonb;
  wanted text; term text; slug text;
begin
  for space in select value from jsonb_array_elements(spaces) loop
    folders := coalesce(nullif(space->'folders', 'null'::jsonb), '[]'::jsonb);
    if space->>'name' = 'Home Schooling' then
      foreach wanted in array array['The Arts','Languages'] loop
        if not exists (select 1 from jsonb_array_elements(folders) f where f->>'name' = wanted) then
          folders := folders || jsonb_build_array(jsonb_build_object(
            'id', (space->>'id') || '-' || lower(replace(wanted, ' ', '-')),
            'name', wanted, 'lists', '[]'::jsonb, 'folders', '[]'::jsonb));
        end if;
      end loop;
    end if;
    out_folders := '[]'::jsonb;
    for folder in select value from jsonb_array_elements(folders) loop
      lists := coalesce(nullif(folder->'lists', 'null'::jsonb), '[]'::jsonb);
      out_lists := '[]'::jsonb;
      for lst in select value from jsonb_array_elements(lists) loop
        if lst->>'name' ~* '\mterm (one|two)\M' and lst->>'name' !~ '20[0-9]{2}' then
          lst := jsonb_set(lst, '{name}', to_jsonb(regexp_replace(lst->>'name', '\m(term (?:one|two))\M', '\1 2026', 'i')));
        end if;
        out_lists := out_lists || jsonb_build_array(lst);
      end loop;
      if space->>'name' = 'Home Schooling' then
        foreach term in array array['Term One 2027','Term Two 2027'] loop
          slug := case term when 'Term One 2027' then 't1' else 't2' end;
          if not exists (select 1 from jsonb_array_elements(out_lists) l where l->>'name' like term || '%') then
            out_lists := out_lists || jsonb_build_array(jsonb_build_object('id', slug || '-2027-' || (folder->>'id'), 'name', term));
          end if;
        end loop;
      end if;
      out_folders := out_folders || jsonb_build_array(jsonb_set(folder, '{lists}', out_lists));
    end loop;
    out_spaces := out_spaces || jsonb_build_array(jsonb_set(space, '{folders}', out_folders));
  end loop;
  return out_spaces;
end;
$fn$;

update public.hs_spaces
set data = hs_private.hs_term_lists_2027(data)
where jsonb_typeof(data) = 'array'
  and data is distinct from hs_private.hs_term_lists_2027(data);

drop function hs_private.hs_term_lists_2027(jsonb);
