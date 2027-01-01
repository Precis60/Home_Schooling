import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync, webcrypto, randomBytes } from 'node:crypto';
import './hub-core.js';
import './hub-sync.js';
import { createVapid, encrypt, authorization, allowedEndpoint, fromBase64Url, toBase64Url } from './supabase/functions/reminders/webpush.ts';
import { dueReminders, melbourneNow } from './supabase/functions/reminders/due.ts';

const Core = globalThis.HubCore;
const { createSync } = globalThis.HubSync;

test('term lists keep their name and gain a year, and are never dropped', () => {
  assert.equal(Core.addYearToTerm('Term One', 2026), 'Term One 2026');
  assert.equal(Core.addYearToTerm('Term Two Lessons', 2026), 'Term Two 2026 Lessons');
  assert.equal(Core.addYearToTerm('Term One 2027', 2026), 'Term One 2027');
  assert.equal(Core.addYearToTerm('Term 4 (2026): Maths', 2027), 'Term 4 (2026): Maths');
  assert.equal(Core.addYearToTerm('Reading & Literature', 2026), 'Reading & Literature');
});

test('terms, weeks and Victorian public holidays', () => {
  assert.equal(Core.termFor('2027-01-27').name, 'Term One 2027');
  assert.equal(Core.termFor('2027-01-02'), null);
  assert.equal(Core.currentOrNextTerm('2027-01-02').name, 'Term One 2027');
  const term = Core.termById('2026-4');
  assert.equal(Core.weekOfTerm(term, '2026-10-05'), 1);
  assert.equal(Core.weekOfTerm(term, '2026-12-18'), 11);
  const days = Core.termHolidays(2027);
  assert.equal(days['2027-03-08'], 'Labour Day');
  assert.equal(days['2027-06-14'], "King's Birthday");
  assert.equal(days['2027-11-02'], 'Melbourne Cup Day');
});

test('learning areas come from the lesson, then the list, then the names', () => {
  assert.deepEqual(Core.areasFor({ planAreas: ['arts'], listAreas: ['maths'], folderName: 'English' }), { areas: ['arts'], source: 'lesson' });
  assert.deepEqual(Core.areasFor({ listAreas: ['maths'], folderName: 'English' }), { areas: ['maths'], source: 'list' });
  const guess = name => Core.areasFor({ folderName: name }).areas[0];
  assert.deepEqual(['Mathematics', 'Physical Education', 'Science', 'Business & Legal', 'Economics & Investment', 'English', 'Humanities', 'Coding', 'The Arts', 'Languages'].map(guess),
    ['maths', 'hpe', 'science', 'humanities', 'humanities', 'english', 'humanities', 'technology', 'arts', 'languages']);
  assert.equal(Core.areasFor({ folderName: 'Chores', listName: 'Misc' }).source, 'none');
});

test('coverage shows gaps, skips cancelled lessons and shares time', () => {
  const lesson = (areas, done, extra) => ({ areas, done, minutes: 60, ...extra });
  const result = Core.coverage([lesson(['maths'], true), lesson(['maths', 'science'], true), lesson(['english'], false), lesson(['arts'], true, { skipped: true }), lesson([], true)]);
  const row = id => result.rows.find(item => item.id === id);
  assert.equal(result.rows.length, 8);
  assert.deepEqual([row('maths').done, row('maths').minutes, row('science').minutes], [2, 90, 30]);
  assert.equal(row('english').state, 'planned');
  assert.equal(row('arts').state, 'none');
  assert.equal(result.untagged, 1);
});

