-- Permission checks for the school records tables.
-- Run on a scratch database that has the schema and two fictional students.
-- Everything happens in a transaction that is rolled back.
begin;
create function pg_temp.act(uid text, mail text, role text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',uid,'email',mail,'role','authenticated','app_metadata',json_build_object('role',role))::text, true);
$$;
create function pg_temp.denied(label text, stmt text) returns void language plpgsql as $$
declare n int;
begin
  begin execute stmt; get diagnostics n = row_count; exception when insufficient_privilege or check_violation then return; end;
  if n > 0 then raise exception 'SHOULD BE DENIED: %', label; end if;
end $$;
create function pg_temp.want(label text, ok boolean) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', label; end if; end $$;
\set one '''00000000-0000-4000-8000-000000000002'''
\set two '''00000000-0000-4000-8000-000000000003'''

set local role authenticated;
select pg_temp.act('00000000-0000-4000-8000-000000000001','manager@example.com','manager');
insert into hs_lesson_plans(task_id,learning_areas,goal) values ('today1','{maths}','Add fractions'),('b1','{maths}','Sam goal');
insert into hs_assessments(student_id,task_id,title,learning_area,score,max_score) values (:one,'today1','Quiz','maths',8,10),(:two,'b1','Sam quiz','maths',5,10);
insert into hs_skills(student_id,learning_area,name,level) values (:one,'maths','Fractions',2);
insert into hs_courses(student_id,title,school_year,year_level) values (:one,'Maths 9',2027,9);
insert into hs_goals(id,student_id,name) values ('g1',:one,'Set by parent'),('g2',null,'Everyone'),('g3',:two,'Sam');

select pg_temp.act('00000000-0000-4000-8000-000000000002','student.one@example.com','student');
select pg_temp.want('own plan only', (select array_agg(task_id) from hs_lesson_plans) = '{today1}');
select pg_temp.want('own marks only', (select count(*) from hs_assessments) = 1);
select pg_temp.want('goals', (select count(*) from hs_goals) = 2);
select pg_temp.denied('student adds mark', $$insert into hs_assessments(student_id,title,learning_area,score,max_score) values ('00000000-0000-4000-8000-000000000002','x','maths',10,10)$$);
select pg_temp.denied('student edits mark', $$update hs_assessments set score=10$$);
select pg_temp.denied('student deletes mark', $$delete from hs_assessments$$);
select pg_temp.denied('student edits skill', $$update hs_skills set level=4$$);
select pg_temp.denied('student edits course', $$update hs_courses set final_mark=100$$);
select pg_temp.denied('student edits plan', $$update hs_lesson_plans set goal='x'$$);
select pg_temp.denied('student edits parent goal', $$update hs_goals set target=1 where id='g1'$$);
select pg_temp.denied('student deletes parent goal', $$delete from hs_goals where id in ('g1','g2')$$);
insert into hs_goals(id,student_id,name) values ('mine',:one,'Mine');
insert into hs_submissions(task_id,student_id,reflection) values ('today1',:one,'done');
select pg_temp.denied('hand in for sibling', $$insert into hs_submissions(task_id,student_id) values ('b1','00000000-0000-4000-8000-000000000002')$$);
select pg_temp.denied('hand in as sibling', $$insert into hs_submissions(task_id,student_id) values ('today1','00000000-0000-4000-8000-000000000003')$$);
insert into hs_training(student_id,session_date,kind,minutes,effort) values (:one,'2027-01-02','football',60,6);
select pg_temp.denied('training for sibling', $$insert into hs_training(student_id,session_date,kind,minutes,effort) values ('00000000-0000-4000-8000-000000000003','2027-01-02','football',60,6)$$);
insert into hs_user_state(user_id,key,data) values (:one,'savedViews','[]');
select pg_temp.denied('other settings', $$insert into hs_user_state(user_id,key,data) values ('00000000-0000-4000-8000-000000000003','savedViews','[]')$$);
select pg_temp.denied('server config', $$select * from hs_server_config$$);
select pg_temp.denied('tutor switch', $$update hs_tutor_settings set enabled=true$$);
select pg_temp.denied('tutor write', $$insert into hs_tutor_messages(student_id,role,content) values ('00000000-0000-4000-8000-000000000002','assistant','x')$$);
select pg_temp.denied('push to other host', $$insert into hs_push_subscriptions(endpoint,p256dh,auth) values ('https://example.com/x','aaaaaaaaaaaaaaaaaaaaaaaa','aaaaaaaaaaaa')$$);
select pg_temp.denied('push host trick', $$insert into hs_push_subscriptions(endpoint,p256dh,auth) values ('https://fcm.googleapis.com.evil.com/x','aaaaaaaaaaaaaaaaaaaaaaaa','aaaaaaaaaaaa')$$);
insert into hs_push_subscriptions(endpoint,p256dh,auth) values ('https://fcm.googleapis.com/fcm/send/x','aaaaaaaaaaaaaaaaaaaaaaaa','aaaaaaaaaaaa');

select pg_temp.act('00000000-0000-4000-8000-000000000003','student.two@example.com','student');
select pg_temp.want('no sibling work', (select count(*) from hs_submissions) + (select count(*) from hs_training) + (select count(*) from hs_push_subscriptions) + (select count(*) from hs_user_state) = 0);

select pg_temp.act('00000000-0000-4000-8000-000000000001','manager@example.com','manager');
select pg_temp.want('manager sees work', (select count(*) from hs_submissions) = 1);
update hs_tasks set data = data || '{"notes":"x"}' where id='today1';
select pg_temp.want('revision moved', (select revision from hs_tasks where id='today1') = 1);
delete from hs_tasks where id='today1';
select pg_temp.want('mark survives lesson', (select count(*) from hs_assessments where title='Quiz' and task_id is null) = 1);

set local role anon;
select pg_temp.act('','','');
select pg_temp.denied('anon marks', $$select * from hs_assessments$$);
select pg_temp.denied('anon courses', $$select * from hs_courses$$);
select 'school records permissions ok' as result;
rollback;
