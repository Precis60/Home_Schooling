// The school side of the hub: today, lesson pages, learning areas, marks,
// planning, portfolio, transcript, training, tutor and phone reminders.
(function () {
  'use strict';

  const Core = window.HubCore;
  const FILE_BUCKET = 'hs-files';
  const FILE_LIMIT = 50 * 1024 * 1024;
  const LEVELS = ['Not started', 'Beginning', 'Developing', 'Secure', 'Mastered'];
  const KINDS = { football: 'Football', swimming: 'Swimming', gym: 'Gym', basketball: 'Basketball', running: 'Running', recovery: 'Recovery', other: 'Other' };
  const TAUGHT_BY = { parent: 'Parent or tutor', online: 'Online school', school: 'School' };
  const CORE_AREAS = { none: 'Not a core course', english: 'English', maths: 'Maths (Algebra 1 or higher)', science: 'Science', social: 'Social science', additional: 'Additional academic' };
  const DAYS = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];

  let ctx = null;
  let view = '';
  let lessonId = '';
  let backTo = '';
  let studentEmail = '';
  let busy = 0;
  let loaded = false;
  const data = { plans: [], submissions: [], marks: [], skills: [], courses: [], training: [], files: [], docs: [], tutor: null, chat: [] };
  const ui = { term: '', marksArea: '', plan: null, build: null, undo: null, includeMarks: false, tutorTask: '', chatError: '', chatDraft: '', trainingWeek: '', push: 'unknown', catchUp: null };

  const $ = id => document.getElementById(id);
  const esc = value => ctx.escapeHtml(value);
  const me = () => ctx.getUser();
  const isManager = () => me().role === 'manager';

  // ----- dates in the person's own time zone
  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function niceDate(iso, withYear) {
    if (!iso) return 'No date';
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    const options = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
    if (withYear) options.year = 'numeric';
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-AU', options);
  }
  function niceMinutes(minutes) {
    if (!minutes) return '0 h';
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return (h ? h + ' h' : '') + (h && m ? ' ' : '') + (m ? m + ' min' : '');
  }
  function timeRange(task) {
    if (!task.startTime) return 'Any time';
    return ctx.formatTime(task.startTime) + (task.dueTime && task.dueTime > task.startTime ? ' to ' + ctx.formatTime(task.dueTime) : '');
  }
  function plural(n, word, many) { return n + ' ' + (n === 1 ? word : many || word + 's'); }

  // ----- students
  function students() {
    return Object.entries(ctx.getDirectory()).filter(([, user]) => user.role === 'student').map(([email, user]) => ({ email, name: user.name, id: user.authId }));
  }
  function student() {
    if (!isManager()) return { email: me().email, name: me().name, id: me().id };
    const all = students();
    const chosen = all.find(item => item.email === studentEmail);
    if (chosen) return chosen;
    // Start with whoever has the most lessons.
    const counts = {};
    ctx.getTasks().forEach(task => { counts[task.assignee] = (counts[task.assignee] || 0) + 1; });
    return all.sort((a, b) => (counts[b.email] || 0) - (counts[a.email] || 0))[0] || { email: '', name: 'No student', id: '' };
  }
  function studentPicker() {
    if (!isManager() || students().length < 2) return '';
    const current = student();
    return '<label class="school-select">Student <select data-pick-student>' + students().map(item => '<option value="' + esc(item.email) + '"' + (item.email === current.email ? ' selected' : '') + '>' + esc(item.name) + '</option>').join('') + '</select></label>';
  }
  function tasksFor(person) {
    return ctx.getTasks().filter(task => task.assignee === person.email || (task.assignees || []).includes(person.email));
  }
  const dayOf = task => task.startDate || task.dueDate || '';
  const byTime = (a, b) => dayOf(a).localeCompare(dayOf(b)) || String(a.startTime || '99').localeCompare(String(b.startTime || '99'));
  const isOpen = task => task.status !== 'Completed' && task.status !== 'Cancelled';
  const planFor = id => data.plans.find(row => row.task_id === id) || null;
  const submissionFor = id => data.submissions.find(row => row.task_id === id) || null;

  function lessonInfo(task) {
    const found = ctx.findList(task.listId);
    const plan = planFor(task.id);
    return Core.areasFor({
      planAreas: plan && plan.learning_areas, listAreas: found && found.list.areas,
      folderName: found && found.folder.name, listName: found && found.list.name, title: task.title,
    });
  }
  function evidenceFor(id) {
    const links = ctx.getLessonLinks();
    return {
      files: links.files.filter(link => link.task_id === id).map(link => data.files.find(file => file.id === link.file_id)).filter(Boolean),
      docs: links.docs.filter(link => link.task_id === id).map(link => data.docs.find(doc => doc.id === link.document_id)).filter(Boolean),
    };
  }
  function areaChips(areas) {
    return areas.map(id => '<span class="area-chip" data-area="' + id + '">' + esc(Core.AREA_NAMES[id]) + '</span>').join('');
  }
  // Drop the old "T04W10S01: " prefix when the lesson is shown on its own.
  function shortTitle(task) { return String(task.title || 'Lesson').replace(/^T[0O]?\d+W\d+[SH]\d+:\s*/i, '').replace(/!+$/, '') || task.title; }

  // ----- loading
  async function load() {
    busy += 1;
    try {
      const reads = {
        plans: ctx.selectAll('hs_lesson_plans', '*', ['task_id']),
        submissions: ctx.selectAll('hs_submissions', '*', ['task_id']),
        marks: ctx.selectAll('hs_assessments', '*', ['assessed_on', 'id']),
        skills: ctx.selectAll('hs_skills', '*', ['learning_area', 'name', 'id']),
        courses: ctx.selectAll('hs_courses', '*', ['school_year', 'title', 'id']),
        training: ctx.selectAll('hs_training', '*', ['session_date', 'id']),
        files: ctx.selectAll('hs_files', 'id, name, owner_email, mime_type, size_bytes, storage_path, created_at', ['id']),
        docs: ctx.selectAll('hs_documents', 'id, title, owner_email', ['id']),
      };
      const names = Object.keys(reads);
      const results = await Promise.all(names.map(name => reads[name]));
      let failed = false;
      results.forEach((result, index) => {
        if (result.error) { failed = true; console.error('Could not load ' + names[index], result.error); } else data[names[index]] = result.data;
      });
      const tutor = await ctx.supabase.from('hs_tutor_settings').select('*').eq('id', 'main');
      if (!tutor.error) data.tutor = (tutor.data || [])[0] || null;
      loaded = !failed;
      if (failed) ctx.toast('Some school records could not be loaded.', 'problem');
      await checkPush();
    } finally { busy -= 1; }
  }

  function renderNav() {
    const nav = $('navTutor');
    if (nav) nav.classList.toggle('hidden', !isManager() && !(data.tutor && data.tutor.enabled));
  }

  // ----- a small form dialog
  let formState = null;
  function fieldHtml(field) {
    const id = 'sf_' + field.name;
    const hint = field.hint ? '<small class="field-hint">' + esc(field.hint) + '</small>' : '';
    const value = field.value == null ? '' : field.value;
    const required = field.required ? ' required' : '';
    if (field.type === 'checks') {
      return '<fieldset class="field checks"><legend>' + esc(field.label) + '</legend><div class="check-row">' + field.options.map(([key, label]) =>
        '<label class="check-pill"><input type="checkbox" name="' + field.name + '" value="' + esc(key) + '"' + ((field.value || []).includes(key) ? ' checked' : '') + '><span>' + esc(label) + '</span></label>').join('') + '</div>' + hint + '</fieldset>';
    }
    let control;
    if (field.type === 'select') {
      control = '<select id="' + id + '" name="' + field.name + '"' + required + '>' + field.options.map(([key, label]) => '<option value="' + esc(key) + '"' + (String(key) === String(value) ? ' selected' : '') + '>' + esc(label) + '</option>').join('') + '</select>';
    } else if (field.type === 'textarea') {
      control = '<textarea id="' + id + '" name="' + field.name + '" rows="' + (field.rows || 3) + '" maxlength="' + (field.max || 4000) + '"' + required + ' placeholder="' + esc(field.placeholder || '') + '">' + esc(value) + '</textarea>';
    } else {
      control = '<input id="' + id + '" name="' + field.name + '" type="' + (field.type || 'text') + '" value="' + esc(value) + '"' + required +
        (field.min != null ? ' min="' + field.min + '"' : '') + (field.maxValue != null ? ' max="' + field.maxValue + '"' : '') + (field.step ? ' step="' + field.step + '"' : '') +
        (field.type === 'number' || field.type === 'date' || field.type === 'time' ? '' : ' maxlength="' + (field.max || 200) + '"') + ' placeholder="' + esc(field.placeholder || '') + '">';
    }
    return '<div class="field' + (field.half ? ' half' : '') + '"><label for="' + id + '">' + esc(field.label) + '</label>' + control + hint + '</div>';
  }
  function openForm(options) {
    formState = { options, returnTo: document.activeElement };
    $('schoolDialogTitle').textContent = options.title;
    $('schoolDialogBody').innerHTML = (options.intro ? '<p class="school-note">' + esc(options.intro) + '</p>' : '') + '<div class="form-grid">' + options.fields.map(fieldHtml).join('') + '</div>';
    $('schoolDialogSave').textContent = options.action || 'Save';
    $('schoolDialogError').hidden = true;
    $('schoolDialog').classList.add('active');
    const first = $('schoolDialogBody').querySelector('input, select, textarea');
    if (first) first.focus();
  }
  function closeForm() {
    if (!formState) return;
    const back = formState.returnTo;
    formState = null;
    $('schoolDialog').classList.remove('active');
    if (back && back.isConnected) back.focus();
  }
  async function submitForm(event) {
    event.preventDefault();
    if (!formState || formState.saving) return;
    const current = formState;
    const form = $('schoolForm');
    const values = {};
    current.options.fields.forEach(field => {
      if (field.type === 'checks') values[field.name] = Array.from(form.querySelectorAll('input[name="' + field.name + '"]:checked')).map(box => box.value);
      else {
        const raw = form.elements[field.name].value;
        values[field.name] = field.type === 'number' ? (raw === '' ? null : Number(raw)) : raw.trim();
      }
    });
    current.saving = true;
    $('schoolDialogSave').disabled = true;
    let problem = '';
    try { problem = await current.options.save(values); } catch (error) { console.error(error); problem = 'That could not be saved. Please try again.'; }
    current.saving = false;
    $('schoolDialogSave').disabled = false;
    if (problem) { $('schoolDialogError').textContent = problem; $('schoolDialogError').hidden = false; return; }
    if (formState === current) closeForm();
  }

  // Insert or update one row, then keep the local copy in step.
  async function store(table, key, row, id) {
    const idColumn = key === 'plans' || key === 'submissions' ? 'task_id' : 'id';
    const query = id && idColumn === 'id' ? ctx.supabase.from(table).update(row).eq('id', id) : idColumn === 'task_id' ? ctx.supabase.from(table).upsert(row) : ctx.supabase.from(table).insert(row);
    const { data: saved, error } = await query.select('*');
    if (error || !saved || !saved.length) { console.error('Save failed: ' + table, error); return null; }
    data[key] = data[key].filter(item => item[idColumn] !== saved[0][idColumn]).concat(saved[0]);
    return saved[0];
  }
  async function removeRow(table, key, id, question) {
    if (!confirm(question)) return;
    const { error } = await ctx.supabase.from(table).delete().eq('id', id);
    if (error) { console.error(error); ctx.toast('That could not be deleted.', 'problem'); return; }
    data[key] = data[key].filter(item => item.id !== id);
    render();
  }

  // ===== Today =====
  function lessonCard(task, options) {
    const info = lessonInfo(task);
    const done = task.status === 'Completed';
    const handed = submissionFor(task.id);
    const marks = data.marks.filter(mark => mark.task_id === task.id);
    const notes = [];
    if (handed && handed.submitted_at) notes.push('Handed in');
    if (marks.length) notes.push('Feedback ready');
    return '<button type="button" class="lesson-card' + (done ? ' done' : '') + '" data-lesson="' + esc(task.id) + '">' +
      '<span class="lesson-time">' + (options && options.date ? esc(niceDate(dayOf(task))) : esc(timeRange(task))) + '</span>' +
      '<span class="lesson-main"><strong>' + esc(shortTitle(task)) + '</strong><span class="lesson-sub">' + areaChips(info.areas) + (notes.length ? '<span>' + notes.join(' · ') + '</span>' : '') + '</span></span>' +
      '<span class="lesson-state">' + (done ? 'Done' : task.status === 'Cancelled' ? 'Skipped' : 'Open') + '</span></button>';
  }
  function needsFeedback(person) {
    return data.submissions.filter(row => row.submitted_at && (!person || row.student_id === person.id))
      .filter(row => !data.marks.some(mark => mark.task_id === row.task_id && mark.updated_at >= row.submitted_at))
      .map(row => ({ row, task: ctx.getTasks().find(task => task.id === row.task_id) })).filter(item => item.task)
      .sort((a, b) => a.row.submitted_at.localeCompare(b.row.submitted_at));
  }
  function renderToday() {
    const person = student();
    const day = today();
    const mine = tasksFor(person);
    const now = mine.filter(task => dayOf(task) === day && task.status !== 'Cancelled').sort(byTime);
    const done = now.filter(task => task.status === 'Completed').length;
    const missed = mine.filter(task => isOpen(task) && dayOf(task) && dayOf(task) < day).sort(byTime);
    const next = mine.filter(task => isOpen(task) && dayOf(task) > day).sort(byTime).slice(0, 4);
    const since = Core.addDays(day, -14);
    const feedback = data.marks.filter(mark => mark.student_id === person.id && mark.assessed_on >= since).sort((a, b) => b.assessed_on.localeCompare(a.assessed_on)).slice(0, 4);
    const trained = data.training.filter(row => row.student_id === person.id && row.session_date === day);
    const term = Core.termFor(day);
    const upcoming = Core.currentOrNextTerm(day);
    const where = term ? term.name + ', week ' + Core.weekOfTerm(term, day) : upcoming.start > day ? 'Holidays. ' + upcoming.name + ' starts ' + niceDate(upcoming.start) : '';
    const waiting = isManager() ? needsFeedback(person) : [];
    ctx.setPageHeading(isManager() ? person.name + "'s day" : 'Today', niceDate(day, true) + (where ? ' · ' + where : ''));

    let html = '<div class="school-bar">' + studentPicker() + '</div><div class="today-grid"><div><section class="school-card"><div class="card-head"><h3>Lessons</h3><span>' + (now.length ? done + ' of ' + now.length + ' done' : '') + '</span></div>';
    if (now.length) html += '<div class="goal-bar" role="progressbar" aria-label="Lessons done today" aria-valuemin="0" aria-valuemax="' + now.length + '" aria-valuenow="' + done + '"><div class="goal-bar-fill" style="width:' + Math.round(done / now.length * 100) + '%"></div></div>';
    html += now.length ? '<div class="lesson-stack">' + now.map(task => lessonCard(task)).join('') + '</div>' : '<p class="school-empty">No lessons today.</p>';
    html += '</section>';
    if (missed.length) {
      html += '<section class="school-card"><div class="card-head"><h3>Catch up</h3><span>' + plural(missed.length, 'lesson') + '</span></div><div class="lesson-stack">' + missed.slice(-3).reverse().map(task => lessonCard(task, { date: true })).join('') + '</div>' +
        (isManager() ? '<button type="button" class="btn btn-sm btn-ghost" data-go="planner">Reschedule in Planner</button>' : missed.length > 3 ? '<button type="button" class="btn btn-sm btn-ghost" data-go="myTasks">See all</button>' : '') + '</section>';
    }
    html += '</div><div>';
    if (waiting.length) html += '<section class="school-card"><div class="card-head"><h3>Waiting for your feedback</h3><span>' + waiting.length + '</span></div><div class="lesson-stack">' + waiting.slice(0, 6).map(item => lessonCard(item.task, { date: true })).join('') + '</div></section>';
    html += '<section class="school-card"><div class="card-head"><h3>Coming up</h3></div>' + (next.length ? '<div class="lesson-stack">' + next.map(task => lessonCard(task, { date: true })).join('') + '</div>' : '<p class="school-empty">Nothing scheduled yet.' + (isManager() ? ' Build the term in the Planner.' : '') + '</p>') + '</section>';
    html += '<section class="school-card"><div class="card-head"><h3>Latest feedback</h3></div>' + (feedback.length ? feedback.map(mark => markRow(mark, true)).join('') : '<p class="school-empty">No new feedback in the last two weeks.</p>') + '</section>';
    html += '<section class="school-card"><div class="card-head"><h3>Training</h3><button type="button" class="btn btn-sm btn-ghost" data-act="log-training">Log training</button></div>' + (trained.length ? trained.map(row => '<p class="plain-row"><strong>' + esc(KINDS[row.kind]) + '</strong> ' + niceMinutes(row.minutes) + ', effort ' + row.effort + '/10</p>').join('') : '<p class="school-empty">Nothing logged today.</p>') + '</section>';
    html += reminderCard() + '</div></div>';
    return html;
  }

  // ===== Lesson page =====
  function renderLesson() {
    const task = ctx.getTasks().find(item => item.id === lessonId);
    if (!task) return '<div class="school-empty">That lesson is no longer here.</div><button type="button" class="btn btn-sm" data-act="back">Back</button>';
    const found = ctx.findList(task.listId);
    const plan = planFor(task.id) || { goal: '', success: '', links: [], learning_areas: [] };
    const info = lessonInfo(task);
    const handed = submissionFor(task.id);
    const evidence = evidenceFor(task.id);
    const marks = data.marks.filter(mark => mark.task_id === task.id).sort((a, b) => b.assessed_on.localeCompare(a.assessed_on));
    const manager = isManager();
    const canWork = ctx.canEditTask(task);
    const links = (plan.links || []).filter(link => link && /^https?:\/\//i.test(link.url));
    ctx.setPageHeading(shortTitle(task), [found && found.folder.name, found && found.list.name].filter(Boolean).join(' / '));

    let html = '<div class="school-bar"><button type="button" class="btn btn-sm btn-ghost" data-act="back">Back</button>' +
      (canWork ? '<button type="button" class="btn btn-sm btn-ghost" data-act="edit-details">Edit details</button>' : '') +
      (manager ? '<button type="button" class="btn btn-sm btn-ghost" data-act="edit-plan">Edit lesson plan</button>' : '') +
      (data.tutor && data.tutor.enabled && !manager ? '<button type="button" class="btn btn-sm btn-ghost" data-act="ask-tutor">Ask the tutor</button>' : '') + '</div>';
    html += '<div class="lesson-page"><div class="lesson-col">';
    html += '<section class="school-card"><div class="lesson-meta"><span>' + esc(niceDate(dayOf(task))) + '</span><span>' + esc(timeRange(task)) + '</span><span class="lesson-state">' + esc(task.status) + '</span>' + areaChips(info.areas) + '</div>';
    html += '<h3>Goal</h3>' + (plan.goal ? '<p class="pre">' + esc(plan.goal) + '</p>' : '<p class="school-empty left">' + (manager ? 'No goal yet. Add one in the lesson plan.' : 'No goal has been set for this lesson.') + '</p>');
    if (plan.success) html += '<h3>You\'ve got it when</h3><p class="pre">' + esc(plan.success) + '</p>';
    if (task.desc) html += '<h3>What to do</h3><p class="pre">' + esc(task.desc) + '</p>';
    if (links.length) html += '<h3>Links</h3><ul class="link-list">' + links.map(link => '<li><a href="' + esc(link.url) + '" target="_blank" rel="noopener noreferrer">' + esc(link.label || link.url) + '</a></li>').join('') + '</ul>';
    if (task.notes) html += '<h3>Notes</h3><p class="pre">' + esc(task.notes) + '</p>';
    html += '</section></div><div class="lesson-col">';

    html += '<section class="school-card"><div class="card-head"><h3>' + (manager ? 'Work handed in' : 'Your work') + '</h3>' + (handed && handed.submitted_at ? '<span>Handed in ' + esc(niceDate(localDay(handed.submitted_at))) + '</span>' : '') + '</div>';
    html += evidence.files.map(file => '<button type="button" class="file-row" data-file="' + esc(file.id) + '">' + esc(file.name) + '</button>').join('') + evidence.docs.map(doc => '<button type="button" class="file-row" data-doc="' + esc(doc.id) + '">' + esc(doc.title) + '</button>').join('');
    if (!evidence.files.length && !evidence.docs.length) html += '<p class="school-empty left">No files added yet.</p>';
    if (canWork) html += '<label class="btn btn-sm btn-ghost upload-btn" id="lessonUploadLabel">Add photos or files<input type="file" id="lessonUpload" multiple></label> <span class="field-hint">Up to 50 MB each</span>';
    if (!manager) {
      html += '<div class="field"><label for="lessonReflection">What did you learn? What was tricky?</label><textarea id="lessonReflection" rows="4" maxlength="10000">' + esc(handed ? handed.reflection : '') + '</textarea></div>' +
        '<fieldset class="field checks"><legend>How sure do you feel?</legend><div class="check-row">' + ['Lost', 'Shaky', 'OK', 'Good', 'Got it'].map((label, index) => '<label class="check-pill"><input type="radio" name="lessonConfidence" value="' + (index + 1) + '"' + (handed && handed.confidence === index + 1 ? ' checked' : '') + '><span>' + label + '</span></label>').join('') + '</div></fieldset>' +
        '<div class="school-bar"><button type="button" class="btn" data-act="hand-in">' + (handed && handed.submitted_at ? 'Hand in again' : 'Hand in and finish') + '</button>' + (isOpen(task) ? '<button type="button" class="btn btn-ghost" data-act="just-done">Mark done</button>' : '') + '</div>';
    } else if (handed && (handed.reflection || handed.confidence)) {
      html += '<h3>In their words</h3><p class="pre">' + esc(handed.reflection || 'No comment written.') + '</p>' + (handed.confidence ? '<p class="school-note">Confidence: ' + handed.confidence + ' out of 5</p>' : '');
    }
    html += '</section>';
    html += '<section class="school-card"><div class="card-head"><h3>Feedback</h3>' + (manager ? '<button type="button" class="btn btn-sm" data-act="add-mark">Add feedback</button>' : '') + '</div>' + (marks.length ? marks.map(mark => markRow(mark, false)).join('') : '<p class="school-empty left">No feedback yet.</p>') + '</section></div></div>';
    return html;
  }
  function localDay(stamp) { const d = new Date(stamp); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  function editPlan(task) {
    const plan = planFor(task.id) || { goal: '', success: '', links: [], learning_areas: [] };
    const info = lessonInfo(task);
    openForm({
      title: 'Lesson plan',
      fields: [
        { name: 'goal', label: 'Goal', type: 'textarea', rows: 2, value: plan.goal, placeholder: 'e.g. Add and subtract fractions with different denominators' },
        { name: 'success', label: "You've got it when", type: 'textarea', rows: 2, value: plan.success, placeholder: 'e.g. You score 8 out of 10 on the unit quiz' },
        { name: 'links', label: 'Links, one per line', type: 'textarea', rows: 3, value: (plan.links || []).map(link => (link.label ? link.label + ' | ' : '') + link.url).join('\n'), placeholder: 'Khan Academy unit 3 | https://...', hint: 'Add a name before the link with a | between them.' },
        { name: 'areas', label: 'Learning areas', type: 'checks', value: plan.learning_areas.length ? plan.learning_areas : info.areas, options: Core.AREAS.map(area => [area.id, area.name]) },
      ],
      async save(values) {
        const links = [];
        for (const line of values.links.split('\n').map(text => text.trim()).filter(Boolean)) {
          const cut = line.lastIndexOf('|');
          const url = (cut === -1 ? line : line.slice(cut + 1)).trim();
          if (!/^https?:\/\/\S+$/i.test(url)) return 'This link needs to start with https:// : ' + url;
          links.push({ label: cut === -1 ? '' : line.slice(0, cut).trim().slice(0, 200), url });
        }
        const saved = await store('hs_lesson_plans', 'plans', { task_id: task.id, goal: values.goal, success: values.success, links, learning_areas: values.areas });
        if (!saved) return 'The lesson plan could not be saved.';
        render();
        return '';
      },
    });
  }

  async function uploadWork(task, list) {
    const files = Array.from(list || []);
    if (!files.length) return;
    const owner = isManager() ? students().find(item => item.email === task.assignee) : student();
    if (!owner || !owner.id) { ctx.toast('That student login is not linked yet. Save the student once in Settings.', 'problem'); return; }
    busy += 1;
    const label = $('lessonUploadLabel');
    if (label) label.classList.add('working');
    let problem = '';
    let count = 0;
    try {
      for (const file of files) {
        if (!file.size || file.size > FILE_LIMIT) { problem = '"' + file.name + '" is ' + (file.size ? 'larger than 50 MB' : 'empty') + '.'; continue; }
        const id = crypto.randomUUID();
        const type = (file.type || 'application/octet-stream').slice(0, 200);
        const row = { id, owner_id: owner.id, owner_email: owner.email, folder_id: null, name: String(file.name || 'File').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 240) || 'File', storage_path: id, mime_type: type, size_bytes: file.size };
        const inserted = await ctx.supabase.from('hs_files').insert(row).select('id, name, owner_email, mime_type, size_bytes, storage_path, created_at');
        if (inserted.error) { console.error(inserted.error); problem = '"' + file.name + '" could not be saved.'; continue; }
        const sent = await ctx.supabase.storage.from(FILE_BUCKET).upload(id, file, { contentType: type, upsert: false });
        const linked = sent.error ? sent : await ctx.supabase.from('hs_lesson_files').insert({ task_id: task.id, file_id: id });
        if (linked.error) {
          console.error(linked.error);
          await ctx.supabase.from('hs_files').delete().eq('id', id);
          problem = '"' + file.name + '" could not be uploaded.';
          continue;
        }
        data.files.push(inserted.data[0]);
        ctx.addFileLink({ task_id: task.id, file_id: id });
        count += 1;
      }
    } finally { busy -= 1; }
    keepDraft(render);
    if (problem) ctx.toast(problem, 'problem'); else if (count) ctx.toast(plural(count, 'file') + ' added.');
  }
  // Redraw without losing what is typed but not handed in.
  function keepDraft(run) {
    const text = $('lessonReflection') ? $('lessonReflection').value : null;
    const mood = document.querySelector('input[name="lessonConfidence"]:checked');
    run();
    if (text != null && $('lessonReflection')) $('lessonReflection').value = text;
    if (mood) { const again = document.querySelector('input[name="lessonConfidence"][value="' + mood.value + '"]'); if (again) again.checked = true; }
  }

  async function handIn(task) {
    const mood = document.querySelector('input[name="lessonConfidence"]:checked');
    const row = { task_id: task.id, student_id: me().id, reflection: $('lessonReflection').value.trim(), confidence: mood ? Number(mood.value) : null, submitted_at: new Date().toISOString() };
    const evidence = evidenceFor(task.id);
    if (!row.reflection && !evidence.files.length && !evidence.docs.length) { ctx.toast('Add a file or write a sentence about the lesson first.', 'problem'); $('lessonReflection').focus(); return; }
    busy += 1;
    try {
      // The lesson itself may still be waiting to save.
      if (!await ctx.saveTask(task)) { ctx.toast('You seem to be offline. Hand it in once you are connected.', 'problem'); return; }
      if (!await store('hs_submissions', 'submissions', row)) { ctx.toast('That could not be handed in. Please try again.', 'problem'); return; }
      ctx.finishTask(task);
      ctx.saveTask(task, 'handed in work');
      ctx.toast('Handed in. Nice work.');
      render();
    } finally { busy -= 1; }
  }

  // ===== Marks and skills =====
  function markRow(mark, short) {
    const percent = Core.percent(mark);
    return '<article class="mark-row"><div class="mark-top"><strong>' + esc(mark.title) + '</strong><span class="mark-score">' + (percent == null ? 'Feedback' : trim(mark.score) + ' / ' + trim(mark.max_score) + ' (' + percent + '%)') + '</span></div>' +
      '<div class="lesson-sub">' + areaChips([mark.learning_area]) + '<span>' + esc(niceDate(mark.assessed_on)) + '</span></div>' +
      (mark.feedback ? '<p class="pre">' + esc(short && mark.feedback.length > 160 ? mark.feedback.slice(0, 160).trimEnd() + '…' : mark.feedback) + '</p>' : '') +
      (isManager() && !short ? '<div class="row-actions"><button type="button" class="link-btn" data-edit-mark="' + mark.id + '">Edit</button><button type="button" class="link-btn danger" data-del-mark="' + mark.id + '">Delete</button></div>' : '') + '</article>';
  }
  function trim(n) { return String(Number(n)); }
  function editMark(mark, task) {
    const person = task && isManager() ? students().find(item => item.email === task.assignee) || student() : student();
    const areas = task ? lessonInfo(task).areas : [];
    const courses = data.courses.filter(course => course.student_id === (mark ? mark.student_id : person.id));
    openForm({
      title: mark ? 'Edit feedback' : 'Add feedback',
      fields: [
        { name: 'title', label: 'Title', value: mark ? mark.title : task ? shortTitle(task) : '', required: true, max: 300 },
        { name: 'score', label: 'Score', type: 'number', min: 0, step: 'any', half: true, value: mark ? mark.score : '' },
        { name: 'max_score', label: 'Out of', type: 'number', min: 0, step: 'any', half: true, value: mark ? mark.max_score : '', hint: 'Leave both empty for written feedback only.' },
        { name: 'feedback', label: 'Feedback', type: 'textarea', rows: 4, max: 10000, value: mark ? mark.feedback : '', placeholder: 'What went well, and the next step' },
        { name: 'learning_area', label: 'Learning area', type: 'select', half: true, value: mark ? mark.learning_area : areas[0] || 'english', options: Core.AREAS.map(area => [area.id, area.name]) },
        { name: 'assessed_on', label: 'Date', type: 'date', half: true, required: true, value: mark ? mark.assessed_on : today() },
        { name: 'course_id', label: 'Counts toward course', type: 'select', value: mark ? mark.course_id || '' : '', options: [['', 'None']].concat(courses.map(course => [course.id, course.title + ' (' + course.school_year + ')'])) },
      ],
      async save(values) {
        if ((values.score == null) !== (values.max_score == null)) return 'Fill in both the score and what it is out of, or leave both empty.';
        if (values.max_score != null && values.max_score <= 0) return '"Out of" needs to be more than 0.';
        const row = { ...values, course_id: values.course_id || null, student_id: mark ? mark.student_id : person.id, task_id: mark ? mark.task_id : task ? task.id : null };
        if (!row.student_id) return 'That student login is not linked yet. Save the student once in Settings.';
        if (!await store('hs_assessments', 'marks', row, mark && mark.id)) return 'The feedback could not be saved.';
        render();
        return '';
      },
    });
  }
  function editSkill(skill, area) {
    openForm({
      title: skill ? 'Edit skill' : 'Add skill',
      fields: [
        { name: 'name', label: 'Skill', value: skill ? skill.name : '', required: true, placeholder: 'e.g. Solve linear equations' },
        { name: 'learning_area', label: 'Learning area', type: 'select', half: true, value: skill ? skill.learning_area : area || 'maths', options: Core.AREAS.map(item => [item.id, item.name]) },
        { name: 'level', label: 'Level', type: 'select', half: true, value: skill ? skill.level : 1, options: LEVELS.map((label, index) => [index, label]) },
        { name: 'note', label: 'Note', type: 'textarea', rows: 2, max: 2000, value: skill ? skill.note : '' },
      ],
      async save(values) {
        const row = { ...values, level: Number(values.level), student_id: skill ? skill.student_id : student().id };
        if (!await store('hs_skills', 'skills', row, skill && skill.id)) return 'The skill could not be saved.';
        render();
        return '';
      },
    });
  }
  function renderProgress() {
    const person = student();
    const manager = isManager();
    const marks = data.marks.filter(mark => mark.student_id === person.id);
    const skills = data.skills.filter(skill => skill.student_id === person.id);
    const mine = tasksFor(person).filter(task => task.status !== 'Cancelled' && dayOf(task) && dayOf(task) <= today());
    ctx.setPageHeading('Progress', person.name);
    let html = '<div class="school-bar">' + studentPicker() + (manager ? '<button type="button" class="btn btn-sm" data-act="add-mark-free">Add feedback</button><button type="button" class="btn btn-sm btn-ghost" data-act="add-skill">Add skill</button>' : '') + '</div>';
    html += '<section class="school-card"><h3>By learning area</h3><div class="table-wrap"><table class="school-table"><thead><tr><th>Learning area</th><th class="num">Lessons done</th><th>Average mark</th><th>Skills secure</th></tr></thead><tbody>';
    Core.AREAS.forEach(area => {
      const lessons = mine.filter(task => lessonInfo(task).areas.includes(area.id));
      const average = Core.average(marks.filter(mark => mark.learning_area === area.id));
      const own = skills.filter(skill => skill.learning_area === area.id);
      html += '<tr><th scope="row">' + esc(area.name) + '</th><td class="num">' + lessons.filter(task => task.status === 'Completed').length + ' / ' + lessons.length + '</td><td>' + (average == null ? '<span class="quiet">–</span>' : '<span class="meter"><span style="width:' + average + '%"></span></span> ' + average + '%') + '</td><td>' + (own.length ? own.filter(skill => skill.level >= 3).length + ' of ' + own.length : '<span class="quiet">–</span>') + '</td></tr>';
    });
    html += '</tbody></table></div></section>';
    html += '<section class="school-card"><h3>Skills</h3>';
    if (!skills.length) html += '<p class="school-empty">' + (manager ? 'Add the skills you want him or her to master, then move each one up as you see it.' : 'Skills will show here as they are added.').replace('him or her', esc(person.name.split(' ')[0])) + '</p>';
    Core.AREAS.forEach(area => {
      const own = skills.filter(skill => skill.learning_area === area.id).sort((a, b) => a.name.localeCompare(b.name));
      if (!own.length) return;
      html += '<h4>' + esc(area.name) + '</h4>' + own.map(skill => '<div class="skill-row"><div><strong>' + esc(skill.name) + '</strong>' + (skill.note ? '<p class="pre">' + esc(skill.note) + '</p>' : '') + '</div>' +
        '<span class="level" aria-hidden="true">' + [1, 2, 3, 4].map(n => '<i class="' + (skill.level >= n ? 'on' : '') + '"></i>').join('') + '</span>' +
        (manager ? '<select aria-label="Level for ' + esc(skill.name) + '" data-level="' + skill.id + '">' + LEVELS.map((label, index) => '<option value="' + index + '"' + (index === skill.level ? ' selected' : '') + '>' + label + '</option>').join('') + '</select><span class="row-actions"><button type="button" class="link-btn" data-edit-skill="' + skill.id + '">Edit</button><button type="button" class="link-btn danger" data-del-skill="' + skill.id + '">Delete</button></span>' : '<span>' + LEVELS[skill.level] + '</span>') + '</div>').join('');
    });
    html += '</section><section class="school-card"><h3>Feedback and marks</h3>' + (marks.length ? marks.slice().sort((a, b) => b.assessed_on.localeCompare(a.assessed_on)).map(mark => markRow(mark, false)).join('') : '<p class="school-empty">No marks yet.' + (manager ? ' Open a lesson and choose Add feedback.' : '') + '</p>') + '</section>';
    return html;
  }

  // ===== Learning areas =====
  function termOptions(selected) {
    const years = Core.TERMS.filter(term => term.year >= 2026 && term.year <= Number(today().slice(0, 4)) + 1);
    return years.map(term => '<option value="' + term.id + '"' + (term.id === selected ? ' selected' : '') + '>' + term.name + '</option>').join('') + '<option value="2026"' + (selected === '2026' ? ' selected' : '') + '>All of 2026</option><option value="2027"' + (selected === '2027' ? ' selected' : '') + '>All of 2027</option>';
  }
  function range() {
    if (!ui.term) {
      // Until the new term begins, the last one is the useful one to look at.
      const day = today();
      const past = Core.TERMS.filter(term => term.start <= day);
      ui.term = (Core.termFor(day) || past[past.length - 1] || Core.TERMS[0]).id;
    }
    const term = Core.termById(ui.term);
    return term ? { name: term.name, start: term.start, end: term.end } : { name: ui.term, start: ui.term + '-01-01', end: ui.term + '-12-31' };
  }
  function lessonsIn(person, span) { return tasksFor(person).filter(task => dayOf(task) >= span.start && dayOf(task) <= span.end).sort(byTime); }
  function coverageFor(list) {
    return Core.coverage(list.map(task => {
      const evidence = evidenceFor(task.id);
      return { areas: lessonInfo(task).areas, done: task.status === 'Completed', skipped: task.status === 'Cancelled', minutes: Core.minutesOf(task), evidence: evidence.files.length + evidence.docs.length };
    }));
  }
  const STATES = { none: 'Nothing planned', planned: 'Planned only', thin: 'Light', good: 'Covered' };
  function renderCoverage() {
    const person = student();
    const span = range();
    const lessons = lessonsIn(person, span);
    const result = coverageFor(lessons);
    const gaps = result.rows.filter(row => row.state === 'none').map(row => row.name);
    const thin = result.rows.filter(row => row.state === 'thin' || row.state === 'planned').map(row => row.name);
    ctx.setPageHeading('Learning areas', person.name + ' · ' + span.name);
    let html = '<div class="school-bar">' + studentPicker() + '<label class="school-select">Period <select data-term>' + termOptions(ui.term) + '</select></label></div>';
    html += '<p class="school-lead">' + (gaps.length ? '<strong>Nothing planned:</strong> ' + esc(gaps.join(', ')) + '. ' : 'All 8 learning areas have lessons. ') + (thin.length ? '<strong>Light:</strong> ' + esc(thin.join(', ')) + '.' : '') + '</p>';
    html += '<section class="school-card"><div class="table-wrap"><table class="school-table"><thead><tr><th>Learning area</th><th class="num">Done</th><th class="num">Planned</th><th class="num">Time</th><th class="num">Work samples</th><th>Status</th></tr></thead><tbody>' +
      result.rows.map(row => '<tr><th scope="row">' + esc(row.name) + '</th><td class="num">' + row.done + '</td><td class="num">' + row.planned + '</td><td class="num">' + niceMinutes(row.minutes) + '</td><td class="num">' + row.evidence + '</td><td><span class="state state-' + row.state + '">' + STATES[row.state] + '</span></td></tr>').join('') +
      '</tbody></table></div>' + (result.untagged ? '<p class="school-note">' + plural(result.untagged, 'lesson has', 'lessons have') + ' no learning area. Set the list below to count them.</p>' : '') + '</section>';
    html += '<section class="school-card"><h3>Which area each list counts toward</h3><p class="school-note">Lists are matched by their folder name to start with. A lesson plan can override its list.</p><div class="table-wrap"><table class="school-table"><thead><tr><th>List</th><th>Learning area</th></tr></thead><tbody>';
    listsOf(person).forEach(({ list, folder }) => {
      const guess = Core.areasFor({ folderName: folder.name, listName: list.name }).areas[0];
      html += '<tr><th scope="row">' + esc(folder.name) + ' / ' + esc(list.name) + '</th><td><select data-list-area="' + esc(list.id) + '" aria-label="Learning area for ' + esc(list.name) + '"><option value="">' + (guess ? 'Automatic: ' + esc(Core.AREA_NAMES[guess]) : 'Not set') + '</option>' + Core.AREAS.map(area => '<option value="' + area.id + '"' + ((list.areas || [])[0] === area.id ? ' selected' : '') + '>' + esc(area.name) + '</option>').join('') + '</select></td></tr>';
    });
    return html + '</tbody></table></div></section>';
  }
  function listsOf(person) {
    const out = [];
    (person.email ? ctx.getStudentSpaces(person.email) : []).forEach(space => (function walk(folders) {
      (folders || []).forEach(folder => { (folder.lists || []).forEach(list => out.push({ space, folder, list })); walk(folder.folders); });
    })(space.folders));
    return out;
  }

  // ===== Planner =====
  function missedLessons(person) { return tasksFor(person).filter(task => isOpen(task) && dayOf(task) && dayOf(task) < today()).sort(byTime); }
  function checkPills(name, options, chosen) {
    return '<div class="check-row">' + options.map(([key, label]) => '<label class="check-pill"><input type="checkbox" name="' + name + '" value="' + esc(key) + '"' + (chosen.includes(key) ? ' checked' : '') + '><span>' + esc(label) + '</span></label>').join('') + '</div>';
  }
  function plannerState(person) {
    const next = Core.currentOrNextTerm(today());
    if (!ui.catchUp || ui.catchUp.email !== person.email) {
      const start = next.start > today() ? next.start : today();
      ui.catchUp = { email: person.email, start, perDay: 5, days: ['1', '2', '3', '4', '5'], folders: null };
      ui.plan = null;
    }
    if (!ui.build || ui.build.email !== person.email) ui.build = { email: person.email, term: next.id, rows: [], preview: null };
  }
  function folderOf(task) { const found = ctx.findList(task.listId); return found ? found.folder.name : 'Other'; }
  function renderPlanner() {
    const person = student();
    plannerState(person);
    const missed = missedLessons(person);
    const folders = Array.from(new Set(missed.map(folderOf))).sort();
    const state = ui.catchUp;
    if (!state.folders) state.folders = folders.slice();
    const chosen = missed.filter(task => state.folders.includes(folderOf(task)));
    ctx.setPageHeading('Planner', person.name);
    let html = '<div class="school-bar">' + studentPicker() + (ui.undo ? '<button type="button" class="btn btn-sm btn-ghost" data-act="undo-plan">Undo: ' + esc(ui.undo.label) + '</button>' : '') + '</div>';

    html += '<section class="school-card"><div class="card-head"><h3>Catch up on missed lessons</h3><span>' + plural(missed.length, 'lesson') + '</span></div>';
    if (!missed.length) html += '<p class="school-empty">Nothing is overdue.</p>';
    else {
      html += '<fieldset class="field checks"><legend>Subjects</legend>' + checkPills('cuFolder', folders.map(name => [name, name + ' (' + missed.filter(task => folderOf(task) === name).length + ')']), state.folders) + '</fieldset>' +
        '<div class="form-grid"><div class="field half"><label for="cuStart">Start from</label><input type="date" id="cuStart" value="' + state.start + '" min="' + today() + '"></div><div class="field half"><label for="cuPer">Most lessons in a day</label><input type="number" id="cuPer" min="1" max="12" value="' + state.perDay + '"></div></div>' +
        '<fieldset class="field checks"><legend>Days</legend>' + checkPills('cuDay', DAYS, state.days) + '</fieldset>' +
        '<div class="school-bar"><button type="button" class="btn btn-sm" data-act="preview-catchup">Preview new dates</button><button type="button" class="btn btn-sm btn-ghost" data-act="skip-missed">Mark ' + plural(chosen.length, 'lesson') + ' as skipped</button></div>';
      if (ui.plan) {
        const moved = ui.plan;
        html += '<div class="preview-box"><p><strong>' + plural(moved.length, 'lesson') + '</strong> ' + (moved.length ? 'from ' + esc(niceDate(moved[0].to)) + ' to ' + esc(niceDate(moved[moved.length - 1].to)) : 'could be placed') + '. Terms only, no public holidays.</p><div class="preview-list">' + moved.map(item => {
          const task = missed.find(row => row.id === item.id);
          return '<div><span>' + esc(task ? shortTitle(task) : '') + '</span><span>' + esc(niceDate(item.from)) + ' → <strong>' + esc(niceDate(item.to)) + '</strong></span></div>';
        }).join('') + '</div><div class="school-bar"><button type="button" class="btn btn-sm" data-act="apply-catchup"' + (moved.length ? '' : ' disabled') + '>Move ' + plural(moved.length, 'lesson') + '</button><button type="button" class="btn btn-sm btn-ghost" data-act="cancel-preview">Cancel</button></div></div>';
      }
    }
    html += '</section>';

    const build = ui.build;
    const term = Core.termById(build.term);
    html += '<section class="school-card"><div class="card-head"><h3>Build a term</h3></div><p class="school-note">Set the weekly timetable once. Every week of the term is filled in, without public holidays.</p>' +
      '<div class="school-bar"><label class="school-select">Term <select data-build-term>' + Core.TERMS.filter(item => item.end >= today()).slice(0, 8).map(item => '<option value="' + item.id + '"' + (item.id === build.term ? ' selected' : '') + '>' + item.name + '</option>').join('') + '</select></label><span class="school-note">' + esc(niceDate(term.start)) + ' to ' + esc(niceDate(term.end)) + '</span><button type="button" class="btn btn-sm btn-ghost" data-act="add-row">Add subject</button></div>';
    if (!build.rows.length) html += '<p class="school-empty">Add a subject to start, such as Mathematics on Monday, Wednesday and Friday at 9:00.</p>';
    else {
      html += '<div class="table-wrap"><table class="school-table"><thead><tr><th>Lesson</th><th>List</th><th>Days</th><th>Time</th><th></th></tr></thead><tbody>' + build.rows.map((row, index) => {
        const found = ctx.findList(row.listId);
        return '<tr><th scope="row">' + esc(row.title) + '</th><td>' + esc(found ? found.folder.name + ' / ' + found.list.name : '') + '</td><td>' + DAYS.filter(day => row.days.includes(Number(day[0]))).map(day => day[1]).join(', ') + '</td><td>' + (row.startTime ? esc(ctx.formatTime(row.startTime)) + ', ' : '') + row.minutes + ' min</td><td class="row-actions"><button type="button" class="link-btn" data-edit-row="' + index + '">Edit</button><button type="button" class="link-btn danger" data-del-row="' + index + '">Remove</button></td></tr>';
      }).join('') + '</tbody></table></div>';
      const fresh = newTermLessons(person);
      html += '<div class="school-bar"><button type="button" class="btn" data-act="create-term"' + (fresh.length ? '' : ' disabled') + '>Add ' + plural(fresh.length, 'lesson') + ' to ' + esc(term.name) + '</button>' + (fresh.length ? '' : '<span class="school-note">These lessons are already in the calendar.</span>') + '</div>';
    }
    return html + '</section>';
  }
  function newTermLessons(person) {
    const term = Core.termById(ui.build.term);
    const have = new Set(tasksFor(person).map(task => task.listId + '|' + dayOf(task) + '|' + (task.startTime || '')));
    return Core.buildTerm(term, ui.build.rows, { from: today() }).filter(item => !have.has(item.listId + '|' + item.startDate + '|' + item.startTime));
  }
  function editRow(index) {
    const person = student();
    const row = index == null ? null : ui.build.rows[index];
    const term = Core.termById(ui.build.term);
    // Show this term's own lists first.
    const wanted = list => list.name.toLowerCase().includes(('Term ' + Core.TERM_WORDS[term.number - 1]).toLowerCase()) && list.name.includes(String(term.year));
    const lists = listsOf(person).sort((a, b) => Number(wanted(b.list)) - Number(wanted(a.list)));
    if (!lists.length) { ctx.toast('Add a folder and list for ' + person.name + ' first.', 'problem'); return; }
    openForm({
      title: row ? 'Edit subject' : 'Add subject', action: row ? 'Save' : 'Add',
      fields: [
        { name: 'listId', label: 'List', type: 'select', value: row ? row.listId : lists[0].list.id, options: lists.map(item => [item.list.id, item.folder.name + ' / ' + item.list.name]) },
        { name: 'title', label: 'Lesson name', value: row ? row.title : '', placeholder: 'Leave empty to use the folder name' },
        { name: 'days', label: 'Days', type: 'checks', value: row ? row.days.map(String) : ['1', '3', '5'], options: DAYS },
        { name: 'startTime', label: 'Starts at', type: 'time', half: true, value: row ? row.startTime : '09:00' },
        { name: 'minutes', label: 'Minutes', type: 'number', min: 5, maxValue: 480, half: true, required: true, value: row ? row.minutes : 60 },
      ],
      async save(values) {
        if (!values.days.length) return 'Pick at least one day.';
        const found = lists.find(item => item.list.id === values.listId);
        const next = { listId: values.listId, title: values.title || found.folder.name, days: values.days.map(Number), startTime: values.startTime, minutes: values.minutes };
        if (row) ui.build.rows[index] = next; else ui.build.rows.push(next);
        render();
        return '';
      },
    });
  }
  function readCatchUp() {
    const state = ui.catchUp;
    state.start = $('cuStart').value && $('cuStart').value >= today() ? $('cuStart').value : today();
    state.perDay = Math.min(12, Math.max(1, parseInt($('cuPer').value, 10) || 1));
    state.days = Array.from(document.querySelectorAll('input[name="cuDay"]:checked')).map(box => box.value);
    state.folders = Array.from(document.querySelectorAll('input[name="cuFolder"]:checked')).map(box => box.value);
  }
  function chosenMissed() { return missedLessons(student()).filter(task => ui.catchUp.folders.includes(folderOf(task))); }
  function previewCatchUp() {
    readCatchUp();
    if (!ui.catchUp.days.length) { ctx.toast('Pick at least one day.', 'problem'); return; }
    const load = {};
    tasksFor(student()).forEach(task => { if (task.status !== 'Cancelled' && dayOf(task) >= today()) load[dayOf(task)] = (load[dayOf(task)] || 0) + 1; });
    ui.plan = Core.reschedule(chosenMissed(), { start: ui.catchUp.start, days: ui.catchUp.days.map(Number), perDay: ui.catchUp.perDay, load });
    render();
  }
  function remember(label, list) {
    ui.undo = { label, before: list.map(task => ({ id: task.id, startDate: task.startDate, dueDate: task.dueDate, status: task.status })) };
  }
  function applyCatchUp() {
    const all = ctx.getTasks();
    const moves = ui.plan.map(item => ({ item, task: all.find(task => task.id === item.id) })).filter(move => move.task && isOpen(move.task));
    remember('moved ' + plural(moves.length, 'lesson'), moves.map(move => move.task));
    moves.forEach(({ item, task }) => {
      const length = task.startDate && task.dueDate ? Math.max(0, Core.daysBetween(task.startDate, task.dueDate)) : 0;
      task.startDate = item.to;
      task.dueDate = Core.addDays(item.to, length);
      ctx.saveTask(task, 'moved from ' + item.from + ' to ' + item.to);
    });
    ui.plan = null;
    ctx.toast(plural(moves.length, 'lesson') + ' moved.');
    render();
  }
  function skipMissed() {
    readCatchUp();
    const list = chosenMissed();
    if (!list.length || !confirm('Mark ' + plural(list.length, 'missed lesson') + ' as skipped? They stay in the records as Cancelled.')) return;
    remember('skipped ' + plural(list.length, 'lesson'), list);
    list.forEach(task => { const before = task.status; task.status = 'Cancelled'; ctx.saveTask(task, 'changed status from ' + before + ' to Cancelled'); });
    ui.plan = null;
    render();
  }
  function undoPlan() {
    const undo = ui.undo;
    ui.undo = null;
    undo.before.forEach(old => {
      const task = ctx.getTasks().find(item => item.id === old.id);
      if (!task) return;
      task.startDate = old.startDate; task.dueDate = old.dueDate; task.status = old.status;
      ctx.saveTask(task, 'undid a planner change');
    });
    ctx.toast('Undone.');
    render();
  }
  function createTerm() {
    const person = student();
    const list = newTermLessons(person);
    const term = Core.termById(ui.build.term);
    if (!list.length || !confirm('Add ' + plural(list.length, 'lesson') + ' for ' + person.name + ' in ' + term.name + '?')) return;
    ctx.addTasks(list.map(item => ({
      ...item, id: ctx.generateId(), status: 'Planned', priority: 'Medium', assignee: person.email, assignees: [person.email], repeat: '', reminder: 0, desc: '', notes: '',
      subtasks: [], comments: [], timeLogged: 0, customFields: {}, dependencies: [], tags: [], attachments: [], attendance: '',
      activity: [{ id: ctx.generateId(), text: 'created by the term planner', author: me().email, createdAt: new Date().toISOString() }],
    })));
    ctx.toast(plural(list.length, 'lesson') + ' added to ' + term.name + '.');
    render();
  }

  // ===== Portfolio and review report =====
  function renderPortfolio() {
    const person = student();
    const span = range();
    const lessons = lessonsIn(person, span).filter(task => task.status === 'Completed');
    ctx.setPageHeading('Portfolio and report', person.name + ' · ' + span.name);
    let html = '<div class="school-bar">' + studentPicker() + '<label class="school-select">Period <select data-term>' + termOptions(ui.term) + '</select></label><label class="check-pill"><input type="checkbox" data-include-marks' + (ui.includeMarks ? ' checked' : '') + '><span>Include marks</span></label><button type="button" class="btn btn-sm" data-act="print-report">Print or save review report</button></div>';
    html += '<p class="school-note">The report shows the program across the 8 learning areas with lessons and work samples. The Victorian regulator reviews the program, not results, so marks are left out unless you tick the box.</p>';
    Core.AREAS.forEach(area => {
      const own = lessons.filter(task => lessonInfo(task).areas.includes(area.id));
      const samples = own.filter(task => { const e = evidenceFor(task.id); return e.files.length || e.docs.length || (submissionFor(task.id) || {}).reflection; });
      html += '<section class="school-card"><div class="card-head"><h3>' + esc(area.name) + '</h3><span>' + plural(own.length, 'lesson') + ' done</span></div>';
      if (!samples.length) html += '<p class="school-empty">' + (own.length ? 'No work samples yet. Files and reflections added on a lesson page show here.' : 'No completed lessons in this period.') + '</p>';
      html += samples.map(task => {
        const e = evidenceFor(task.id); const handed = submissionFor(task.id);
        return '<article class="mark-row"><div class="mark-top"><button type="button" class="link-btn strong" data-lesson="' + esc(task.id) + '">' + esc(shortTitle(task)) + '</button><span>' + esc(niceDate(dayOf(task))) + '</span></div>' + (handed && handed.reflection ? '<p class="pre">' + esc(handed.reflection) + '</p>' : '') +
          e.files.map(file => '<button type="button" class="file-row" data-file="' + esc(file.id) + '">' + esc(file.name) + '</button>').join('') + e.docs.map(doc => '<button type="button" class="file-row" data-doc="' + esc(doc.id) + '">' + esc(doc.title) + '</button>').join('') + '</article>';
      }).join('') + '</section>';
    });
    return html;
  }
  async function printReport() {
    const person = student();
    const span = range();
    const lessons = lessonsIn(person, span);
    const result = coverageFor(lessons);
    const done = lessons.filter(task => task.status === 'Completed');
    let html = '<h1>Home education program review</h1><div class="meta">Student: ' + esc(person.name) + '<br>Period: ' + esc(span.name) + ' (' + esc(niceDate(span.start, true)) + ' to ' + esc(niceDate(span.end, true)) + ')<br>Prepared: ' + esc(niceDate(today(), true)) + '</div>';
    html += '<div class="section"><h4>Learning areas</h4><table><thead><tr><th>Learning area</th><th>Lessons completed</th><th>Time</th><th>Work samples</th></tr></thead><tbody>' + result.rows.map(row => '<tr><td>' + esc(row.name) + '</td><td>' + row.done + '</td><td>' + niceMinutes(row.minutes) + '</td><td>' + row.evidence + '</td></tr>').join('') + '</tbody></table></div>';
    const images = [];
    Core.AREAS.forEach(area => {
      const own = done.filter(task => lessonInfo(task).areas.includes(area.id));
      html += '<div class="section"><h4>' + esc(area.name) + '</h4>';
      if (!own.length) html += '<p>No completed lessons were recorded in this period.</p>';
      // Lessons with something to show come first.
      own.sort((a, b) => weight(b) - weight(a) || byTime(a, b)).slice(0, 12).forEach(task => {
        const plan = planFor(task.id); const handed = submissionFor(task.id); const e = evidenceFor(task.id);
        html += '<div class="report-lesson"><strong>' + esc(shortTitle(task)) + '</strong> <span>' + esc(niceDate(dayOf(task), true)) + '</span>';
        if (plan && plan.goal) html += '<p>Goal: ' + esc(plan.goal) + '</p>';
        if (task.notes) html += '<p>Notes: ' + esc(task.notes) + '</p>';
        if (handed && handed.reflection) html += '<p>Student reflection: ' + esc(handed.reflection) + '</p>';
        const names = e.files.map(file => file.name).concat(e.docs.map(doc => doc.title));
        if (names.length) html += '<p>Work: ' + esc(names.join(', ')) + '</p>';
        e.files.filter(file => /^image\/(png|jpe?g|gif|webp)$/.test(file.mime_type) && images.length < 16).forEach(file => { images.push(file); html += '<img data-image="' + esc(file.id) + '" alt="' + esc(file.name) + '">'; });
        if (ui.includeMarks) data.marks.filter(mark => mark.task_id === task.id).forEach(mark => { const p = Core.percent(mark); html += '<p>Feedback: ' + (p == null ? '' : trim(mark.score) + '/' + trim(mark.max_score) + '. ') + esc(mark.feedback) + '</p>'; });
        html += '</div>';
      });
      if (own.length > 12) html += '<p>Plus ' + plural(own.length - 12, 'more lesson') + '.</p>';
      html += '</div>';
    });
    const training = data.training.filter(row => row.student_id === person.id && row.session_date >= span.start && row.session_date <= span.end);
    if (training.length) html += '<div class="section"><h4>Sport and training</h4><p>' + plural(training.length, 'session') + ', ' + niceMinutes(training.reduce((sum, row) => sum + row.minutes, 0)) + ' in total: ' + esc(Array.from(new Set(training.map(row => KINDS[row.kind]))).join(', ')) + '.</p></div>';
    html += '<div class="section signature"><p>Parent or guardian: ______________________________ &nbsp; Date: ______________</p></div>';
    const area = $('printArea');
    area.innerHTML = html;
    await Promise.all(images.map(async file => {
      const img = Array.from(area.querySelectorAll('img[data-image]')).find(el => el.dataset.image === file.id);
      const signed = await ctx.supabase.storage.from(FILE_BUCKET).createSignedUrl(file.storage_path, 300);
      if (signed.error || !signed.data) { img.remove(); return; }
      await new Promise(resolve => { img.onload = resolve; img.onerror = () => { img.remove(); resolve(); }; setTimeout(resolve, 8000); img.src = signed.data.signedUrl; });
    }));
    printNow();
  }
  function weight(task) { const e = evidenceFor(task.id); return (e.files.length + e.docs.length) * 2 + ((submissionFor(task.id) || {}).reflection ? 1 : 0) + (task.notes ? 1 : 0); }
  function printNow() {
    const area = $('printArea');
    area.style.display = 'block';
    const tidy = () => { area.style.display = 'none'; area.innerHTML = ''; window.removeEventListener('afterprint', tidy); };
    window.addEventListener('afterprint', tidy);
    window.print();
  }

  // ===== Transcript =====
  function workingMark(course) { return Core.average(data.marks.filter(mark => mark.course_id === course.id)); }
  function renderTranscript() {
    const person = student();
    const courses = data.courses.filter(course => course.student_id === person.id);
    const core = Core.coreProgress(courses);
    ctx.setPageHeading('Transcript', person.name);
    let html = '<div class="school-bar">' + studentPicker() + '<button type="button" class="btn btn-sm" data-act="add-course">Add course</button><button type="button" class="btn btn-sm btn-ghost" data-act="print-transcript"' + (courses.length ? '' : ' disabled') + '>Print or save transcript</button></div>';
    if (!courses.length) html += '<div class="school-empty">No courses yet. Add one for each subject studied in a year, such as "Mathematics 9" for 2027.</div>';
    Array.from(new Set(courses.map(course => course.school_year))).sort().forEach(year => {
      html += '<section class="school-card"><h3>' + year + '</h3><div class="table-wrap"><table class="school-table"><thead><tr><th>Course</th><th>Year level</th><th class="num">Credits</th><th class="num">Working mark</th><th class="num">Final mark</th><th>Taught by</th><th></th></tr></thead><tbody>' +
        courses.filter(course => course.school_year === year).sort((a, b) => a.title.localeCompare(b.title)).map(course => { const working = workingMark(course); return '<tr><th scope="row">' + esc(course.title) + '</th><td>Year ' + course.year_level + '</td><td class="num">' + trim(course.credits) + '</td><td class="num">' + (working == null ? '–' : working + '%') + '</td><td class="num">' + (course.final_mark == null ? 'In progress' : trim(course.final_mark) + '%') + '</td><td>' + esc(TAUGHT_BY[course.taught_by]) + (course.provider ? ', ' + esc(course.provider) : '') + '</td><td class="row-actions"><button type="button" class="link-btn" data-edit-course="' + course.id + '">Edit</button><button type="button" class="link-btn danger" data-del-course="' + course.id + '">Delete</button></td></tr>'; }).join('') + '</tbody></table></div></section>';
    });
    html += '<section class="school-card"><div class="card-head"><h3>US college sport: core courses</h3><span>' + trim(core.total) + ' of ' + core.need + '</span></div><p class="school-note">A guide to the NCAA Division I core course list, counting courses from Year 9 that have a final mark. The NCAA Eligibility Center decides what counts, so check with them early.</p><div class="table-wrap"><table class="school-table"><tbody>' + core.rows.map(row => '<tr><th scope="row">' + row.name + '</th><td><span class="meter"><span style="width:' + Math.min(100, row.have / row.need * 100) + '%"></span></span> ' + trim(row.have) + ' of ' + row.need + '</td></tr>').join('') + '</tbody></table></div></section>';
    return html;
  }
  function editCourse(course) {
    openForm({
      title: course ? 'Edit course' : 'Add course',
      fields: [
        { name: 'title', label: 'Course title', value: course ? course.title : '', required: true, placeholder: 'e.g. Mathematics 9' },
        { name: 'school_year', label: 'Calendar year', type: 'number', min: 2020, maxValue: 2045, half: true, required: true, value: course ? course.school_year : Number(today().slice(0, 4)) },
        { name: 'year_level', label: 'Year level', type: 'number', min: 1, maxValue: 12, half: true, required: true, value: course ? course.year_level : 9 },
        { name: 'learning_area', label: 'Learning area', type: 'select', half: true, value: course ? course.learning_area || '' : '', options: [['', 'Not set']].concat(Core.AREAS.map(area => [area.id, area.name])) },
        { name: 'core_area', label: 'US core course type', type: 'select', half: true, value: course ? course.core_area : 'none', options: Object.entries(CORE_AREAS) },
        { name: 'credits', label: 'Credits', type: 'number', min: 0, maxValue: 10, step: '0.25', half: true, required: true, value: course ? course.credits : 1, hint: 'One full year is usually 1.' },
        { name: 'final_mark', label: 'Final mark (%)', type: 'number', min: 0, maxValue: 100, step: 'any', half: true, value: course ? course.final_mark : '', hint: 'Leave empty until it is finished.' },
        { name: 'taught_by', label: 'Taught and graded by', type: 'select', half: true, value: course ? course.taught_by : 'parent', options: Object.entries(TAUGHT_BY) },
        { name: 'provider', label: 'Provider', half: true, value: course ? course.provider : '', placeholder: 'e.g. Euka, Khan Academy' },
        { name: 'materials', label: 'Books and materials', type: 'textarea', rows: 2, value: course ? course.materials : '' },
        { name: 'description', label: 'What it covers and how it is assessed', type: 'textarea', rows: 4, max: 8000, value: course ? course.description : '' },
      ],
      async save(values) {
        const row = { ...values, learning_area: values.learning_area || null, student_id: course ? course.student_id : student().id };
        if (!row.student_id) return 'That student login is not linked yet. Save the student once in Settings.';
        if (!await store('hs_courses', 'courses', row, course && course.id)) return 'The course could not be saved.';
        render();
        return '';
      },
    });
  }
  function printTranscript() {
    const person = student();
    const courses = data.courses.filter(course => course.student_id === person.id).sort((a, b) => a.school_year - b.school_year || a.title.localeCompare(b.title));
    const finished = courses.filter(course => course.final_mark != null);
    const credits = finished.reduce((sum, course) => sum + Number(course.credits), 0);
    const mean = credits ? Math.round(finished.reduce((sum, course) => sum + Number(course.final_mark) * Number(course.credits), 0) / credits * 10) / 10 : null;
    let html = '<h1>Home school transcript</h1><div class="meta">Student: ' + esc(person.name) + '<br>Date issued: ' + esc(niceDate(today(), true)) + '</div><div class="section"><table><thead><tr><th>Year</th><th>Level</th><th>Course</th><th>Taught by</th><th>Credits</th><th>Final mark</th></tr></thead><tbody>' +
      courses.map(course => '<tr><td>' + course.school_year + '</td><td>Year ' + course.year_level + '</td><td>' + esc(course.title) + '</td><td>' + esc(TAUGHT_BY[course.taught_by]) + (course.provider ? ', ' + esc(course.provider) : '') + '</td><td>' + trim(course.credits) + '</td><td>' + (course.final_mark == null ? 'In progress' : trim(course.final_mark) + '%') + '</td></tr>').join('') + '</tbody></table></div>';
    html += '<div class="section"><p>Credits completed: ' + trim(credits) + (mean == null ? '' : '<br>Average mark, weighted by credits: ' + mean + '%') + '</p></div>';
    const described = courses.filter(course => course.description || course.materials);
    if (described.length) html += '<div class="section"><h4>Course descriptions</h4>' + described.map(course => '<div class="report-lesson"><strong>' + esc(course.title) + ' (' + course.school_year + ')</strong>' + (course.description ? '<p>' + esc(course.description) + '</p>' : '') + (course.materials ? '<p>Materials: ' + esc(course.materials) + '</p>' : '') + '</div>').join('') + '</div>';
    html += '<div class="section signature"><p>Parent or guardian: ______________________________ &nbsp; Date: ______________</p></div>';
    $('printArea').innerHTML = html;
    printNow();
  }

  // ===== Training =====
  function logTraining(row) {
    openForm({
      title: row ? 'Edit training' : 'Log training',
      fields: [
        { name: 'kind', label: 'What', type: 'select', half: true, value: row ? row.kind : 'football', options: Object.entries(KINDS) },
        { name: 'session_date', label: 'Date', type: 'date', half: true, required: true, value: row ? row.session_date : today() },
        { name: 'minutes', label: 'Minutes', type: 'number', min: 1, maxValue: 600, half: true, required: true, value: row ? row.minutes : 60 },
        { name: 'effort', label: 'How hard, out of 10', type: 'number', min: 1, maxValue: 10, half: true, required: true, value: row ? row.effort : 5, hint: '1 is very easy, 10 is flat out.' },
        { name: 'note', label: 'Note', type: 'textarea', rows: 2, max: 2000, value: row ? row.note : '' },
      ],
      async save(values) {
        const next = { ...values, student_id: row ? row.student_id : student().id };
        if (!next.student_id) return 'That student login is not linked yet. Save the student once in Settings.';
        if (!await store('hs_training', 'training', next, row && row.id)) return 'The session could not be saved.';
        render();
        return '';
      },
    });
  }
  function renderTraining() {
    const person = student();
    const sessions = data.training.filter(row => row.student_id === person.id);
    const monday = ui.trainingWeek || Core.mondayOf(today());
    const trend = Core.trainingTrend(sessions, today());
    const week = Core.trainingWeek(sessions, monday);
    const top = Math.max(1, ...trend.weeks.map(item => item.load));
    ctx.setPageHeading('Training', person.name + ' · Week of ' + niceDate(monday));
    let html = '<div class="school-bar">' + studentPicker() + '<button type="button" class="btn btn-sm" data-act="log-training">Log training</button><button type="button" class="btn btn-sm btn-ghost" data-act="week-back">Previous week</button><button type="button" class="btn btn-sm btn-ghost" data-act="week-on">Next week</button></div>';
    if (trend.jump) html += '<p class="school-lead warn">This week is a lot bigger than the last three. Check with the coaches that the jump is planned, and protect the rest days.</p>';
    html += '<section class="school-card"><div class="card-head"><h3>School and sport this week</h3><span>' + plural(week.sessions, 'session') + ', ' + niceMinutes(week.minutes) + '</span></div><div class="week-grid">';
    for (let i = 0; i < 7; i += 1) {
      const day = Core.addDays(monday, i);
      const lessons = tasksFor(person).filter(task => dayOf(task) === day && task.status !== 'Cancelled');
      const own = sessions.filter(row => row.session_date === day);
      html += '<div class="week-day' + (day === today() ? ' today' : '') + '"><strong>' + esc(niceDate(day)) + '</strong><span>' + (lessons.length ? plural(lessons.length, 'lesson') + ', ' + niceMinutes(lessons.reduce((sum, task) => sum + Core.minutesOf(task), 0)) : 'No lessons') + '</span>' +
        own.map(row => '<button type="button" class="train-chip" data-train="' + row.id + '">' + esc(KINDS[row.kind]) + ' ' + niceMinutes(row.minutes) + '<small>effort ' + row.effort + '/10</small></button>').join('') + '</div>';
    }
    html += '</div></section><section class="school-card"><h3>Last four weeks</h3><p class="school-note">Load is minutes times effort. It helps compare one week with another.</p><div class="bars">' + trend.weeks.map((item, index) => '<div><span class="bar-value">' + item.load + '</span><span class="bar"><i style="height:' + Math.round(item.load / top * 100) + '%"></i></span><span>' + (index === 3 ? 'This week' : esc(niceDate(item.monday).replace(/^\w+,? /, ''))) + '</span></div>').join('') + '</div></section>';
    html += '<section class="school-card"><h3>This week\'s log</h3>';
    const own = sessions.filter(row => row.session_date >= monday && row.session_date <= Core.addDays(monday, 6)).sort((a, b) => b.session_date.localeCompare(a.session_date));
    html += own.length ? own.map(row => '<article class="mark-row"><div class="mark-top"><strong>' + esc(KINDS[row.kind]) + '</strong><span>' + esc(niceDate(row.session_date)) + '</span></div><div class="lesson-sub"><span>' + niceMinutes(row.minutes) + ', effort ' + row.effort + '/10</span></div>' + (row.note ? '<p class="pre">' + esc(row.note) + '</p>' : '') + '<div class="row-actions"><button type="button" class="link-btn" data-train="' + row.id + '">Edit</button><button type="button" class="link-btn danger" data-del-train="' + row.id + '">Delete</button></div></article>').join('') : '<p class="school-empty">Nothing logged this week.</p>';
    return html + '</section>';
  }

  // ===== Tutor =====
  async function loadChat() {
    const person = student();
    let query = ctx.supabase.from('hs_tutor_messages').select('*').eq('student_id', person.id || '00000000-0000-0000-0000-000000000000').order('id', { ascending: false }).limit(isManager() ? 200 : 60);
    if (!isManager()) query = ui.tutorTask ? query.eq('task_id', ui.tutorTask) : query.is('task_id', null);
    const { data: rows, error } = await query;
    if (error) { console.error(error); ui.chatError = 'The chat could not be loaded.'; return; }
    data.chat = (rows || []).reverse();
  }
  function renderTutor() {
    const person = student();
    const settings = data.tutor || { enabled: false, daily_messages: 30, monthly_tokens: 1000000 };
    const manager = isManager();
    const task = ui.tutorTask ? ctx.getTasks().find(item => item.id === ui.tutorTask) : null;
    ctx.setPageHeading('Tutor', manager ? person.name + "'s chats" : task ? 'Helping with ' + shortTitle(task) : 'Ask about your school work');
    let html = '<div class="school-bar">' + studentPicker() + '</div>';
    if (manager) {
      html += '<section class="school-card"><div class="card-head"><h3>Tutor settings</h3><span class="state state-' + (settings.enabled ? 'good' : 'none') + '">' + (settings.enabled ? 'On' : 'Off') + '</span></div><p class="school-note">An AI tutor that gives hints and questions, not answers. Every message is kept here for you to read and cannot be deleted from the app. It needs an Anthropic API key saved as ANTHROPIC_API_KEY in the Home Schooling project on Supabase, and usage is billed to that key.</p>' +
        '<p class="plain-row">Limits: ' + settings.daily_messages + ' messages a day, ' + Number(settings.monthly_tokens).toLocaleString('en-AU') + ' tokens a month.</p><div class="school-bar"><button type="button" class="btn btn-sm" data-act="tutor-toggle">' + (settings.enabled ? 'Turn off' : 'Turn on') + '</button><button type="button" class="btn btn-sm btn-ghost" data-act="tutor-limits">Change limits</button></div></section>';
    } else {
      html += '<p class="school-note">This is an AI, and it can be wrong. Your parent can read these chats. Don\'t share private details.</p>';
    }
    html += '<section class="school-card chat"><div class="chat-log" id="chatLog" aria-live="polite">';
    let lastTask = null;
    html += data.chat.length ? data.chat.map(row => {
      let head = '';
      if (manager && row.task_id !== lastTask) { lastTask = row.task_id; const about = ctx.getTasks().find(item => item.id === row.task_id); head = '<p class="chat-about">' + esc((about ? shortTitle(about) : 'General') + ' · ' + niceDate(localDay(row.created_at))) + '</p>'; }
      return head + '<div class="chat-msg ' + row.role + '"><span class="sr-only">' + (row.role === 'user' ? 'Student' : 'Tutor') + ': </span>' + esc(row.content) + '</div>';
    }).join('') : '<p class="school-empty">' + (manager ? 'No chats yet.' : 'Tell me what you are working on and where you are stuck.') + '</p>';
    html += '</div>';
    if (ui.chatError) html += '<p class="error" role="alert">' + esc(ui.chatError) + '</p>';
    if (!manager) html += settings.enabled ? '<form id="chatForm" class="chat-form"><textarea id="chatInput" rows="2" maxlength="4000" aria-label="Your question" placeholder="I am stuck on…">' + esc(ui.chatDraft) + '</textarea><button type="submit" class="btn">Send</button></form>' : '<p class="school-empty">The tutor is turned off.</p>';
    return html + '</section>';
  }
  async function sendChat(event) {
    event.preventDefault();
    const input = $('chatInput');
    const text = input.value.trim();
    if (!text || ui.sending) return;
    ui.sending = true;
    ui.chatError = '';
    ui.chatDraft = '';
    data.chat.push({ role: 'user', content: text, task_id: ui.tutorTask || null, created_at: new Date().toISOString() });
    data.chat.push({ role: 'assistant', content: 'Thinking…', task_id: ui.tutorTask || null, created_at: new Date().toISOString() });
    render();
    const { data: reply, error } = await ctx.supabase.functions.invoke('tutor', { body: { message: text, taskId: ui.tutorTask || null } });
    ui.sending = false;
    data.chat.pop();
    if (error || !reply || !reply.reply) {
      data.chat.pop();
      ui.chatDraft = text;
      let message = '';
      try { message = (await error.context.json()).error; } catch (ignored) { /* no details */ }
      ui.chatError = message || 'The tutor is not answering right now. Please try again.';
    } else data.chat.push({ role: 'assistant', content: reply.reply, task_id: ui.tutorTask || null, created_at: new Date().toISOString() });
    if (view === 'tutor') { render(); if ($('chatInput')) $('chatInput').focus(); }
  }
  async function saveTutor(change) {
    const { data: rows, error } = await ctx.supabase.from('hs_tutor_settings').update(change).eq('id', 'main').select('*');
    if (error || !rows.length) { console.error(error); return false; }
    data.tutor = rows[0];
    renderNav();
    return true;
  }

  // ===== Phone reminders =====
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  async function checkPush() {
    if (!pushSupported()) { ui.push = 'unsupported'; return; }
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration && await registration.pushManager.getSubscription();
      if (!subscription || Notification.permission !== 'granted') { ui.push = Notification.permission === 'denied' ? 'blocked' : 'off'; return; }
      const { data: rows } = await ctx.supabase.from('hs_push_subscriptions').select('id').eq('endpoint', subscription.endpoint);
      ui.push = rows && rows.length ? 'on' : 'off';
    } catch (error) { console.warn('Reminder check failed', error); ui.push = 'off'; }
  }
  function reminderCard() {
    const iphone = /iPhone|iPad/.test(navigator.userAgent) && !window.navigator.standalone;
    const text = {
      on: 'This device gets a reminder before each lesson, even when the app is closed.',
      off: isManager() ? 'Get a notification before lessons that have a reminder set.' : 'Get a notification 10 minutes before each lesson.',
      blocked: 'Notifications are blocked for this app. Allow them in your device settings, then come back.',
      unsupported: iphone ? 'On an iPhone, first add this app to the Home Screen from the Share menu, then open it from there.' : 'This browser cannot show reminders.',
      unknown: 'Checking…',
    }[ui.push];
    return '<section class="school-card"><div class="card-head"><h3>Reminders</h3>' + (ui.push === 'on' ? '<button type="button" class="btn btn-sm btn-ghost" data-act="push-off">Turn off</button>' : ui.push === 'off' ? '<button type="button" class="btn btn-sm" data-act="push-on">Turn on</button>' : '') + '</div><p class="school-note">' + text + '</p></section>';
  }
  function keyBytes(text) {
    const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  async function startReminders() {
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { ui.push = permission === 'denied' ? 'blocked' : 'off'; render(); return; }
      const registration = await navigator.serviceWorker.ready;
      const { data: reply, error } = await ctx.supabase.functions.invoke('reminders', { body: { action: 'key' } });
      if (error || !reply || !reply.publicKey) throw error || new Error('No key');
      const old = await registration.pushManager.getSubscription();
      if (old) await old.unsubscribe();
      const subscription = (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(reply.publicKey) }));
      const json = subscription.toJSON();
      const saved = await ctx.supabase.from('hs_push_subscriptions').insert({ user_id: me().id, endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth });
      if (saved.error) { await subscription.unsubscribe(); throw saved.error; }
      ui.push = 'on';
      ctx.toast('Reminders are on for this device.');
    } catch (error) { console.error('Reminders failed', error); ctx.toast('Reminders could not be turned on. Please try again.', 'problem'); }
    render();
  }
  async function stopReminders(quiet) {
    if (!pushSupported()) return;
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration && await registration.pushManager.getSubscription();
      if (subscription) {
        await ctx.supabase.from('hs_push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        await subscription.unsubscribe();
      }
      ui.push = 'off';
    } catch (error) { console.warn('Reminders could not be turned off cleanly', error); }
    if (!quiet) render();
  }

  // ===== drawing and events =====
  const SCREENS = { today: renderToday, lesson: renderLesson, coverage: renderCoverage, progress: renderProgress, planner: renderPlanner, portfolio: renderPortfolio, transcript: renderTranscript, training: renderTraining, tutor: renderTutor };
  const MANAGER_ONLY = ['coverage', 'planner', 'portfolio', 'transcript'];

  function render() {
    if (!me() || !SCREENS[view] || !$('schoolView').classList.contains('active')) return;
    const box = $('schoolContent');
    const top = $('schoolView').scrollTop;
    box.innerHTML = (loaded ? '' : '<p class="school-lead warn">Some records did not load. Check your connection, then reopen the app.</p>') + SCREENS[view]();
    $('schoolView').scrollTop = top;
    const log = $('chatLog');
    if (log) log.scrollTop = log.scrollHeight;
  }
  function show(next) {
    if (!isManager() && MANAGER_ONLY.includes(next)) next = 'today';
    view = next;
    $('schoolView').scrollTop = 0;
    render();
    if (next === 'tutor') { ui.chatError = ''; loadChat().then(() => { if (view === 'tutor') render(); }); }
  }
  function openLesson(id) {
    const current = document.querySelector('.side-nav [data-view].active');
    if (view !== 'lesson' || !$('schoolView').classList.contains('active')) backTo = (current && current.dataset.view) || ctx.homeView();
    lessonId = id;
    ctx.switchView('lesson');
  }

  const actions = {
    back: () => ctx.switchView(backTo || ctx.homeView()),
    'edit-details': () => ctx.editTask(lessonId),
    'edit-plan': () => editPlan(currentTask()),
    'ask-tutor': () => { ui.tutorTask = lessonId; ctx.switchView('tutor'); },
    'hand-in': () => handIn(currentTask()),
    'just-done': () => { const task = currentTask(); ctx.finishTask(task); ctx.saveTask(task); keepDraft(render); },
    'add-mark': () => editMark(null, currentTask()),
    'add-mark-free': () => editMark(null, null),
    'add-skill': () => editSkill(null),
    'preview-catchup': previewCatchUp, 'apply-catchup': applyCatchUp, 'skip-missed': skipMissed, 'undo-plan': undoPlan,
    'cancel-preview': () => { ui.plan = null; render(); },
    'add-row': () => editRow(null), 'create-term': createTerm,
    'print-report': printReport, 'add-course': () => editCourse(null), 'print-transcript': printTranscript,
    'log-training': () => logTraining(null),
    'week-back': () => { ui.trainingWeek = Core.addDays(ui.trainingWeek || Core.mondayOf(today()), -7); render(); },
    'week-on': () => { ui.trainingWeek = Core.addDays(ui.trainingWeek || Core.mondayOf(today()), 7); render(); },
    'push-on': startReminders, 'push-off': () => stopReminders(false),
    async 'tutor-toggle'() { if (!await saveTutor({ enabled: !data.tutor.enabled })) ctx.toast('That could not be changed.', 'problem'); render(); },
    'tutor-limits': () => openForm({
      title: 'Tutor limits',
      fields: [
        { name: 'daily_messages', label: 'Messages a day', type: 'number', min: 1, maxValue: 200, required: true, value: data.tutor.daily_messages },
        { name: 'monthly_tokens', label: 'Tokens a month', type: 'number', min: 1000, maxValue: 20000000, required: true, value: data.tutor.monthly_tokens, hint: 'The tutor stops for the month when this is reached.' },
      ],
      async save(values) { if (!await saveTutor(values)) return 'The limits could not be saved.'; render(); return ''; },
    }),
  };
  function currentTask() { return ctx.getTasks().find(task => task.id === lessonId); }

  function onClick(event) {
    const el = event.target.closest('button');
    if (!el || el.disabled) return;
    const d = el.dataset;
    const find = (key, id) => data[key].find(row => row.id === id);
    if (d.act) Promise.resolve(actions[d.act]()).catch(error => { console.error(error); ctx.toast('Something went wrong. Please try again.', 'problem'); });
    else if (d.go) ctx.switchView(d.go);
    else if (d.lesson) openLesson(d.lesson);
    else if (d.file) ctx.openFile(d.file);
    else if (d.doc) ctx.openDocument(d.doc);
    else if (d.editMark) editMark(find('marks', d.editMark));
    else if (d.delMark) removeRow('hs_assessments', 'marks', d.delMark, 'Delete this feedback?');
    else if (d.editSkill) editSkill(find('skills', d.editSkill));
    else if (d.delSkill) removeRow('hs_skills', 'skills', d.delSkill, 'Delete this skill?');
    else if (d.editCourse) editCourse(find('courses', d.editCourse));
    else if (d.delCourse) removeRow('hs_courses', 'courses', d.delCourse, 'Delete this course from the transcript?');
    else if (d.train) logTraining(find('training', d.train));
    else if (d.delTrain) removeRow('hs_training', 'training', d.delTrain, 'Delete this training session?');
    else if (d.editRow) editRow(Number(d.editRow));
    else if (d.delRow) { ui.build.rows.splice(Number(d.delRow), 1); render(); }
  }
  async function onChange(event) {
    const el = event.target;
    if (el.matches('[data-pick-student]')) { studentEmail = el.value; data.chat = []; render(); if (view === 'tutor') { await loadChat(); render(); } }
    else if (el.matches('[data-term]')) { ui.term = el.value; render(); }
    else if (el.matches('[data-build-term]')) { ui.build.term = el.value; render(); }
    else if (el.matches('[data-include-marks]')) ui.includeMarks = el.checked;
    else if (el.id === 'lessonUpload') uploadWork(currentTask(), el.files);
    else if (el.name === 'cuFolder') { readCatchUp(); ui.plan = null; render(); }
    else if (el.matches('[data-list-area]')) {
      const person = student();
      const found = listsOf(person).find(item => item.list.id === el.dataset.listArea);
      if (!found) return;
      if (el.value) found.list.areas = [el.value]; else delete found.list.areas;
      ctx.saveSpaces(person.email);
      render();
    } else if (el.matches('[data-level]')) {
      const skill = data.skills.find(row => row.id === el.dataset.level);
      if (!await store('hs_skills', 'skills', { level: Number(el.value) }, skill.id)) ctx.toast('The level could not be saved.', 'problem');
      render();
    }
  }

  window.HSSchool = {
    mount(next) {
      ctx = next;
      $('schoolContent').addEventListener('click', onClick);
      $('schoolContent').addEventListener('change', onChange);
      $('schoolContent').addEventListener('submit', event => { if (event.target.id === 'chatForm') sendChat(event); });
      $('schoolContent').addEventListener('keydown', event => { if (event.target.id === 'chatInput' && event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendChat(event); } });
      $('schoolForm').addEventListener('submit', submitForm);
      $('schoolDialogCancel').addEventListener('click', closeForm);
      $('schoolDialogClose').addEventListener('click', closeForm);
      document.addEventListener('keydown', event => { if (event.key === 'Escape' && formState) closeForm(); });
    },
    load, show, render, renderNav, openLesson, form: openForm,
    // Do not refresh under someone who is typing or uploading.
    isBusy: () => busy > 0 || !!formState || !!(view === 'lesson' && $('lessonReflection') && document.activeElement === $('lessonReflection')) || view === 'tutor',
    remindersOn: () => ui.push === 'on',
    stopReminders,
  };
})();