test('two people editing different things both keep their work', () => {
  const base = { title: 'A', notes: '', status: 'Planned', timeLogged: 10, comments: [{ id: 'c1', text: 'x', createdAt: '1' }], tags: ['a', 'b'] };
  const mine = { ...base, status: 'Completed', timeLogged: 25, comments: base.comments.concat({ id: 'c2', text: 'mine', createdAt: '3' }), tags: ['a'] };
  const theirs = { ...base, notes: 'Good work', timeLogged: 15, comments: base.comments.concat({ id: 'c3', text: 'theirs', createdAt: '2' }), tags: ['a', 'b', 'c'] };
  const { value, clashes } = Core.merge3(base, mine, theirs);
  assert.deepEqual([value.status, value.notes, value.timeLogged], ['Completed', 'Good work', 30]);
  assert.deepEqual(value.comments.map(item => item.id), ['c1', 'c3', 'c2']);
  assert.deepEqual(value.tags, ['a', 'c']);
  assert.deepEqual(clashes, []);
  const both = Core.merge3({ notes: 'a' }, { notes: 'a mine' }, { notes: 'a theirs' });
  assert.ok(both.value.notes.includes('a mine') && both.value.notes.includes('a theirs'));
  assert.deepEqual(both.clashes, ['notes']);
});

test('folder trees merge by id', () => {
  const base = [{ id: 's', name: 'S', folders: [{ id: 'f', name: 'F', lists: [{ id: 'l1', name: 'L1' }, { id: 'l2', name: 'L2' }] }] }];
  const mine = Core.clone(base); mine[0].folders[0].lists.push({ id: 'l3', name: 'L3' });
  const theirs = Core.clone(base); theirs[0].folders[0].lists = [{ id: 'l1', name: 'Renamed' }];
  assert.deepEqual(Core.merge3(base, mine, theirs).value[0].folders[0].lists, [{ id: 'l1', name: 'Renamed' }, { id: 'l3', name: 'L3' }]);
});

test('missed lessons are spread over term days only, oldest first', () => {
  const moves = Core.reschedule([{ id: 'b', startDate: '2026-12-02' }, { id: 'a', startDate: '2026-12-01' }, { id: 'c', startDate: '2026-12-03' }],
    { start: '2027-01-02', days: [1, 2, 3, 4, 5], perDay: 2, load: { '2027-01-27': 1 } });
  assert.deepEqual(moves.map(move => [move.id, move.to]), [['a', '2027-01-27'], ['b', '2027-01-28'], ['c', '2027-01-28']]);
});

test('building a term skips holidays and numbers sessions', () => {
  const term = Core.termById('2027-1');
  const list = Core.buildTerm(term, [{ listId: 'l', title: 'Maths', days: [1, 3], startTime: '09:00', minutes: 75 }]);
  assert.equal(list[0].startDate, '2027-01-27');
  assert.equal(list[0].title, 'T01W01S01: Maths');
  assert.equal(list[0].dueTime, '10:15');
  assert.ok(!list.some(item => item.startDate === '2027-03-08'));
  assert.ok(list.every(item => item.startDate >= term.start && item.startDate <= term.end));
  assert.ok(Core.buildTerm(term, [{ listId: 'l', title: 'M', days: [1], startTime: '', minutes: 60 }], { from: '2027-03-01' }).every(item => item.startDate >= '2027-03-01'));
});

test('marks, core courses and training trend', () => {
  assert.equal(Core.average([{ score: 8, max_score: 10 }, { score: 9, max_score: 20 }, { score: null, max_score: null }]), 62.5);
  const course = (core_area, credits, final_mark = 80) => ({ core_area, credits, final_mark });
  const full = Core.coreProgress([course('english', 5), course('maths', 4), course('science', 2), course('social', 2), course('additional', 3)]);
  assert.equal(full.total, 16);
  assert.equal(Core.coreProgress([course('english', 4, null), course('none', 4)]).total, 0);
  assert.equal(Core.coreProgress([course('english', 30)]).total, 9);
  const session = (session_date, minutes) => ({ session_date, minutes, effort: 5 });
  const steady = ['2026-12-08', '2026-12-15', '2026-12-22'].map(day => session(day, 60));
  assert.equal(Core.trainingTrend(steady.concat(session('2026-12-29', 120)), '2027-01-02').jump, true);
  assert.equal(Core.trainingTrend(steady.concat(session('2026-12-29', 70)), '2027-01-02').jump, false);
  assert.equal(Core.trainingTrend([session('2026-12-29', 300)], '2027-01-02').jump, false);
});

