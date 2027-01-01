// Pure rules for the hub: terms, learning areas, merging, planning and sums.
// No page or network access, so every function here can be tested with Node.
(function (root) {
  'use strict';

  // The 8 learning areas a Victorian home education program covers.
  const AREAS = [
    { id: 'english', name: 'English' },
    { id: 'maths', name: 'Mathematics' },
    { id: 'science', name: 'Sciences' },
    { id: 'humanities', name: 'Humanities and social sciences' },
    { id: 'arts', name: 'The arts' },
    { id: 'languages', name: 'Languages' },
    { id: 'hpe', name: 'Health and physical education' },
    { id: 'technology', name: 'ICT, design and technology' },
  ];
  const AREA_NAMES = Object.fromEntries(AREAS.map(area => [area.id, area.name]));

  // First match wins, so the more specific words come first.
  const AREA_WORDS = [
    ['technology', /\b(coding|code|programming|technolog\w*|ict|computing|robotics|digital)\b/i],
    ['hpe', /\b(physical|sport\w*|fitness|training|exercises?|football|swim\w*|health|hpe|pe)\b/i],
    ['maths', /\b(math\w*|algebra|geometry|statistics)\b/i],
    ['science', /\b(science\w*|physics|chemistry|biology|forensic\w*)\b/i],
    ['english', /\b(english|reading|literature|writing|literacy)\b/i],
    ['arts', /\b(arts?|music|drama|dance|drawing|painting|photography)\b/i],
    ['languages', /\b(languages?|spanish|french|italian|japanese|german|mandarin|indonesian|auslan)\b/i],
    ['humanities', /\b(humanities|history|geography|civics|politics|economics?|business|legal|investment|social)\b/i],
  ];

  // Victorian government school term dates, set to 2030 by the state.
  const TERM_DATES = {
    2026: [['2026-01-27', '2026-04-02'], ['2026-04-20', '2026-06-26'], ['2026-07-13', '2026-09-18'], ['2026-10-05', '2026-12-18']],
    2027: [['2027-01-27', '2027-03-25'], ['2027-04-12', '2027-06-25'], ['2027-07-12', '2027-09-17'], ['2027-10-04', '2027-12-17']],
    2028: [['2028-01-27', '2028-03-31'], ['2028-04-18', '2028-06-30'], ['2028-07-17', '2028-09-22'], ['2028-10-09', '2028-12-21']],
    2029: [['2029-01-29', '2029-03-29'], ['2029-04-16', '2029-06-29'], ['2029-07-16', '2029-09-21'], ['2029-10-08', '2029-12-21']],
  };
  const TERM_WORDS = ['One', 'Two', 'Three', 'Four'];
  const TERMS = [];
  Object.keys(TERM_DATES).forEach(year => TERM_DATES[year].forEach((range, index) => {
    TERMS.push({
      id: year + '-' + (index + 1), year: Number(year), number: index + 1,
      name: 'Term ' + TERM_WORDS[index] + ' ' + year, start: range[0], end: range[1],
    });
  }));

  // ----- dates. Plain YYYY-MM-DD strings, worked in UTC so they never drift.
  function toUtc(iso) { const p = String(iso).split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
  function isoOf(date) { return date.toISOString().slice(0, 10); }
  function addDays(iso, days) { const d = toUtc(iso); d.setUTCDate(d.getUTCDate() + days); return isoOf(d); }
  function dayOfWeek(iso) { return toUtc(iso).getUTCDay(); }
  function mondayOf(iso) { return addDays(iso, -((dayOfWeek(iso) + 6) % 7)); }
  function daysBetween(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 86400000); }

  function termFor(iso) { return TERMS.find(term => iso >= term.start && iso <= term.end) || null; }
  function termById(id) { return TERMS.find(term => term.id === id) || null; }
  function currentOrNextTerm(iso) { return TERMS.find(term => iso <= term.end) || TERMS[TERMS.length - 1]; }
  function weekOfTerm(term, iso) { return Math.floor(daysBetween(mondayOf(term.start), iso) / 7) + 1; }

  function nthWeekday(year, month, weekday, nth) {
    const first = year + '-' + String(month).padStart(2, '0') + '-01';
    return addDays(first, ((weekday - dayOfWeek(first) + 7) % 7) + (nth - 1) * 7);
  }
  // Victorian public holidays that can fall inside a school term.
  function termHolidays(year) {
    const days = {};
    days[nthWeekday(year, 3, 1, 2)] = 'Labour Day';
    days[year + '-04-25'] = 'Anzac Day';
    days[nthWeekday(year, 6, 1, 2)] = "King's Birthday";
    days[nthWeekday(year, 11, 2, 1)] = 'Melbourne Cup Day';
    return days;
  }

  // ----- list names
  const TERM_NAME = /\bterm\s+(one|two|three|four|[1-4])\b/i;
  function hasYear(name) { return /\b20\d\d\b/.test(name); }
  // "Term One Lessons" -> "Term One 2026 Lessons". Names with a year are left alone.
  function addYearToTerm(name, year) {
    const text = String(name || '');
    if (hasYear(text) || !TERM_NAME.test(text)) return text;
    return text.replace(TERM_NAME, match => match + ' ' + year);
  }

  // ----- learning areas
  function areaFromText(text) {
    const found = AREA_WORDS.find(([, words]) => words.test(String(text || '')));
    return found ? found[0] : '';
  }
  // Order: the lesson's own tags, then the list's, then a guess from names.
  function areasFor(lesson) {
    const own = (lesson.planAreas || []).filter(id => AREA_NAMES[id]);
    if (own.length) return { areas: own, source: 'lesson' };
    const list = (lesson.listAreas || []).filter(id => AREA_NAMES[id]);
    if (list.length) return { areas: list, source: 'list' };
    const guess = areaFromText(lesson.folderName) || areaFromText(lesson.listName) || areaFromText(lesson.title);
    return guess ? { areas: [guess], source: 'guess' } : { areas: [], source: 'none' };
  }

  function minutesOf(task) {
    if (task.timeLogged > 0) return Number(task.timeLogged);
    const a = /^(\d\d):(\d\d)/.exec(task.startTime || '');
    const b = /^(\d\d):(\d\d)/.exec(task.dueTime || '');
    if (!a || !b || (task.dueDate && task.startDate && task.dueDate !== task.startDate)) return 0;
    const length = (b[1] * 60 + Number(b[2])) - (a[1] * 60 + Number(a[2]));
    return length > 0 ? length : 0;
  }

  // lessons: [{ areas, done, skipped, minutes, evidence }]
  function coverage(lessons) {
    const rows = AREAS.map(area => ({ id: area.id, name: area.name, planned: 0, done: 0, minutes: 0, evidence: 0, state: 'none' }));
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    let untagged = 0;
    lessons.forEach(lesson => {
      if (lesson.skipped) return;
      if (!lesson.areas.length) untagged += 1;
      lesson.areas.forEach(id => {
        const row = byId[id];
        if (!row) return;
        row.planned += 1;
        if (lesson.done) {
          row.done += 1;
          // A lesson across two areas shares its time between them.
          row.minutes += (lesson.minutes || 0) / lesson.areas.length;
        }
        row.evidence += lesson.evidence || 0;
      });
    });
    const busiest = Math.max(0, ...rows.map(row => row.done));
    rows.forEach(row => {
      row.minutes = Math.round(row.minutes);
      if (!row.planned) row.state = 'none';
      else if (!row.done) row.state = 'planned';
      else if (row.done < 3 || row.done < busiest * 0.2) row.state = 'thin';
      else row.state = 'good';
    });
    return { rows, untagged };
  }

  // ----- merging two people's edits
  function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
  function stable(value) {
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
    }
    return value === undefined ? 'null' : JSON.stringify(value);
  }
  function same(a, b) { return stable(a) === stable(b); }
  const SPLIT = '\n\n--- Also saved at the same time ---\n';
  function mergeText(base, mine, theirs) {
    if (mine === theirs || theirs === base) return mine;
    if (mine === base) return theirs;
    if (mine.includes(theirs)) return mine;
    if (theirs.includes(mine)) return theirs;
    return mine + SPLIT + theirs;
  }
  function isPlain(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  function keyed(list) { return list.length > 0 && list.every(item => isPlain(item) && item.id != null); }

  function mergeList(base, mine, theirs, path, clashes) {
    const byId = [base, mine, theirs].every(list => !list.length || keyed(list));
    const keyOf = byId ? item => String(item.id) : item => stable(item);
    const index = list => new Map(list.map(item => [keyOf(item), item]));
    const b = index(base), m = index(mine), t = index(theirs);
    const out = [];
    const order = [...m.keys(), ...[...t.keys()].filter(key => !m.has(key))];
    order.forEach(key => {
      if (m.has(key) && t.has(key)) {
        out.push(byId ? merge(b.get(key), m.get(key), t.get(key), path.concat(key), clashes) : m.get(key));
      } else if (m.has(key)) {
        // Gone on their side: drop it unless I added or changed it.
        if (!b.has(key) || !same(b.get(key), m.get(key))) out.push(m.get(key));
      } else if (!b.has(key) || !same(b.get(key), t.get(key))) {
        out.push(t.get(key));
      }
    });
    return out;
  }

  const LONG_TEXT = new Set(['notes', 'desc']);
  function merge(base, mine, theirs, path, clashes) {
    if (same(mine, theirs) || same(theirs, base)) return mine;
    if (same(mine, base)) return theirs;
    if (Array.isArray(mine) && Array.isArray(theirs)) return mergeList(Array.isArray(base) ? base : [], mine, theirs, path, clashes);
    if (isPlain(mine) && isPlain(theirs)) {
      const from = isPlain(base) ? base : {};
      const out = {};
      new Set([...Object.keys(theirs), ...Object.keys(mine)]).forEach(key => {
        const value = merge(from[key], mine[key], theirs[key], path.concat(key), clashes);
        if (value !== undefined) out[key] = value;
      });
      return out;
    }
    const key = path[path.length - 1];
    if (key === 'timeLogged') return Math.max(0, Number(mine || 0) + Number(theirs || 0) - Number(base || 0));
    clashes.push(path.join('.'));
    if (LONG_TEXT.has(key) && typeof mine === 'string' && typeof theirs === 'string') return mergeText(base || '', mine, theirs);
    return mine;
  }
  // Three-way merge. Edits to different things are both kept. If both sides
  // changed the same thing, "mine" wins and the path is reported in clashes.
  function merge3(base, mine, theirs) {
    const clashes = [];
    const value = clone(merge(clone(base), clone(mine), clone(theirs), [], clashes));
    if (isPlain(value)) {
      if (Array.isArray(value.activity)) value.activity.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      if (Array.isArray(value.comments)) value.comments.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    }
    return { value, clashes };
  }

  // ----- planning
  function isOpenDay(iso, days, skipHolidays, termOnly) {
    if (!days.includes(dayOfWeek(iso))) return false;
    if (skipHolidays && termHolidays(Number(iso.slice(0, 4)))[iso]) return false;
    return !termOnly || !!termFor(iso);
  }
  // Spread missed lessons over free days, oldest first, without going past
  // perDay lessons on any one day (counting what is already there).
  function reschedule(missed, options) {
    const load = Object.assign({}, options.load || {});
    const days = options.days && options.days.length ? options.days : [1, 2, 3, 4, 5];
    const perDay = Math.max(1, options.perDay || 4);
    const out = [];
    let cursor = options.start;
    let guard = 0;
    const queue = missed.slice().sort((a, b) => String(a.startDate || a.dueDate || '').localeCompare(String(b.startDate || b.dueDate || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    for (const task of queue) {
      while (guard < 1500 && (!isOpenDay(cursor, days, options.skipHolidays !== false, options.termOnly !== false) || (load[cursor] || 0) >= perDay)) {
        cursor = addDays(cursor, 1);
        guard += 1;
      }
      if (guard >= 1500) break;
      load[cursor] = (load[cursor] || 0) + 1;
      out.push({ id: task.id, from: task.startDate || task.dueDate || '', to: cursor });
    }
    return out;
  }

  // rows: [{ listId, title, days, startTime, minutes }]
  // Titles follow the pattern already used here: T01W01S01: Name.
  function buildTerm(term, rows, options) {
    const out = [];
    const from = options && options.from && options.from > term.start ? options.from : term.start;
    const pad = n => String(n).padStart(2, '0');
    const counts = {};
    for (let day = from; day <= term.end; day = addDays(day, 1)) {
      if (termHolidays(term.year)[day]) continue;
      const week = weekOfTerm(term, day);
      rows.forEach((row, index) => {
        if (!row.days.includes(dayOfWeek(day))) return;
        const key = index + '|' + week;
        counts[key] = (counts[key] || 0) + 1;
        const item = {
          listId: row.listId,
          title: 'T' + pad(term.number) + 'W' + pad(week) + 'S' + pad(counts[key]) + ': ' + row.title,
          startDate: day, dueDate: day, startTime: row.startTime || '', dueTime: '',
        };
        if (row.startTime && row.minutes) {
          const [h, m] = row.startTime.split(':').map(Number);
          const end = Math.min(h * 60 + m + Number(row.minutes), 23 * 60 + 59);
          item.dueTime = pad(Math.floor(end / 60)) + ':' + pad(end % 60);
        }
        out.push(item);
      });
    }
    return out;
  }

  // ----- marks
  function percent(mark) {
    return mark && mark.score != null && mark.max_score > 0 ? Math.round(mark.score / mark.max_score * 1000) / 10 : null;
  }
  function average(marks) {
    const values = marks.map(percent).filter(value => value != null);
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null;
  }

  // NCAA Division I core courses: 4 English, 3 maths, 2 science, 1 more of
  // those three, 2 social science, 4 more academic courses. 16 in total.
  function coreProgress(courses) {
    const have = { english: 0, maths: 0, science: 0, social: 0, additional: 0 };
    courses.forEach(course => {
      if (course.final_mark == null || !(course.core_area in have)) return;
      have[course.core_area] += Number(course.credits) || 0;
    });
    const need = { english: 4, maths: 3, science: 2, social: 2 };
    const met = {};
    let overEms = 0, overOther = 0;
    Object.keys(need).forEach(key => {
      met[key] = Math.min(have[key], need[key]);
      const over = have[key] - met[key];
      if (key === 'social') overOther += over; else overEms += over;
    });
    const extraEms = Math.min(1, overEms);
    const additional = Math.min(4, overEms - extraEms + overOther + have.additional);
    const rows = [
      { name: 'English', have: met.english, need: 4 },
      { name: 'Maths', have: met.maths, need: 3 },
      { name: 'Science', have: met.science, need: 2 },
      { name: 'One more English, maths or science', have: extraEms, need: 1 },
      { name: 'Social science', have: met.social, need: 2 },
      { name: 'Additional academic', have: additional, need: 4 },
    ];
    return { rows, total: rows.reduce((sum, row) => sum + row.have, 0), need: 16 };
  }

  // ----- training. Load is minutes x effort, a common way to compare weeks.
  function trainingWeek(sessions, monday) {
    const end = addDays(monday, 6);
    const week = sessions.filter(s => s.session_date >= monday && s.session_date <= end);
    return {
      monday, sessions: week.length,
      minutes: week.reduce((sum, s) => sum + Number(s.minutes), 0),
      load: week.reduce((sum, s) => sum + s.minutes * s.effort, 0),
    };
  }
  function trainingTrend(sessions, today) {
    const monday = mondayOf(today);
    const weeks = [-21, -14, -7, 0].map(offset => trainingWeek(sessions, addDays(monday, offset)));
    const before = weeks.slice(0, 3);
    const usual = before.reduce((sum, week) => sum + week.load, 0) / 3;
    // Only speak up with three real weeks to compare against.
    const jump = before.every(week => week.sessions > 0) && weeks[3].load > usual * 1.5;
    return { weeks, jump };
  }

  root.HubCore = {
    AREAS, AREA_NAMES, TERMS, TERM_WORDS,
    addDays, dayOfWeek, mondayOf, daysBetween, termFor, termById, currentOrNextTerm, weekOfTerm, termHolidays,
    addYearToTerm, hasYear, areaFromText, areasFor, minutesOf, coverage,
    clone, same, mergeText, merge3, reschedule, buildTerm,
    percent, average, coreProgress, trainingWeek, trainingTrend,
  };
})(typeof window !== 'undefined' ? window : globalThis);