// ----- a tiny stand-in for the database table
function fakeTable(seed = {}) {
  const rows = new Map(Object.entries(seed).map(([id, data]) => [id, { id, data, revision: 0 }]));
  const state = { rows, online: true, refuse: false, beforeWrite: null };
  const copy = value => JSON.parse(JSON.stringify(value));
  state.client = { from() {
    let op = 'select', body = null; const match = {};
    const query = {
      select() { return query; }, insert(row) { op = 'insert'; body = copy(row); return query; }, update(row) { op = 'update'; body = copy(row); return query; }, delete() { op = 'delete'; return query; },
      eq(column, value) { match[column] = value; return query; },
      async then(resolve) {
        if (!state.online) return resolve({ error: { message: 'offline' }, status: 0 });
        if (op !== 'select' && state.beforeWrite) { const run = state.beforeWrite; state.beforeWrite = null; run(); }
        if (op !== 'select' && state.refuse) return resolve({ error: { code: '42501' }, status: 403 });
        const row = rows.get(match.id || (body && body.id));
        if (op === 'insert') {
          if (row) return resolve({ error: { code: '23505' }, status: 409 });
          rows.set(body.id, { id: body.id, data: body.data, revision: 0 });
          return resolve({ data: [{ revision: 0 }], error: null, status: 201 });
        }
        if (op === 'delete') { rows.delete(match.id); return resolve({ error: null, status: 204 }); }
        if (!row || ('revision' in match && row.revision !== match.revision)) return resolve({ data: [], error: null, status: 200 });
        if (op === 'update') { row.data = body.data; row.revision += 1; return resolve({ data: [{ revision: row.revision }], error: null, status: 200 }); }
        return resolve({ data: [copy(row)], error: null, status: 200 });
      },
    };
    return query;
  } };
  state.list = () => copy([...rows.values()]);
  return state;
}
function memory() { const map = new Map(); return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k), map }; }
function syncOn(table, storage, extra = {}) { return createSync({ client: table.client, table: 't', storage, storageKey: 'wait', retryMs: 100000, ...extra }); }

test('an offline change survives a restart and is sent later', async () => {
  const table = fakeTable({ a: { title: 'A', notes: '' } });
  const storage = memory();
  const first = syncOn(table, storage);
  first.load(table.list());
  table.online = false;
  assert.equal(await first.save('a', { title: 'A', notes: 'typed offline' }), false);
  assert.equal(first.status().offline, true);
  table.online = true;
  const second = syncOn(table, storage);
  assert.equal(second.load(table.list())[0].data.notes, 'typed offline');
  assert.equal(await second.flush(), true);
  assert.equal(table.rows.get('a').data.notes, 'typed offline');
  assert.equal(storage.map.size, 0);
});

test('a save that loses the race is merged, not overwritten', async () => {
  const table = fakeTable({ a: { title: 'A', notes: '', status: 'Planned' } });
  const seen = [];
  const sync = syncOn(table, memory(), { onRemote: (id, data) => seen.push(data), onProblem: problem => seen.push(problem.kind) });
  sync.load(table.list());
  table.beforeWrite = () => { const row = table.rows.get('a'); row.data = { ...row.data, notes: 'from dad' }; row.revision += 1; };
  assert.equal(await sync.save('a', { title: 'A', notes: '', status: 'Completed' }), true);
  assert.deepEqual(table.rows.get('a').data, { title: 'A', notes: 'from dad', status: 'Completed' });
  assert.equal(seen[0].notes, 'from dad');
  assert.ok(!seen.includes('merged'));
});

test('quick saves, new rows, deletes and refusals', async () => {
  const table = fakeTable({ a: { n: 0 }, gone: { n: 1 } });
  const problems = [];
  const sync = syncOn(table, memory(), { onProblem: problem => problems.push(problem.kind) });
  sync.load(table.list());
  await Promise.all([1, 2, 3, 4].map(n => sync.save('a', { n })));
  assert.equal(table.rows.get('a').data.n, 4);
  assert.equal(await sync.save('new', { n: 9 }), true);
  assert.equal(table.rows.get('new').data.n, 9);
  await sync.remove(['new']);
  assert.equal(table.rows.has('new'), false);
  table.rows.delete('gone');
  await sync.save('gone', { n: 2 });
  assert.ok(problems.includes('gone'));
  table.refuse = true;
  assert.equal(await sync.save('a', { n: 5 }), false);
  assert.equal(sync.status().rejected, 1);
  assert.equal(table.rows.get('a').data.n, 4);
});

test('reminders go to the right person at the right time', () => {
  const people = [{ id: 's1', email: 'a@example.com', role: 'student' }, { id: 's2', email: 'b@example.com', role: 'student' }, { id: 'm', email: 'm@example.com', role: 'manager' }];
  const subs = people.map(person => ({ id: 'sub-' + person.id, user_id: person.id, endpoint: '', p256dh: '', auth: '', lead_minutes: 10 }));
  const lesson = { id: 't', assignee: 'a@example.com', startDate: '2027-01-28', startTime: '09:00', status: 'Planned', reminder: 0 };
  const due = (change, minutes) => dueReminders([{ ...lesson, ...change }], people, subs, { date: '2027-01-28', minutes }).map(item => item.subscription.user_id);
  assert.deepEqual(due({}, 529), []);
  assert.deepEqual(due({}, 530), ['s1']);
  assert.deepEqual(due({}, 540), []);
  assert.deepEqual(due({ reminder: 30 }, 515), ['s1', 'm']);
  assert.deepEqual(due({ status: 'Completed' }, 535), []);
  // Summer time in January, standard time in July.
  assert.deepEqual(melbourneNow(new Date('2027-01-27T22:30:00Z')), { date: '2027-01-28', minutes: 570 });
  assert.deepEqual(melbourneNow(new Date('2027-07-14T22:30:00Z')), { date: '2027-07-15', minutes: 510 });
});

test('a push message can be read by the browser it was meant for', async () => {
  const browser = createECDH('prime256v1'); browser.generateKeys();
  const auth = randomBytes(16);
  const sent = Buffer.from(await encrypt('{"title":"Maths"}', toBase64Url(browser.getPublicKey()), toBase64Url(auth)));
  const salt = sent.subarray(0, 16), ours = sent.subarray(21, 21 + sent[20]), body = sent.subarray(21 + sent[20]);
  const secret = Buffer.from(hkdfSync('sha256', browser.computeSecret(ours), auth, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), ours]), 32));
  const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12));
  const open = createDecipheriv('aes-128-gcm', key, nonce); open.setAuthTag(body.subarray(-16));
  const plain = Buffer.concat([open.update(body.subarray(0, -16)), open.final()]);
  assert.equal(plain.subarray(0, -1).toString(), '{"title":"Maths"}');
  assert.equal(plain.at(-1), 2);

  const vapid = await createVapid();
  const header = await authorization('https://fcm.googleapis.com/fcm/send/x', vapid, 'https://example.com/');
  const [, token, publicKey] = /^vapid t=(\S+), k=(\S+)$/.exec(header);
  const [head, claims, signature] = token.split('.');
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://fcm.googleapis.com');
  const verify = await webcrypto.subtle.importKey('raw', fromBase64Url(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verify, fromBase64Url(signature), Buffer.from(head + '.' + claims)), true);
  assert.equal(allowedEndpoint('https://web.push.apple.com/x'), true);
  assert.equal(allowedEndpoint('https://fcm.googleapis.com.evil.com/x'), false);
  assert.equal(allowedEndpoint('https://127.0.0.1/x'), false);
});
