let userMap = {};

function appRole(user) {
  const meta = user && user.app_metadata;
  const role = meta && typeof meta.role === 'string' ? meta.role : '';
  return role === 'manager' || role === 'student' ? role : '';
}

async function loadUserDirectory() {
  const merged = {};
  try {
    const { data: rows, error } = await supabaseClient.from('hs_users').select('*').eq('id', 'main');
    if (error) throw error;
    const directory = rows && rows.length && rows[0].data && typeof rows[0].data === 'object' && !Array.isArray(rows[0].data)
      ? rows[0].data
      : null;
    if (directory) {
      Object.entries(directory).forEach(([email, info]) => {
        const key = String(email || '').toLowerCase();
        if (!key || !info || typeof info !== 'object') return;
        const role = info.role === 'manager' ? 'manager' : 'student';
        const fallback = role === 'manager' ? 'Manager' : 'Student';
        merged[key] = {
          name: (info.name && String(info.name).trim()) || fallback,
          role,
          authId: typeof info.auth_id === 'string' ? info.auth_id : '',
        };
      });
    }
    cacheSet('hst_directory', merged);
  } catch (err) {
    console.error('Failed to load user directory', err);
    Object.assign(merged, readCache('hst_directory', {}));
  }

  try {
    const { data: spaces, error } = await supabaseClient.from('hs_spaces').select('id');
    if (error) throw error;
    (spaces || []).forEach(row => {
      const key = String(row.id || '').toLowerCase();
      if (!key || merged[key]) return;
      merged[key] = { name: 'Student', role: 'student' };
    });
  } catch (err) { console.error('Failed to derive students from spaces', err); }

  Object.keys(merged).filter(email => merged[email].role === 'student' && merged[email].name === 'Student').sort().forEach((email, index) => {
    merged[email].name = 'Student ' + (index + 1);
  });
  userMap = merged;
}

function sessionUserFromAuth(authUser) {
  if (!authUser) return null;
  const email = (authUser.email || '').toLowerCase();
  const role = appRole(authUser);
  if (!email || !role) return null;
  const existing = userMap[email];
  const name = (existing && existing.name) || (role === 'manager' ? 'Manager' : 'Student');
  userMap[email] = {
    name,
    role,
    authId: authUser.id || (existing && existing.authId) || '',
  };
  return Object.assign({}, authUser, { name, role, email });
}
const statuses = ['Planned', 'Delayed', 'In Progress', 'Cancelled', 'Completed'];
const priorities = ['Low', 'Medium', 'High', 'Optional'];
const STORAGE_KEY = 'hst_tasks';
const SPACE_KEY = 'hst_spaces';
const USER_KEY = 'hst_user';
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// Dedicated Supabase project for this app only - do not point this at any other project.
const SUPABASE_URL = 'https://rkmrzflpgrdqnfdexens.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tdxRO5XdWfXGvSo_yzXwvg_S-o2reKM';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  // With no connection, open the saved copy at once. hub-sync.js does the retrying.
  db: { retry: false },
});
const Core = window.HubCore;
let taskSync = null;
let spaceSync = null;
let lastRefresh = 0;
let modalOpenedWith = null;

let currentUser = null;
let activeListId = null;
let tasks = [];
let lessonDocLinks = [];
let lessonDocCatalog = [];
let lessonDocShares = [];
let lessonDocsBusy = false;
let lessonDocsDirty = false;
let lessonDocsRequest = 0;
let lessonFileLinks = [];
let lessonFileCatalog = [];
let lessonFolders = [];
let lessonFolderShares = [];
let spacesByStudent = {};
let currentView = 'dashboard';
let calendarMode = 'month';
let calendarDate = new Date();
const expandedFolders = new Set();
let listSortCol = 'dueDate';
let listSortDir = 'asc';
let listGroupBy = 'none';
let collapsedGroups = new Set();
let timeTrackInterval = null;
let timeTrackStartTs = null;
let timeTrackTaskId = null;
let activeModalTab = 'details';
let modalAssignees = [];
let assigneeMenuIgnoreScroll = false;
let searchSelectedIndex = -1;
let reminderCheckInterval = null;
let shownReminders = new Set();
let savedViews = [];
let activeTagFilter = null;
let automations = [];
let taskTemplates = [];
let goals = [];
let darkMode = false;
const SAVED_VIEWS_KEY = 'hst_saved_views';
const AUTOMATIONS_KEY = 'hst_automations';
const TEMPLATES_KEY = 'hst_templates';
const GOALS_KEY = 'hst_goals';
const THEME_KEY = 'hst_theme';
const OWNER_KEY = 'hst_owner';
const TAG_COLOR_INDEX = {};
const TAG_COLOR_PALETTE = [
  { light: '#0f5c45', dark: '#8ee0c0' },
  { light: '#9a3412', dark: '#fdba74' },
  { light: '#1e3a8a', dark: '#93c5fd' },
  { light: '#9f1239', dark: '#fda4af' },
  { light: '#6d28d9', dark: '#d8b4fe' },
  { light: '#0f766e', dark: '#5eead4' },
  { light: '#854d0e', dark: '#fcd34d' },
  { light: '#3f3a34', dark: '#e7e5e4' }
];

function getAllSpaces() {
  const all = [];
  Object.values(spacesByStudent).forEach(sp => all.push(...sp));
  return all;
}

function getStudentSpaces(email) {
  if (!spacesByStudent[email]) {
    const studentName = userMap[email] ? userMap[email].name : null;
    spacesByStudent[email] = seedSpaces(studentName, email);
  }
  return spacesByStudent[email];
}

function seedSpaces(studentName) {
  const sportingName = studentName ? studentName + "'s Activities" : 'Sporting activities';
  return [
    {
      id: 'home-school-' + Math.random().toString(36).slice(2, 8),
      name: 'Home Schooling',
      folders: [
        {
          id: generateId(), name: 'Mathematics', folders: [], lists: [
            { id: generateId(), name: 'Term One 2027' }
          ]
        },
        {
          id: generateId(), name: 'Physical Education', folders: [], lists: [
            { id: generateId(), name: 'Term One 2027' }
          ]
        },
        {
          id: generateId(), name: 'Science', folders: [], lists: [
            { id: generateId(), name: 'Term One 2027' }
          ]
        },
        {
          id: generateId(), name: 'Business & Legal', folders: [], lists: []
        },
        {
          id: generateId(), name: 'Economics & Investment', folders: [], lists: []
        },
        {
          id: generateId(), name: 'English', folders: [], lists: []
        }
      ]
    },
    {
      id: 'sporting-' + Math.random().toString(36).slice(2, 8),
      name: sportingName,
      folders: [
        {
          id: generateId(), name: 'Physical Education', folders: [], lists: [
            { id: generateId(), name: 'Term One 2027' },
            { id: generateId(), name: 'Term One 2027 Afternoon Sport' }
          ]
        }
      ]
    }
  ];
}

function seedTasks() {
  const today = new Date().toISOString().split('T')[0];
  const students = Object.entries(userMap).filter(([, user]) => user.role === 'student');

  // Defensively find the first list matching a name hint, falling back to
  // the very first list available anywhere in the student's spaces. This
  // avoids crashing if the folder/list structure has since been customized
  // (e.g. subfolders added/removed/reordered).
  function findAnyList(spaces, nameHint) {
    const allLists = [];
    (spaces || []).forEach(space => {
      (function walk(folders) {
        (folders || []).forEach(folder => {
          (folder.lists || []).forEach(list => allLists.push(list));
          walk(folder.folders);
        });
      })(space.folders);
    });
    if (nameHint) {
      const match = allLists.find(l => l.name && l.name.toLowerCase().includes(nameHint.toLowerCase()));
      if (match) return match.id;
    }
    return allLists[0] ? allLists[0].id : null;
  }

  const result = [];
  students.forEach(([email]) => {
    const spaces = getStudentSpaces(email) || [];
    const mathList = findAnyList(spaces, 'math');
    const activityList = findAnyList(spaces, 'physical') || findAnyList(spaces, 'sport');
    if (mathList) result.push({ id: generateId(), title: 'Sample math worksheet', listId: mathList, status: 'Planned', assignee: email, priority: 'Medium', startDate: today, startTime: '', dueDate: today, dueTime: '', desc: 'Example task for a new install.', notes: '' });
    if (activityList && activityList !== mathList) result.push({ id: generateId(), title: 'Sample activity session', listId: activityList, status: 'Planned', assignee: email, priority: 'Medium', startDate: today, startTime: '', dueDate: today, dueTime: '', desc: 'Example activity for a new install.', notes: '' });
  });
  return result;
}

function generateId() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

// The API returns at most 1000 rows at a time, so read every page.
async function selectAll(table, columns, orderBy) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let query = supabaseClient.from(table).select(columns);
    orderBy.forEach(column => { query = query.order(column); });
    const { data, error } = await query.range(from, from + 999);
    if (error) return { data: null, error };
    out.push(...data);
    if (data.length < 1000) return { data: out, error: null };
  }
}

// localStorage is only a cache here. A full or blocked store must not stop a save.
function cacheSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { console.warn('Device cache is full', err); }
}

function toast(message, kind) {
  const box = document.getElementById('hubToast');
  if (!box) return;
  box.textContent = message;
  box.dataset.kind = kind || '';
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { box.hidden = true; }, kind === 'problem' ? 9000 : 4500);
}

function renderSaveState() {
  const el = document.getElementById('saveState');
  if (!el || !taskSync || !spaceSync) return;
  const parts = [taskSync.status(), spaceSync.status()];
  const waiting = parts.reduce((sum, part) => sum + part.waiting, 0);
  const rejected = parts.reduce((sum, part) => sum + part.rejected, 0);
  const offline = parts.some(part => part.offline);
  const full = waiting && parts.some(part => part.storageFull);
  const changes = waiting === 1 ? '1 change' : waiting + ' changes';
  el.hidden = false;
  if (rejected) { el.dataset.state = 'problem'; el.textContent = (rejected === 1 ? '1 change' : rejected + ' changes') + ' not saved'; }
  else if (!waiting) { el.dataset.state = 'saved'; el.textContent = 'Saved'; }
  else if (offline) { el.dataset.state = 'offline'; el.textContent = 'Offline: ' + changes + ' waiting'; }
  else { el.dataset.state = 'saving'; el.textContent = 'Saving…'; }
  el.title = full
    ? 'This device is out of storage. Keep the app open until this says Saved.'
    : waiting ? 'Waiting changes are kept on this device and sent when you are back online.' : 'Everything is saved to your account.';
}

function taskTitle(id) {
  const task = tasks.find(t => t.id === id);
  return task ? '"' + task.title + '"' : 'A lesson';
}

// Keep the same object, because an open lesson window holds on to it.
function applyRemoteTask(id, data) {
  const index = tasks.findIndex(t => t.id === id);
  if (!data) {
    if (index !== -1) tasks.splice(index, 1);
  } else {
    const next = migrateTaskFields([{ ...data, id }])[0];
    if (index === -1) tasks.push(next);
    else {
      const target = tasks[index];
      Object.keys(target).forEach(key => { delete target[key]; });
      Object.assign(target, next);
    }
  }
  saveTasks();
  if (currentUser) { renderSidebar(); render(); }
}

function startSync() {
  const user = currentUser.id || currentUser.email;
  // Another person's cached lessons must never show up or be sent from here.
  if (localStorage.getItem(OWNER_KEY) && localStorage.getItem(OWNER_KEY) !== user) clearDeviceData();
  try { localStorage.setItem(OWNER_KEY, user); } catch (err) { /* cache only */ }
  taskSync = HubSync.createSync({
    client: supabaseClient, table: 'hs_tasks', storage: localStorage, storageKey: 'hst_wait_tasks_' + user,
    onStatus: renderSaveState, onRemote: applyRemoteTask,
    onProblem(problem) {
      if (problem.kind === 'merged') toast(taskTitle(problem.id) + ' was also changed by someone else. Both sets of changes were kept where possible, so please check it.', 'problem');
      else if (problem.kind === 'gone') toast('A lesson you changed was deleted by someone else.', 'problem');
      else { console.error('Lesson save refused', problem.error); toast(taskTitle(problem.id) + ' could not be saved. Your change is still on this device.', 'problem'); }
    },
  });
  spaceSync = HubSync.createSync({
    client: supabaseClient, table: 'hs_spaces', storage: localStorage, storageKey: 'hst_wait_spaces_' + user,
    onStatus: renderSaveState,
    onRemote(email, data) {
      if (!Array.isArray(data)) return;
      spacesByStudent[email] = data;
      saveSpaces();
      if (currentUser) { renderSidebar(); render(); }
    },
    onProblem(problem) {
      if (problem.kind === 'merged') toast('Your folders were also changed by someone else. Please check the names and order.', 'problem');
      else { console.error('Folder save refused', problem); toast('A folder or list change could not be saved.', 'problem'); }
    },
  });
}

function clearDeviceData() {
  Object.keys(localStorage).forEach(key => {
    if (key.startsWith('hst_') && key !== THEME_KEY) localStorage.removeItem(key);
  });
}

function readCache(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value && typeof value === 'object' ? value : fallback;
  } catch (err) { return fallback; }
}

async function loadSpaces() {
  const cached = readCache(SPACE_KEY, {});
  spacesByStudent = Array.isArray(cached) ? {} : cached;
  const loaded = await syncSpacesFromSupabase();
  // Only build a starter set when the server has answered and has none.
  if (loaded) {
    Object.keys(userMap).forEach(email => {
      const mayCreate = currentUser.role === 'manager' || email === currentUser.email;
      if (mayCreate && userMap[email].role === 'student' && !spacesByStudent[email]) {
        spacesByStudent[email] = seedSpaces(userMap[email].name, email);
        syncSpaceRowToSupabase(email);
      }
    });
  }
  migrateSpaces();
  saveSpaces();
}

async function syncSpacesFromSupabase() {
  try {
    const { data: rows, error } = await supabaseClient.from('hs_spaces').select('id, data, revision');
    if (error) throw error;
    const next = {};
    spaceSync.load(rows || []).forEach(row => { if (Array.isArray(row.data)) next[row.id] = row.data; });
    spacesByStudent = next;
    migrateSpaces();
    return true;
  } catch (err) {
    console.error('Supabase sync spaces failed', err);
    return false;
  }
}

function getSpaceOwnerEmail(spaceId) {
  for (const [email, spaces] of Object.entries(spacesByStudent)) {
    if ((spaces || []).some(s => s.id === spaceId)) return email;
  }
  return null;
}

function syncSpaceRowToSupabase(email) {
  if (!email || !spacesByStudent[email]) return;
  spaceSync.save(email, spacesByStudent[email]);
}

function migrateSpaces() {
  Object.entries(spacesByStudent).forEach(([email, spaces]) => {
    const studentName = userMap[email] ? userMap[email].name : null;
    spaces.forEach(s => {
      if (s.name === 'Home School') s.name = 'Home Schooling';
      if (s.name === 'Sporting Activities' && studentName) s.name = studentName + "'s Activities";
    });
    function walk(folders) {
      (folders || []).forEach(f => {
        if (!Array.isArray(f.folders)) f.folders = [];
        if (!Array.isArray(f.lists)) f.lists = [];
        // A Term One or Two list with no year is an old one. New lists get their year when they are made.
        f.lists.forEach(l => { if (/\bterm (one|two)\b/i.test(l.name)) l.name = Core.addYearToTerm(l.name, 2026); });
        walk(f.folders);
      });
    }
    spaces.forEach(s => walk(s.folders));
  });
  saveSpaces();
}

function saveSpaces() {
  cacheSet(SPACE_KEY, spacesByStudent);
}

function migrateTaskFields(arr) {
  arr.forEach(t => {
    if (t.due && !t.dueDate) { t.dueDate = t.due; t.dueTime = ''; }
    if (t.due !== undefined) delete t.due;
    if (!t.startDate && t.dueDate) t.startDate = t.dueDate;
    if (t.startTime === undefined) t.startTime = '';
    if (t.dueTime === undefined) t.dueTime = '';
    if (!t.status) t.status = 'Planned';
    if (!t.priority) t.priority = 'Medium';
    if (t.desc === undefined) t.desc = '';
    if (t.notes === undefined) t.notes = '';
    if (!Array.isArray(t.subtasks)) t.subtasks = [];
    if (!Array.isArray(t.comments)) t.comments = [];
    if (t.repeat === undefined) t.repeat = '';
    if (t.timeLogged === undefined) t.timeLogged = 0;
    if (!t.customFields || typeof t.customFields !== 'object') t.customFields = {};
    if (!Array.isArray(t.dependencies)) t.dependencies = [];
    if (t.reminder === undefined) t.reminder = 0;
    if (!Array.isArray(t.tags)) t.tags = [];
    if (!Array.isArray(t.assignees)) t.assignees = [];
    if (t.assignee && !t.assignees.includes(t.assignee)) t.assignees = [t.assignee];
    if (!Array.isArray(t.attachments)) t.attachments = [];
    if (!Array.isArray(t.activity)) t.activity = [];
    if (t.attendance === undefined) t.attendance = '';
    if (t.listColor === undefined) t.listColor = '';
  });
  return arr;
}

async function loadTasks() {
  const cached = readCache(STORAGE_KEY, []);
  tasks = migrateTaskFields(Array.isArray(cached) ? cached : []);
  const loaded = await syncTasksFromSupabase();
  // Sample lessons are only for a brand new install, never after a failed load.
  if (loaded && !tasks.length && currentUser.role === 'manager') {
    try { tasks = migrateTaskFields(seedTasks()); } catch (err) { console.error('seedTasks failed', err); }
    tasks.forEach(t => syncTaskToSupabase(t));
  }
  saveTasks();
  if (!loaded) toast('Could not reach the server. You are seeing the last copy on this device.', 'problem');
}

async function syncTasksFromSupabase() {
  try {
    const { data: rows, error } = await selectAll('hs_tasks', 'id, data, revision', ['id']);
    if (error) throw error;
    tasks = migrateTaskFields(taskSync.load(rows || []).map(row => ({ ...(row.data || {}), id: row.id })));
    lastRefresh = Date.now();
    saveTasks();
    return true;
  } catch (err) {
    console.error('Supabase sync tasks failed', err);
    return false;
  }
}

// Pick up the other person's changes when the app comes back to the front.
async function refreshFromServer(force) {
  if (!currentUser || !taskSync) return;
  if (!force && Date.now() - lastRefresh < 45000) return;
  if (document.querySelector('.modal-overlay.active') || currentView === 'documents') return;
  if (window.HSSchool && HSSchool.isBusy()) return;
  lastRefresh = Date.now();
  const ok = await syncTasksFromSupabase();
  if (!ok) return;
  await syncSpacesFromSupabase();
  await loadLessonDocumentLinks();
  if (window.HSSchool) await HSSchool.load();
  renderSidebar();
  render();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshFromServer(false); });
window.addEventListener('online', () => {
  if (!taskSync) return;
  taskSync.flush();
  spaceSync.flush();
});

function saveTasks() {
  cacheSet(STORAGE_KEY, tasks);
}

function findList(listId) {
  for (const space of getAllSpaces()) {
    const res = findListInFolders(listId, space.folders, [], space);
    if (res) return res;
  }
  return null;
}

function findListInFolders(listId, folders, ancestors, space) {
  for (const folder of (folders || [])) {
    for (const list of (folder.lists || [])) {
      if (list.id === listId) return { space, ancestors: [...ancestors], folder, list };
    }
    const nested = findListInFolders(listId, folder.folders, [...ancestors, folder], space);
    if (nested) return nested;
  }
  return null;
}

function getAllLists() {
  const lists = [];
  function walk(folders) {
    (folders || []).forEach(folder => {
      (folder.lists || []).forEach(list => lists.push(list));
      walk(folder.folders);
    });
  }
  getAllSpaces().forEach(space => {
    (space.lists || []).forEach(list => lists.push(list));
    walk(space.folders);
  });
  return lists;
}

function getAllFolders() {
  const folders = [];
  function walk(fs, parent) {
    (fs || []).forEach(folder => {
      folders.push({ id: folder.id, name: folder.name, parentId: parent });
      walk(folder.folders, folder.id);
    });
  }
  getAllSpaces().forEach(space => walk(space.folders, null));
  return folders;
}

function getTopLevelFolders() {
  return getAllFolders().filter(f => f.parentId === null);
}

function getListFolderId(listId) {
  function walk(folders) {
    for (const folder of (folders || [])) {
      if ((folder.lists || []).some(l => l.id === listId)) return folder.id;
      const found = walk(folder.folders);
      if (found) return found;
    }
    return null;
  }
  for (const space of getAllSpaces()) {
    if ((space.lists || []).some(l => l.id === listId)) return null;
    const found = walk(space.folders);
    if (found) return found;
  }
  return null;
}

function getListSpaceId(listId) {
  function walk(folders, spaceId) {
    for (const folder of (folders || [])) {
      if ((folder.lists || []).some(l => l.id === listId)) return spaceId;
      const found = walk(folder.folders, spaceId);
      if (found) return found;
    }
    return null;
  }
  for (const space of getAllSpaces()) {
    if ((space.lists || []).some(l => l.id === listId)) return space.id;
    const found = walk(space.folders, space.id);
    if (found) return found;
  }
  return null;
}

let _listColorCache = null;
function buildListColorCache() {
  const keys = new Set();
  tasks.forEach(t => {
    if (t.listId) keys.add(t.listId + '|' + (t.assignee || ''));
  });
  getAllLists().forEach(list => {
    keys.add(list.id + '|');
  });
  const sorted = Array.from(keys).sort();
  const map = {};
  const hues = [158, 188, 206, 24, 8, 262, 332, 78, 214, 142];
  const dark = document.body.classList.contains('dark');
  sorted.forEach((key, i) => {
    const hue = hues[i % hues.length];
    map[key] = dark ? {
      bg: 'hsl(' + hue + ' 26% 24%)',
      border: 'hsl(' + hue + ' 42% 64%)',
      bar: 'hsl(' + hue + ' 34% 34%)',
      fg: 'hsl(' + hue + ' 30% 94%)'
    } : {
      bg: 'hsl(' + hue + ' 32% 93%)',
      border: 'hsl(' + hue + ' 38% 30%)',
      bar: 'hsl(' + hue + ' 38% 32%)',
      fg: 'hsl(' + hue + ' 28% 16%)'
    };
  });
  _listColorCache = map;
}

function getListColor(listId, assigneeEmail) {
  if (!_listColorCache) buildListColorCache();
  const key = listId + '|' + (assigneeEmail || '');
  const dark = document.body.classList.contains('dark');
  return _listColorCache[key] || (dark
    ? { bg: '#24302b', border: '#b7cfc4', bar: '#2f4a40', fg: '#f3f6f4' }
    : { bg: '#eef3f0', border: '#245443', bar: '#245443', fg: '#1c2420' });
}

function setViews() {
  if (currentUser) {
    document.getElementById('login').style.display = 'none';
    document.body.classList.toggle('role-student', currentUser.role === 'student');
    document.body.classList.toggle('role-manager', currentUser.role === 'manager');
    HSSchool.renderNav();
    document.getElementById('app').classList.add('active');
    document.getElementById('userLabel').textContent = currentUser.name + ' (' + currentUser.role + ')';
    // Students can add tasks, folders, and lists to their own spaces
    document.getElementById('addTaskBtn').classList.toggle('hidden', false);
    document.getElementById('addFolderBtn').classList.toggle('hidden', false);
    document.getElementById('addListBtn').classList.toggle('hidden', false);
    document.getElementById('settingsBtn').classList.toggle('hidden', currentUser.role !== 'manager');
    document.getElementById('reportBtn').classList.toggle('hidden', false);
    document.getElementById('templateBtn').classList.toggle('hidden', currentUser.role !== 'manager');
    document.getElementById('automationBtn').classList.toggle('hidden', currentUser.role !== 'manager');
    const quickAdd = document.getElementById('quickAddWrap');
    if (quickAdd) quickAdd.style.display = 'flex';
    document.getElementById('searchBtn').style.display = 'inline-block';
    renderFilterBar();
    renderSavedViewsBar();
  } else {
    document.getElementById('login').style.display = 'flex';
    document.getElementById('app').classList.remove('active');
    const quickAdd = document.getElementById('quickAddWrap');
    if (quickAdd) quickAdd.style.display = 'none';
    document.getElementById('searchBtn').style.display = 'none';
    renderFilterBar();
  }
}

function getTaskCount(listId, assigneeEmail) {
  return tasks.filter(t => t.listId === listId && (!assigneeEmail || t.assignee === assigneeEmail || (t.assignees && t.assignees.includes(assigneeEmail)))).length;
}

function renderSidebar() {
  const tree = document.getElementById('sidebarTree');
  tree.innerHTML = '';
  const isManager = currentUser && currentUser.role === 'manager';
  const studentEntries = isManager
    ? Object.entries(userMap).filter(([_, u]) => u.role === 'student').map(([email, u]) => ({ name: u.name, email }))
    : [{ name: currentUser.name, email: currentUser.email }];
  studentEntries.forEach(({ name, email }) => {
    const section = document.createElement('div');
    section.className = 'student-section';
    const spaces = getStudentSpaces(email);
    spaces.forEach(space => {
      const spaceEl = document.createElement('div');
      spaceEl.className = 'tree-space';
      const spaceHeader = document.createElement('div');
      spaceHeader.className = 'space-header';
      spaceHeader.innerHTML = '<div class="space-name">' + escapeHtml(space.name) + '</div>';
      if (isManager || email === currentUser.email) {
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'space-add-btn';
        addBtn.innerHTML = '&#43;';
        addBtn.title = 'Add folder to ' + space.name + ' for ' + name;
        addBtn.addEventListener('click', () => promptAddFolderToSpace(space.id, email));
        spaceHeader.appendChild(addBtn);
      }
      spaceEl.appendChild(spaceHeader);
      const folderContainer = document.createElement('div');
      folderContainer.className = 'tree-folders';
      (space.folders || []).forEach(folder => renderFolder(folder, folderContainer, email, isManager || email === currentUser.email));
      spaceEl.appendChild(folderContainer);
      section.appendChild(spaceEl);
    });
    tree.appendChild(section);
  });
}

function renderFolder(folder, parentEl, assigneeEmail, canManage) {
  const isOpen = expandedFolders.has(folder.id);
  const folderEl = document.createElement('div');
  folderEl.className = 'tree-folder';

  const row = document.createElement('div');
  row.className = 'folder-row';
  row.dataset.folder = folder.id;
  row.innerHTML = '<span class="chevron">' + (isOpen ? '&#9662;' : '&#9656;') + '</span>' +
    '<span class="folder-icon" aria-hidden="true"></span>' +
    '<span class="folder-name">' + escapeHtml(folder.name) + '</span>';
  if (canManage) {
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'menu-btn';
    menuBtn.innerHTML = '&#x22EE;';
    menuBtn.title = 'Actions';
    menuBtn.addEventListener('click', e => { e.stopPropagation(); toggleDropdown(menuBtn, 'folder', folder.id, canManage); });
    row.appendChild(menuBtn);
  }
  row.addEventListener('click', e => { if (e.target.closest('.menu-btn, .dropdown-menu')) return; toggleFolder(folder.id); });
  folderEl.appendChild(row);

  const body = document.createElement('div');
  body.className = 'folder-body' + (isOpen ? ' open' : '');
  const childFolders = document.createElement('div');
  childFolders.className = 'folder-children';
  (folder.folders || []).forEach(sub => renderFolder(sub, childFolders, assigneeEmail, canManage));
  body.appendChild(childFolders);

  const listContainer = document.createElement('div');
  listContainer.className = 'tree-lists' + (isOpen ? ' open' : '');
  (folder.lists || []).forEach(list => {
    const listRow = document.createElement('div');
    listRow.className = 'list-row' + (activeListId === list.id ? ' active' : '');
    listRow.innerHTML = '<span class="list-name">' + escapeHtml(list.name) + '</span>' +
      '<span class="count">' + getTaskCount(list.id, assigneeEmail) + '</span>';
    if (canManage) {
      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'menu-btn';
      menuBtn.innerHTML = '&#x22EE;';
      menuBtn.title = 'Actions';
      menuBtn.addEventListener('click', e => { e.stopPropagation(); toggleDropdown(menuBtn, 'list', list.id, canManage); });
      listRow.appendChild(menuBtn);
    }
    listRow.addEventListener('click', e => { if (e.target.closest('.menu-btn, .dropdown-menu')) return; selectList(list.id); });
    listContainer.appendChild(listRow);
  });
  body.appendChild(listContainer);
  folderEl.appendChild(body);
  parentEl.appendChild(folderEl);
}

function onFolderAction(action, folderId) {
  if (action === 'add-subfolder') promptAddSubfolder(folderId);
  else if (action === 'add-list') promptAddListToFolder(folderId);
  else if (action === 'rename-folder') renameFolder(folderId);
  else if (action === 'delete-folder') deleteFolder(folderId);
}

function onListAction(action, listId) {
  if (action === 'rename-list') renameList(listId);
  else if (action === 'delete-list') deleteList(listId);
}

function closeAllDropdowns() {
  document.querySelectorAll('.dropdown-menu').forEach(d => d.remove());
  document.querySelectorAll('.menu-btn.active').forEach(b => b.classList.remove('active'));
}

// Mobile sidebar drawer
function openMobileSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebarBackdrop');
  if (sb) sb.classList.add('open');
  if (bd) bd.classList.add('open');
}
function closeMobileSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebarBackdrop');
  if (sb) sb.classList.remove('open');
  if (bd) bd.classList.remove('open');
}

function toggleDropdown(btn, type, id, canManage) {
  if (btn.classList.contains('active')) {
    closeAllDropdowns();
    return;
  }
  closeAllDropdowns();
  btn.classList.add('active');
  const dropdown = document.createElement('div');
  dropdown.className = 'dropdown-menu';
  dropdown.addEventListener('click', e => e.stopPropagation());
  const items = type === 'folder' ? [
    { action: 'add-subfolder', label: 'Add Subfolder' },
    { action: 'add-list', label: 'Add List' },
    { action: 'rename-folder', label: 'Rename Folder' },
    ...(canManage ? [{ action: 'delete-folder', label: 'Delete Folder', danger: true }] : [])
  ] : [
    { action: 'rename-list', label: 'Rename List' },
    ...(canManage ? [{ action: 'delete-list', label: 'Delete List', danger: true }] : [])
  ];
  items.forEach(item => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'dropdown-item' + (item.danger ? ' danger' : '');
    el.textContent = item.label;
    el.addEventListener('click', e => {
      e.stopPropagation();
      closeAllDropdowns();
      if (type === 'folder') onFolderAction(item.action, id);
      else onListAction(item.action, id);
    });
    dropdown.appendChild(el);
  });
  const rect = btn.getBoundingClientRect();
  const width = 180;
  dropdown.style.top = (rect.bottom + 4) + 'px';
  dropdown.style.left = Math.max(4, Math.min(window.innerWidth - width - 4, rect.right - width)) + 'px';
  document.body.appendChild(dropdown);
}

function toggleFolder(folderId) {
  if (expandedFolders.has(folderId)) expandedFolders.delete(folderId);
  else expandedFolders.add(folderId);
  renderSidebar();
}

function setPageHeading(title, crumb) {
  const titleEl = document.getElementById('pageTitle');
  const crumbEl = document.getElementById('pageBreadcrumb');
  if (titleEl && title != null) titleEl.textContent = title;
  if (crumbEl && crumb != null) crumbEl.textContent = crumb;
  const shown = (titleEl && titleEl.textContent.trim()) || 'Home Schooling Hub';
  document.title = shown + ' · Home Schooling Hub';
}

function listHeading(listId) {
  const found = findList(listId);
  if (!found) return;
  const path = [found.space.name]
    .concat(found.ancestors.map(f => f.name), [found.folder.name, found.list.name])
    .join(' / ');
  setPageHeading(found.list.name, path);
}

function selectList(listId) {
  activeListId = listId;
  listHeading(listId);
  switchView('list');
  closeMobileSidebar();
}

function toISODate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function addDays(d, days) { const r = new Date(d); r.setDate(r.getDate() + days); return r; }
function addMonths(d, m) { const r = new Date(d); r.setMonth(r.getMonth() + m); return r; }
function startOfWeek(d) { const r = new Date(d.getFullYear(), d.getMonth(), d.getDate()); r.setDate(r.getDate() - r.getDay()); return r; }

function formatDateTime(date, time) {
  if (!date) return '—';
  return time ? date + ' at ' + time : date;
}

function parseTimeToMinutes(t) {
  if (!t) return null;
  const m = String(t).match(/^([0-9]{1,2}):([0-9]{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

function formatHourLabel(h) {
  const h12 = h % 12 || 12;
  return h12 + (h < 12 ? 'am' : 'pm');
}

function formatTime12(hhmm) {
  if (!hhmm) return '';
  const m = String(hhmm).match(/^([0-9]{1,2}):([0-9]{2})$/);
  if (!m) return hhmm;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const h12 = h % 12 || 12;
  return h12 + ':' + String(min).padStart(2, '0') + (h < 12 ? 'am' : 'pm');
}

function getDayTaskRanges(dateStr, visibleTasks) {
  const ranges = [];
  visibleTasks.forEach(task => {
    const start = task.startDate || task.dueDate;
    const end = task.dueDate || task.startDate;
    if (!start || !end || dateStr < start || dateStr > end) return;
    const isStart = dateStr === start;
    const isEnd = dateStr === end;
    const startT = parseTimeToMinutes(task.startTime);
    const dueT = parseTimeToMinutes(task.dueTime);
    let startMins = 0;
    let endMins = 24 * 60;
    let allDay = false;
    if (isStart && startT !== null) startMins = startT;
    if (isEnd && dueT !== null) endMins = dueT;
    if (!isStart && !isEnd) allDay = true;
    if (isStart && isEnd && startT === null && dueT === null) allDay = true;
    if (isStart && isEnd && startT === null && dueT !== null) startMins = Math.max(0, dueT - 60);
    if (isStart && isEnd && startT !== null && dueT === null) endMins = Math.min(24 * 60, startT + 60);
    if (isStart && !isEnd && startT === null) { startMins = 0; endMins = 24 * 60; allDay = true; }
    if (!isStart && isEnd && dueT === null) { startMins = 0; endMins = 24 * 60; allDay = true; }
    if (endMins <= startMins) endMins = startMins + 60;
    if (allDay) { startMins = 0; endMins = 24 * 60; }
    ranges.push({ task, startMins, endMins, allDay });
  });
  return ranges;
}

function createTimeEvent(task, startMins, endMins, allDay) {
  const el = document.createElement('div');
  const color = getListColor(task.listId, task.assignee);
  el.className = 'calendar-event' + (allDay ? ' all-day' : '');
  el.style.backgroundColor = color.bg;
  el.style.borderLeftColor = color.border;
  el.style.color = color.fg;
  el.addEventListener('click', () => openTask(task.id));
  const startStr = formatTime12(task.startTime);
  const endStr = formatTime12(task.dueTime);
  let time = '';
  if (startStr && endStr) time = startStr + ' – ' + endStr;
  else if (startStr || endStr) time = (startStr || endStr);
  const snippet = (task.notes ? task.notes : (task.desc || '')).substring(0, 60);
  const full = (task.notes ? task.notes : (task.desc || ''));
  const noteText = full.length > 60 ? snippet + '…' : snippet;
  el.innerHTML = '<strong>' + escapeHtml(task.title) + lessonDocBadge(task.id) + '</strong>' +
    (time ? '<div class="event-time">' + time + '</div>' : '') +
    (noteText ? '<div class="event-desc">' + escapeHtml(noteText) + '</div>' : '');
  if (!allDay) {
    const top = (startMins / 60) * 50;
    const height = Math.max(30, ((endMins - startMins) / 60) * 50);
    el.style.top = top + 'px';
    el.style.height = height + 'px';
  }
  return el;
}

function positionEvents(events) {
  if (events.length < 2) return;
  const sorted = events.slice().sort((a, b) => a.startMins - b.startMins || a.endMins - b.endMins);
  const clusters = [];
  let current = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const e = sorted[i];
    const lastEnd = Math.max(...current.map(x => x.endMins));
    if (e.startMins < lastEnd) {
      current.push(e);
    } else {
      clusters.push(current);
      current = [e];
    }
  }
  clusters.push(current);
  clusters.forEach(cluster => {
    const colEnd = [];
    cluster.forEach(e => {
      let col = colEnd.findIndex(end => end <= e.startMins);
      if (col === -1) { col = colEnd.length; colEnd.push(e.endMins); }
      else { colEnd[col] = e.endMins; }
      e._col = col;
    });
    const maxCol = Math.max(1, colEnd.length);
    cluster.forEach(e => {
      e.el.style.left = 'calc(' + (e._col / maxCol * 100).toFixed(4) + '% + 2px)';
      e.el.style.width = 'calc(' + (100 / maxCol).toFixed(4) + '% - 4px)';
      e.el.style.right = 'auto';
    });
  });
}

function escapeHtml(s) {
  return String(s == null ? '' : s).split('').map(c => {
    if (c === '&') return '&amp;';
    if (c === '<') return '&lt;';
    if (c === '>') return '&gt;';
    if (c === '"') return '&quot;';
    if (c === "'") return '&#39;';
    return c;
  }).join('');
}

function renderBoard() {
  _listColorCache = null;
  const board = document.getElementById('boardColumns');
  board.innerHTML = '';
  if (!activeListId) return;
  statuses.forEach(status => {
    const col = document.createElement('div');
    col.className = 'column';
    col.dataset.status = status;
    const list = document.createElement('div');
    list.className = 'tasks';
    const filtered = getFilteredTasks().filter(t => t.listId === activeListId && t.status === status);
    col.innerHTML = '<h3><span>' + escapeHtml(status) + '</span><span class="col-count">' + filtered.length + '</span></h3>';
    if (filtered.length === 0) {
      list.innerHTML = '<div class="empty">No tasks</div>';
    } else {
      filtered.forEach(task => {
        const el = document.createElement('div');
        el.className = 'task';
        el.dataset.id = task.id;
        el.draggable = true;
        const color = getListColor(task.listId, task.assignee);
        el.style.borderLeft = '3px solid ' + color.border;
        const priorityClass = 'priority-' + task.priority.toLowerCase();
        const subtaskInfo = task.subtasks && task.subtasks.length
          ? ' &bull; ' + task.subtasks.filter(s => s.done).length + '/' + task.subtasks.length + ' subtasks'
          : '';
        const repeatBadge = task.repeat ? ' <span class="repeat-badge">' + escapeHtml(task.repeat) + '</span>' : '';
        el.innerHTML = '<div class="task-title">' + escapeHtml(task.title) + '</div>' +
          '<div class="task-meta">' +
          '<span>Assignee: ' + (userMap[task.assignee]?.name || task.assignee) + '</span>' +
          '<span>Due: ' + formatDateTime(task.dueDate, task.dueTime) + '</span>' +
          '<span><span class="badge ' + priorityClass + '">' + task.priority + '</span>' + repeatBadge + (task.notes ? ' &bull; Notes' : '') + subtaskInfo + '</span>' +
          '</div>' +
          '<div class="task-move-mobile"><select class="move-select" aria-label="Move to status"><option value="">Move\u2026</option>' +
          statuses.map(s => '<option value="' + escapeHtml(s) + '"' + (s === task.status ? ' disabled' : '') + '>' + escapeHtml(s) + '</option>').join('') +
          '</select></div>';
        el.addEventListener('click', e => { if (e.target.closest('.move-select')) return; openTask(task.id); });
        el.addEventListener('dragstart', e => {
          el.classList.add('dragging');
          e.dataTransfer.setData('text/plain', task.id);
          e.dataTransfer.effectAllowed = 'move';
        });
        el.addEventListener('dragend', () => { el.classList.remove('dragging'); });
        const moveSel = el.querySelector('.move-select');
        if (moveSel) {
          moveSel.addEventListener('change', e => {
            e.stopPropagation();
            const newStatus = e.target.value;
            if (!newStatus || newStatus === task.status) return;
            const editable = currentUser.role === 'manager' || (task.assignees && task.assignees.includes(currentUser.email));
            if (!editable) { renderBoard(); return; }
            task.status = newStatus;
            addActivity(task, 'status changed to ' + newStatus + ' via move menu');
            saveTasks();
            syncTaskToSupabase(task);
            renderBoard();
            renderSidebar();
          });
        }
        list.appendChild(el);
      });
    }
    // Drop zone for status change
    col.addEventListener('dragover', e => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', () => { col.classList.remove('drag-over'); });
    col.addEventListener('drop', e => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const taskId = e.dataTransfer.getData('text/plain');
      if (!taskId) return;
      const task = tasks.find(t => t.id === taskId);
      if (!task || task.status === status) return;
      const editable = currentUser.role === 'manager' || (task.assignees && task.assignees.includes(currentUser.email));
      if (!editable) return;
      task.status = status;
      addActivity(task, 'status changed to ' + status + ' via drag-and-drop');
      saveTasks();
      syncTaskToSupabase(task);
      renderBoard();
      renderSidebar();
    });
    col.appendChild(list);
    board.appendChild(col);
  });
}

// True once the server has the lesson.
function upsertTaskRow(task) {
  return task ? taskSync.save(task.id, task) : Promise.resolve(false);
}

function syncTaskToSupabase(task) {
  if (task) taskSync.save(task.id, task);
}

async function loadLessonDocumentLinks() {
  const [docs, files] = await Promise.all([
    selectAll('hs_lesson_documents', 'task_id, document_id', ['task_id', 'document_id']),
    selectAll('hs_lesson_files', 'task_id, file_id', ['task_id', 'file_id']),
  ]);
  if (docs.error) console.error('Lesson links failed', docs.error);
  else lessonDocLinks = docs.data || [];
  if (files.error) console.error('File lesson links failed', files.error);
  else lessonFileLinks = files.data || [];
}

const LESSON_DOC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h7l5 5V20a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 20V5A1.5 1.5 0 0 1 7 3.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 3.8V9h5.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';

function lessonDocBadge(taskId) {
  const docs = window.HSLessonLinks ? HSLessonLinks.countForTask(lessonDocLinks, taskId) : 0;
  const files = window.HSLessonLinks ? HSLessonLinks.countForTask(lessonFileLinks.map(link => ({ task_id: link.task_id, document_id: link.file_id })), taskId) : 0;
  const count = docs + files;
  if (!count) return '';
  const parts = [];
  if (docs) parts.push(docs === 1 ? '1 document' : docs + ' documents');
  if (files) parts.push(files === 1 ? '1 file' : files + ' files');
  return '<span class="doc-count" title="' + parts.join(', ') + '">' + LESSON_DOC_ICON + '<span>' + count + '</span></span>';
}

function renderList() {
  _listColorCache = null;
  const wrap = document.getElementById('listTableWrap');
  wrap.innerHTML = '';
  if (!activeListId) {
    wrap.innerHTML = '<div class="empty">Select a list from the sidebar to view tasks in a table.</div>';
    return;
  }
  const filtered = getFilteredTasks().filter(t => t.listId === activeListId);
  // Add group-by bar
  const groupBar = document.createElement('div');
  groupBar.className = 'group-by-bar';
  groupBar.innerHTML = '<label for="groupBySelect">Group by</label><select id="groupBySelect"><option value="none">None</option><option value="status"' + (listGroupBy === 'status' ? ' selected' : '') + '>Status</option><option value="priority"' + (listGroupBy === 'priority' ? ' selected' : '') + '>Priority</option><option value="assignee"' + (listGroupBy === 'assignee' ? ' selected' : '') + '>Assignee</option></select>';
  wrap.appendChild(groupBar);
  groupBar.querySelector('#groupBySelect').addEventListener('change', e => { listGroupBy = e.target.value; renderList(); });
  if (listGroupBy === 'none') {
    const sorted = sortListTasks(filtered);
    wrap.appendChild(buildListTable(sorted));
  } else {
    // Group tasks
    const groups = {};
    filtered.forEach(t => {
      let key;
      if (listGroupBy === 'status') key = t.status;
      else if (listGroupBy === 'priority') key = t.priority;
      else if (listGroupBy === 'assignee') key = userMap[t.assignee]?.name || t.assignee || 'Unassigned';
      if (!groups[key]) groups[key] = [];
      groups[key].push(t);
    });
    const groupOrder = listGroupBy === 'status' ? statuses : listGroupBy === 'priority' ? priorities : Object.keys(groups).sort();
    groupOrder.forEach(key => {
      if (!groups[key]) return;
      const groupDiv = document.createElement('div');
      groupDiv.className = 'list-group' + (collapsedGroups.has(key) ? ' collapsed' : '');
      const header = document.createElement('div');
      header.className = 'list-group-header';
      header.innerHTML = '<span class="list-group-toggle">' + (collapsedGroups.has(key) ? '&#9656;' : '&#9662;') + '</span> ' + escapeHtml(key) + ' <span class="count">' + groups[key].length + '</span>';
      header.addEventListener('click', () => {
        if (collapsedGroups.has(key)) collapsedGroups.delete(key); else collapsedGroups.add(key);
        renderList();
      });
      groupDiv.appendChild(header);
      const sorted = sortListTasks(groups[key]);
      groupDiv.appendChild(buildListTable(sorted));
      wrap.appendChild(groupDiv);
    });
  }
}

function buildListTable(sorted) {
  if (sorted.length === 0) return document.createElement('div');
  const table = document.createElement('table');
  table.className = 'list-table';
  const cols = [
    { key: 'title', label: 'Title' },
    { key: 'status', label: 'Status' },
    { key: 'priority', label: 'Priority' },
    { key: 'assignee', label: 'Assignee' },
    { key: 'startDate', label: 'Start' },
    { key: 'dueDate', label: 'Due' },
    { key: 'subtasks', label: 'Subtasks' }
  ];
  const thead = document.createElement('thead');
  const tr = document.createElement('tr');
  cols.forEach(col => {
    const th = document.createElement('th');
    th.textContent = col.label;
    if (listSortCol === col.key) {
      th.innerHTML = col.label + ' <span class="sort-arrow">' + (listSortDir === 'asc' ? '&#9652;' : '&#9662;') + '</span>';
    }
    th.addEventListener('click', () => {
      if (listSortCol === col.key) listSortDir = listSortDir === 'asc' ? 'desc' : 'asc';
      else { listSortCol = col.key; listSortDir = 'asc'; }
      renderList();
    });
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  sorted.forEach(task => {
    const row = document.createElement('tr');
    row.addEventListener('click', () => openTask(task.id));
    const color = getListColor(task.listId, task.assignee);
    const statusColors = { 'Planned': 'var(--status-planned)', 'Delayed': 'var(--status-delayed)', 'In Progress': 'var(--status-progress)', 'Cancelled': 'var(--status-cancelled)', 'Completed': 'var(--status-done)' };
    const subtaskCount = (task.subtasks || []).length;
    const subtaskDone = (task.subtasks || []).filter(s => s.done).length;
    const tagsHtml = (task.tags || []).map(tag => '<span class="tag" style="background:' + getTagColor(tag) + '22;color:' + getTagColor(tag) + ';font-size:9px">' + escapeHtml(tag) + '</span>').join('');
    const attIcon = (task.attachments && task.attachments.length) ? ' &#128206;' : '';
    row.innerHTML =
      '<td class="title-cell" style="border-left:3px solid ' + color.border + '">' + escapeHtml(task.title) + tagsHtml + attIcon +
        (task.repeat ? ' <span class="repeat-badge">' + escapeHtml(task.repeat) + '</span>' : '') +
        (subtaskCount ? '<div class="subtask-indicator">' + subtaskDone + '/' + subtaskCount + ' subtasks done</div>' : '') +
      '</td>' +
      '<td class="status-cell"><span class="status-dot" style="background:' + (statusColors[task.status] || 'var(--status-cancelled)') + '"></span>' + escapeHtml(task.status) + '</td>' +
      '<td><span class="badge priority-' + task.priority.toLowerCase() + '">' + task.priority + '</span></td>' +
      '<td>' + escapeHtml(userMap[task.assignee]?.name || task.assignee || '—') + '</td>' +
      '<td>' + formatDateTime(task.startDate, task.startTime) + '</td>' +
      '<td>' + formatDateTime(task.dueDate, task.dueTime) + '</td>' +
      '<td>' + (subtaskCount ? subtaskDone + '/' + subtaskCount : '—') + '</td>';
    tbody.appendChild(row);
  });
  table.appendChild(tbody);
  return table;
}

function sortListTasks(arr) {
  const sorted = arr.slice();
  const dir = listSortDir === 'asc' ? 1 : -1;
  sorted.sort((a, b) => {
    let av, bv;
    if (listSortCol === 'title') { av = a.title || ''; bv = b.title || ''; }
    else if (listSortCol === 'status') { av = a.status || ''; bv = b.status || ''; }
    else if (listSortCol === 'priority') {
      const order = { High: 0, Medium: 1, Low: 2, Optional: 3 };
      av = order[a.priority] ?? 9; bv = order[b.priority] ?? 9;
    }
    else if (listSortCol === 'assignee') { av = a.assignee || ''; bv = b.assignee || ''; }
    else if (listSortCol === 'startDate') { av = (a.startDate || '') + (a.startTime || ''); bv = (b.startDate || '') + (b.startTime || ''); }
    else if (listSortCol === 'dueDate') { av = (a.dueDate || '') + (a.dueTime || ''); bv = (b.dueDate || '') + (b.dueTime || ''); }
    else if (listSortCol === 'subtasks') { av = (a.subtasks || []).filter(s => s.done).length; bv = (b.subtasks || []).filter(s => s.done).length; }
    else { av = ''; bv = ''; }
    if (typeof av === 'string') return av.localeCompare(bv) * dir;
    return (av - bv) * dir;
  });
  return sorted;
}

function renderGantt() {
  _listColorCache = null;
  const container = document.getElementById('ganttContainer');
  container.innerHTML = '';
  setPageHeading('Gantt', 'Timeline');
  const filtered = currentUser.role === 'manager' ? getFilteredTasks() : getFilteredTasks().filter(t => t.assignee === currentUser.email || (t.assignees && t.assignees.includes(currentUser.email)));
  // Determine date range: 14 days starting from the earliest task start date or today
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let startDate = new Date(today);
  startDate.setDate(startDate.getDate() - 3);
  const days = 21;
  const gantt = document.createElement('div');
  gantt.className = 'gantt-container';
  // Header
  const header = document.createElement('div');
  header.className = 'gantt-header';
  header.innerHTML = '<div class="gantt-task-col-header">Task</div>';
  const timelineHeader = document.createElement('div');
  timelineHeader.className = 'gantt-timeline-header';
  for (let i = 0; i < days; i++) {
    const d = addDays(startDate, i);
    const dateStr = toISODate(d);
    const isWeekend = d.getDay() === 0 || d.getDay() === 6;
    const isToday = dateStr === toISODate(new Date());
    const dayHeader = document.createElement('div');
    dayHeader.className = 'gantt-day-header' + (isWeekend ? ' weekend' : '') + (isToday ? ' today' : '');
    dayHeader.innerHTML = '<div class="dow">' + DAY_NAMES[d.getDay()] + '</div><div class="date">' + d.getDate() + '</div>';
    timelineHeader.appendChild(dayHeader);
  }
  header.appendChild(timelineHeader);
  gantt.appendChild(header);
  // Rows
  const tasksWithDates = filtered.filter(t => t.startDate || t.dueDate);
  if (tasksWithDates.length === 0) {
    container.innerHTML = '<div class="empty">No tasks with dates to display on the Gantt chart.</div>';
    return;
  }
  tasksWithDates.forEach(task => {
    const row = document.createElement('div');
    row.className = 'gantt-row';
    const label = document.createElement('div');
    label.className = 'gantt-task-label';
    label.textContent = task.title;
    label.addEventListener('click', () => openTask(task.id));
    row.appendChild(label);
    const barArea = document.createElement('div');
    barArea.className = 'gantt-bar-area';
    // Grid lines
    for (let i = 0; i < days; i++) {
      const line = document.createElement('div');
      line.className = 'gantt-grid-line';
      line.style.left = (i / days * 100) + '%';
      barArea.appendChild(line);
    }
    const taskStart = task.startDate || task.dueDate;
    const taskEnd = task.dueDate || task.startDate;
    if (taskStart && taskEnd) {
      const startD = new Date(taskStart);
      startD.setHours(0, 0, 0, 0);
      const endD = new Date(taskEnd);
      endD.setHours(0, 0, 0, 0);
      const startOffset = Math.round((startD - startDate) / (24 * 60 * 60 * 1000));
      const endOffset = Math.round((endD - startDate) / (24 * 60 * 60 * 1000));
      const barStart = Math.max(0, startOffset);
      const barEnd = Math.min(days - 1, endOffset);
      if (barEnd >= barStart) {
        const left = (barStart / days * 100);
        const width = ((barEnd - barStart + 1) / days * 100);
        const color = getListColor(task.listId, task.assignee);
        const bar = document.createElement('div');
        bar.className = 'gantt-bar';
        bar.style.left = left + '%';
        bar.style.width = width + '%';
        bar.style.backgroundColor = color.bar || color.border;
        bar.textContent = task.title;
        bar.addEventListener('click', () => openTask(task.id));
        barArea.appendChild(bar);
      }
    }
    row.appendChild(barArea);
    gantt.appendChild(row);
  });
  container.appendChild(gantt);
}

function buildSpaceOptions() {
  return getAllSpaces().map(s => ({ value: s.id, label: s.name }));
}

function buildCategoryOptions(spaceId) {
  const space = getAllSpaces().find(s => s.id === spaceId);
  if (!space) return [];
  const options = [];
  (function walk(folders, depth) {
    (folders || []).forEach(f => {
      options.push({ value: f.id, label: (depth > 0 ? '\u2014 '.repeat(depth) : '') + f.name });
      walk(f.folders, depth + 1);
    });
  })(space.folders, 0);
  return options;
}

function buildListOptionsForCategory(spaceId, folderId) {
  const space = getAllSpaces().find(s => s.id === spaceId);
  if (!space) return [];
  function walk(folders) {
    for (const folder of (folders || [])) {
      if (folder.id === folderId) {
        return (folder.lists || []).map(l => ({ value: l.id, label: l.name }));
      }
      const found = walk(folder.folders);
      if (found) return found;
    }
    return null;
  }
  const found = walk(space.folders);
  if (found) return found;
  return (space.lists || []).map(l => ({ value: l.id, label: l.name }));
}

function buildListOptions() {
  const opts = [];
  getAllSpaces().forEach(space => {
    addFolderListOptions(space.folders, [space.name], opts);
  });
  return opts;
}

function addFolderListOptions(folders, path, opts) {
  for (const folder of (folders || [])) {
    const folderPath = path.concat(folder.name);
    for (const list of (folder.lists || [])) {
      opts.push({ value: list.id, label: folderPath.concat(list.name).join(' / ') });
    }
    addFolderListOptions(folder.folders, folderPath, opts);
  }
}

function openTask(id, options) {
  // Students get the lesson page. "Edit details" there opens this form.
  if (id && currentUser.role === 'student' && !(options && options.edit) && tasks.some(t => t.id === id)) {
    HSSchool.openLesson(id);
    return;
  }
  const task = id ? tasks.find(t => t.id === id) : null;
  const isManager = currentUser.role === 'manager';
  const canEdit = canEditTask(task);
  // Students can create new tasks (in their own lists) — not just manager
  const canCreate = isManager || currentUser.role === 'student';
  document.getElementById('modalTitle').textContent = task ? 'Edit lesson' : 'New lesson';
  // Delete: manager can delete any; students can delete their own
  document.getElementById('deleteTaskBtn').classList.toggle('hidden', !(canEdit && task));
  document.getElementById('printNotesBtn').classList.toggle('hidden', !task);
  document.getElementById('duplicateTaskBtn').classList.toggle('hidden', !task);

  const currentListId = task ? task.listId : activeListId;
  const allSpaces = getAllSpaces();
  const currentSpaceId = getListSpaceId(currentListId) || (allSpaces[0] && allSpaces[0].id);
  const currentFolderId = getListFolderId(currentListId) || null;

  fillSelect('tSpace', buildSpaceOptions(), currentSpaceId);
  fillSelect('tCategory', buildCategoryOptions(currentSpaceId), currentFolderId);
  fillSelect('tList', buildListOptionsForCategory(currentSpaceId, currentFolderId), currentListId);
  fillSelect('tStatus', statuses, (task && statuses.includes(task.status)) ? task.status : 'Planned');
  fillSelect('tPriority', priorities, (task && priorities.includes(task.priority)) ? task.priority : 'Medium');
  document.getElementById('tRepeat').value = task ? (task.repeat || '') : '';

  const tSpace = document.getElementById('tSpace');
  const tCategory = document.getElementById('tCategory');
  const tList = document.getElementById('tList');
  tSpace.onchange = () => {
    const sp = tSpace.value;
    const cats = buildCategoryOptions(sp);
    fillSelect('tCategory', cats, cats[0] && cats[0].value);
    const lists = buildListOptionsForCategory(sp, tCategory.value);
    fillSelect('tList', lists, lists[0] && lists[0].value);
  };
  tCategory.onchange = () => {
    const lists = buildListOptionsForCategory(tSpace.value, tCategory.value);
    fillSelect('tList', lists, lists[0] && lists[0].value);
  };

  document.getElementById('tTitle').value = task ? task.title : '';
  document.getElementById('tStartDate').value = task ? (task.startDate || '') : '';
  document.getElementById('tStartTime').value = task ? (task.startTime || '') : '';
  document.getElementById('tDueDate').value = task ? (task.dueDate || '') : '';
  document.getElementById('tDueTime').value = task ? (task.dueTime || '') : '';
  document.getElementById('tDesc').value = task ? task.desc : '';
  document.getElementById('tNotes').value = task ? task.notes : '';
  document.getElementById('tReminder').value = task ? String(task.reminder || 0) : '0';

  // Students editing their own tasks can edit all fields.
  // Students creating new tasks can edit all fields.
  // Assignee field: students can only assign to themselves (locked).
  const fieldsEnabled = canEdit || canCreate;
  ['tTitle','tSpace','tCategory','tList','tPriority','tRepeat','tStartDate','tStartTime','tDueDate','tDueTime','tDesc'].forEach(id => {
    document.getElementById(id).disabled = !fieldsEnabled;
  });
  // Assignee: manager picks from the directory; students stay assigned to themselves.
  renderAssigneePicker(initialAssignees(task, isManager), !isManager || !fieldsEnabled);
  document.getElementById('tStatus').disabled = !fieldsEnabled;
  document.getElementById('tNotes').disabled = !fieldsEnabled;
  document.getElementById('tReminder').disabled = !fieldsEnabled;
  document.getElementById('saveTaskBtn').style.display = fieldsEnabled ? 'inline-block' : 'none';

  // Reset to details tab
  switchModalTab('details');

  // Render subtasks
  renderSubtasks(task);
  // Render comments
  renderComments(task);
  // Render activity log
  renderActivityLog(task);
  // Render time tracking
  renderTimeTrack(task);
  // Render dependencies
  renderDependencies(task);
  // Render custom fields
  renderCustomFields(task);
  // Render tags
  renderTagsInput(task);
  // Render attendance
  renderAttendance(task);
  // Render attachments
  renderAttachments(task);
  // Update share link
  updateShareLink(task);
  // Update repeat preview
  updateRepeatPreview();

  document.getElementById('printNotesBtn').onclick = () => { if (task) printTaskNotes(task); };
  document.getElementById('duplicateTaskBtn').onclick = () => { if (task) duplicateTask(task); };
  document.getElementById('shareTaskBtn').classList.toggle('hidden', !task);
  document.getElementById('modal').dataset.id = id || '';
  modalOpenedWith = task ? { id, values: {
    title: task.title, desc: task.desc, notes: task.notes, status: document.getElementById('tStatus').value,
    priority: document.getElementById('tPriority').value, startDate: task.startDate || '', startTime: task.startTime || '',
    dueDate: task.dueDate || '', dueTime: task.dueTime || '', repeat: task.repeat || '', reminder: Number(task.reminder) || 0,
    listId: document.getElementById('tList').value,
  } } : null;
  document.getElementById('lessonPageBtn').classList.toggle('hidden', !task);
  renderLessonDocuments(task);
  document.getElementById('modal').classList.add('active');
}

function switchModalTab(tab) {
  activeModalTab = tab;
  document.querySelectorAll('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.modal-tab-content').forEach(c => c.classList.toggle('active', c.id === 'tab-' + tab));
}

document.querySelectorAll('.modal-tab').forEach(tab => {
  tab.addEventListener('click', () => switchModalTab(tab.dataset.tab));
});

function renderSubtasks(task) {
  const list = document.getElementById('subtaskList');
  const progress = document.getElementById('subtaskProgress');
  const barFill = document.getElementById('subtaskBarFill');
  list.innerHTML = '';
  const subtasks = (task && task.subtasks) || [];
  const done = subtasks.filter(s => s.done).length;
  const pct = subtasks.length ? Math.round(done / subtasks.length * 100) : 0;
  progress.textContent = subtasks.length ? done + ' / ' + subtasks.length + ' completed (' + pct + '%)' : 'No subtasks yet';
  barFill.style.width = pct + '%';
  barFill.style.background = pct === 100 ? 'var(--success)' : 'var(--primary)';
  subtasks.forEach((st, idx) => {
    const item = document.createElement('div');
    item.className = 'subtask-item' + (st.done ? ' done' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = st.done;
    cb.addEventListener('change', () => {
      st.done = cb.checked;
      saveTasks();
      if (task) syncTaskToSupabase(task);
      renderSubtasks(task);
    });
    const text = document.createElement('span');
    text.className = 'subtask-text';
    text.textContent = st.text;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'subtask-del';
    del.innerHTML = '&times;';
    del.addEventListener('click', () => {
      task.subtasks.splice(idx, 1);
      saveTasks();
      if (task) syncTaskToSupabase(task);
      renderSubtasks(task);
    });
    item.appendChild(cb);
    item.appendChild(text);
    item.appendChild(del);
    list.appendChild(item);
  });
  const addInput = document.getElementById('subtaskInput');
  addInput.value = '';
  addInput.disabled = !task;
  document.getElementById('subtaskAddBtn').disabled = !task;
}

function addSubtask() {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  const input = document.getElementById('subtaskInput');
  const text = input.value.trim();
  if (!text) return;
  if (!Array.isArray(task.subtasks)) task.subtasks = [];
  task.subtasks.push({ id: generateId(), text, done: false });
  saveTasks();
  syncTaskToSupabase(task);
  input.value = '';
  renderSubtasks(task);
}

document.getElementById('subtaskAddBtn').addEventListener('click', addSubtask);
document.getElementById('subtaskInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addSubtask(); } });

function renderComments(task) {
  const list = document.getElementById('commentList');
  list.innerHTML = '';
  const comments = (task && task.comments) || [];
  if (comments.length === 0) {
    list.innerHTML = '<div class="search-empty">No comments yet. Start the conversation below.</div>';
  }
  comments.forEach((c, idx) => {
    const item = document.createElement('div');
    item.className = 'comment-item';
    const author = userMap[c.author]?.name || c.author;
    const initials = author.split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase();
    const time = new Date(c.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const canDelete = c.author === currentUser.email || currentUser.role === 'manager';
    item.innerHTML =
      '<div class="comment-avatar">' + initials + '</div>' +
      '<div class="comment-body">' +
        '<span class="comment-author">' + escapeHtml(author) + '</span>' +
        '<span class="comment-time">' + time + '</span>' +
        '<div class="comment-text">' + escapeHtml(c.text) + '</div>' +
      '</div>';
    if (canDelete) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'comment-del';
      del.innerHTML = '&times;';
      del.addEventListener('click', () => {
        task.comments.splice(idx, 1);
        saveTasks();
        syncTaskToSupabase(task);
        renderComments(task);
      });
      item.appendChild(del);
    }
    list.appendChild(item);
  });
  const commentInput = document.getElementById('commentInput');
  commentInput.value = '';
  commentInput.disabled = !task;
  document.getElementById('commentAddBtn').disabled = !task;
}

function addComment() {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  const input = document.getElementById('commentInput');
  const text = input.value.trim();
  if (!text) return;
  if (!Array.isArray(task.comments)) task.comments = [];
  task.comments.push({ id: generateId(), author: currentUser.email, text, createdAt: new Date().toISOString() });
  saveTasks();
  syncTaskToSupabase(task);
  input.value = '';
  renderComments(task);
}

document.getElementById('commentAddBtn').addEventListener('click', addComment);
document.getElementById('commentInput').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addComment(); } });

function renderTimeTrack(task) {
  const display = document.getElementById('timeTrackDisplay');
  const minutes = task ? (task.timeLogged || 0) : 0;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  display.textContent = h + 'h ' + m + 'm';
  const startBtn = document.getElementById('timeTrackStart');
  const isRunning = timeTrackTaskId === (task && task.id);
  startBtn.textContent = isRunning ? 'Stop Timer' : 'Start Timer';
  startBtn.className = 'time-track-btn ' + (isRunning ? 'stop' : 'start');
  startBtn.disabled = !task;
  document.getElementById('timeTrackManual').disabled = !task;
  document.getElementById('timeTrackReset').disabled = !task || minutes === 0;
}

function startStopTimer() {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  if (timeTrackTaskId === task.id) {
    // Stop
    if (timeTrackStartTs) {
      const elapsed = Math.round((Date.now() - timeTrackStartTs) / 60000);
      task.timeLogged = (task.timeLogged || 0) + elapsed;
      saveTasks();
      syncTaskToSupabase(task);
    }
    clearInterval(timeTrackInterval);
    timeTrackInterval = null;
    timeTrackStartTs = null;
    timeTrackTaskId = null;
    renderTimeTrack(task);
  } else {
    timeTrackTaskId = task.id;
    timeTrackStartTs = Date.now();
    timeTrackInterval = setInterval(() => {
      const t = tasks.find(x => x.id === timeTrackTaskId);
      if (!t) { clearInterval(timeTrackInterval); timeTrackInterval = null; timeTrackTaskId = null; return; }
      const totalMin = (t.timeLogged || 0) + Math.round((Date.now() - timeTrackStartTs) / 60000);
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      document.getElementById('timeTrackDisplay').textContent = h + 'h ' + m + 'm';
    }, 5000);
    renderTimeTrack(task);
  }
}

document.getElementById('timeTrackStart').addEventListener('click', startStopTimer);
document.getElementById('timeTrackManual').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  task.timeLogged = (task.timeLogged || 0) + 15;
  saveTasks();
  syncTaskToSupabase(task);
  renderTimeTrack(task);
});
document.getElementById('timeTrackReset').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  if (!confirm('Reset logged time to zero?')) return;
  task.timeLogged = 0;
  saveTasks();
  syncTaskToSupabase(task);
  renderTimeTrack(task);
});

function renderDependencies(task) {
  const list = document.getElementById('depList');
  const select = document.getElementById('depSelect');
  list.innerHTML = '';
  select.innerHTML = '';
  if (!task) { select.disabled = true; document.getElementById('depAddBtn').disabled = true; return; }
  select.disabled = false;
  document.getElementById('depAddBtn').disabled = false;
  const deps = task.dependencies || [];
  // Show existing deps
  deps.forEach(depId => {
    const dep = tasks.find(t => t.id === depId);
    if (!dep) return;
    const row = document.createElement('div');
    row.className = 'dep-row ' + (dep.status === 'Completed' ? 'done' : 'blocked');
    row.innerHTML = '<span class="dep-title">' + escapeHtml(dep.title) + '</span><span class="dep-status">' + escapeHtml(dep.status) + '</span>';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'subtask-del';
    del.innerHTML = '&times;';
    del.addEventListener('click', () => {
      task.dependencies = task.dependencies.filter(d => d !== depId);
      saveTasks();
      syncTaskToSupabase(task);
      renderDependencies(task);
    });
    row.appendChild(del);
    list.appendChild(row);
  });
  if (deps.length === 0) {
    list.innerHTML = '<div class="search-empty">No dependencies. This task is not blocked by any other task.</div>';
  }
  // Populate select with other tasks
  const otherTasks = tasks.filter(t => t.id !== task.id && !deps.includes(t.id));
  const visibleOthers = currentUser.role === 'manager' ? otherTasks : otherTasks.filter(t => t.assignee === currentUser.email || (t.assignees && t.assignees.includes(currentUser.email)));
  const opt = document.createElement('option');
  opt.value = '';
  opt.textContent = '-- Select a task to add as dependency --';
  select.appendChild(opt);
  visibleOthers.forEach(t => {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = t.title;
    select.appendChild(o);
  });
}

document.getElementById('depAddBtn').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  const depId = document.getElementById('depSelect').value;
  if (!depId) return;
  if (!Array.isArray(task.dependencies)) task.dependencies = [];
  if (!task.dependencies.includes(depId)) task.dependencies.push(depId);
  saveTasks();
  syncTaskToSupabase(task);
  renderDependencies(task);
});

function renderCustomFields(task) {
  const list = document.getElementById('customFieldList');
  list.innerHTML = '';
  if (!task) return;
  const cf = task.customFields || {};
  Object.entries(cf).forEach(([name, value]) => {
    const row = document.createElement('div');
    row.className = 'custom-field-row';
    row.innerHTML =
      '<input class="cf-name" value="' + escapeHtml(name) + '" placeholder="Field name">' +
      '<input class="cf-value" value="' + escapeHtml(String(value)) + '" placeholder="Value">' +
      '<button type="button" class="cf-del">&times;</button>';
    const nameInput = row.querySelector('.cf-name');
    const valueInput = row.querySelector('.cf-value');
    const delBtn = row.querySelector('.cf-del');
    nameInput.addEventListener('change', () => {
      const newName = nameInput.value.trim();
      if (!newName || newName === name) { nameInput.value = name; return; }
      task.customFields[newName] = value;
      delete task.customFields[name];
      saveTasks();
      syncTaskToSupabase(task);
      renderCustomFields(task);
    });
    valueInput.addEventListener('change', () => {
      task.customFields[name] = valueInput.value;
      saveTasks();
      syncTaskToSupabase(task);
    });
    delBtn.addEventListener('click', () => {
      delete task.customFields[name];
      saveTasks();
      syncTaskToSupabase(task);
      renderCustomFields(task);
    });
    list.appendChild(row);
  });
}

document.getElementById('cfAddBtn').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  if (!task.customFields || typeof task.customFields !== 'object') task.customFields = {};
  let fieldName = 'Field ' + (Object.keys(task.customFields).length + 1);
  let i = 1;
  while (task.customFields[fieldName]) { i++; fieldName = 'Field ' + i; }
  task.customFields[fieldName] = '';
  saveTasks();
  syncTaskToSupabase(task);
  renderCustomFields(task);
});

function fillSelect(id, items, selected) {
  const sel = document.getElementById(id);
  sel.innerHTML = '';
  items.forEach(item => {
    const opt = document.createElement('option');
    if (typeof item === 'string') { opt.value = item; opt.textContent = item; }
    else { opt.value = item.value; opt.textContent = item.label; }
    if (opt.value === selected) opt.selected = true;
    sel.appendChild(opt);
  });
}

function closeModal() {
  closeAssigneeMenu();
  document.getElementById('modal').classList.remove('active');
  if (lessonDocsDirty && currentView === 'calendar') {
    lessonDocsDirty = false;
    renderCalendar();
  }
  if (window.HSDocuments && HSDocuments.refreshLessons) HSDocuments.refreshLessons();
}

function openSettings() {
  renderSettings();
  document.getElementById('settingsModal').classList.add('active');
}

function closeSettings() { document.getElementById('settingsModal').classList.remove('active'); }

function renderSettings() {
  const list = document.getElementById('settingsList');
  list.innerHTML = '';
  const students = Object.entries(userMap).filter(([_, u]) => u.role === 'student');
  students.forEach(([email, u]) => {
    const row = document.createElement('div');
    row.className = 'settings-row';
    row.innerHTML =
      '<h4>' + escapeHtml(u.name) + '</h4>' +
      '<div class="field-row">' +
        '<div class="field"><label>Name</label><input class="s-name" value="' + escapeHtml(u.name) + '"></div>' +
        '<div class="field"><label>Login Email</label><input class="s-email" type="email" value="' + escapeHtml(email) + '"></div>' +
      '</div>' +
      '<div class="field"><label>New Password (leave blank to keep current)</label><input class="s-password" type="password" placeholder="At least 6 characters"></div>' +
      '<div class="settings-msg"></div>' +
      '<div class="settings-actions"><button type="button" class="btn btn-sm s-save">Save Changes</button></div>';
    const saveBtn = row.querySelector('.s-save');
    const msg = row.querySelector('.settings-msg');
    saveBtn.addEventListener('click', async () => {
      const newName = row.querySelector('.s-name').value.trim();
      const newEmail = row.querySelector('.s-email').value.trim().toLowerCase();
      const newPassword = row.querySelector('.s-password').value;
      msg.className = 'settings-msg';
      if (!newName || !newEmail) { msg.textContent = 'Name and email are required.'; msg.classList.add('error'); return; }
      if (newPassword && newPassword.length < 6) { msg.textContent = 'Password must be at least 6 characters.'; msg.classList.add('error'); return; }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        await saveStudentAccount(email, newEmail, newName, newPassword);
        msg.textContent = 'Saved successfully.';
        msg.classList.add('success');
        row.querySelector('.s-password').value = '';
        renderSidebar();
        renderFilterBar();
        render();
      } catch (err) {
        msg.textContent = err.message || 'Failed to save changes.';
        msg.classList.add('error');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Changes';
      }
    });
    list.appendChild(row);
  });
}

async function saveStudentAccount(currentEmail, newEmail, newName, newPassword) {
  const { data, error } = await supabaseClient.functions.invoke('manage-student-account', {
    body: { currentEmail, newEmail, newPassword, name: newName }
  });
  if (error) {
    let detail = error.message || 'Failed to update account.';
    if (error.context && typeof error.context.json === 'function') {
      try {
        const body = await error.context.json();
        if (body && body.error) detail = body.error;
      } catch (e) { /* response body wasn't JSON or already consumed */ }
    }
    throw new Error(detail);
  }
  if (data && data.error) throw new Error(data.error);

  const finalEmail = (data && data.email) || newEmail;
  if (finalEmail !== currentEmail) {
    delete userMap[currentEmail];
    if (spacesByStudent[currentEmail]) {
      spacesByStudent[finalEmail] = spacesByStudent[currentEmail];
      delete spacesByStudent[currentEmail];
      saveSpaces();
    }
    tasks.forEach(t => { if (t.assignee === currentEmail) t.assignee = finalEmail; });
    saveTasks();
    if (currentUser && currentUser.email === currentEmail) currentUser.email = finalEmail;
  }
  userMap[finalEmail] = { name: newName, role: 'student' };
  await syncSpacesFromSupabase();
  await syncTasksFromSupabase();
}

function commitTaskFromForm() {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  const isManager = currentUser.role === 'manager';
  const canEdit = isManager || canEditTask(task);
  const canCreate = isManager || (currentUser.role === 'student' && !task);
  if (!canEdit && !canCreate) { closeModal(); return null; }
  // Managers choose from the directory. Students cannot reassign:
  // a new task is theirs, and editing keeps the existing assignees.
  let picked;
  let assignee;
  if (isManager) {
    picked = normalizeAssigneeList(modalAssignees);
    const previousAssignee = task ? String(task.assignee || '').toLowerCase() : '';
    assignee = (previousAssignee && picked.includes(previousAssignee)) ? previousAssignee : (picked[0] || '');
  } else if (task) {
    picked = (Array.isArray(task.assignees) && task.assignees.length)
      ? task.assignees.slice()
      : (task.assignee ? [task.assignee] : [currentUser.email]);
    assignee = task.assignee || currentUser.email;
  } else {
    picked = normalizeAssigneeList([currentUser.email]);
    assignee = picked[0] || '';
  }
  const values = {
    title: document.getElementById('tTitle').value.trim(),
    listId: document.getElementById('tList').value,
    status: document.getElementById('tStatus').value,
    assignee: assignee,
    priority: document.getElementById('tPriority').value,
    repeat: document.getElementById('tRepeat').value,
    reminder: parseInt(document.getElementById('tReminder').value, 10) || 0,
    startDate: document.getElementById('tStartDate').value,
    startTime: document.getElementById('tStartTime').value,
    dueDate: document.getElementById('tDueDate').value,
    dueTime: document.getElementById('tDueTime').value,
    desc: document.getElementById('tDesc').value.trim(),
    notes: document.getElementById('tNotes').value.trim()
  };
  if (!values.title) { alert('Title is required'); return null; }
  if (!isManager && !canManageList(values.listId)) {
    alert('You can only create tasks in your own lists.');
    return null;
  }

  let updated;
  // Fields left alone in the form keep whatever has arrived since it opened.
  if (task && modalOpenedWith && modalOpenedWith.id === id) {
    Object.keys(modalOpenedWith.values).forEach(key => {
      const opened = modalOpenedWith.values[key];
      if (values[key] === opened) values[key] = task[key];
      else if ((key === 'notes' || key === 'desc') && task[key] !== opened) values[key] = Core.mergeText(opened, values[key], task[key]);
    });
  }
  if (id) {
    const idx = tasks.findIndex(t => t.id === id);
    if (idx !== -1) {
      const oldStatus = tasks[idx].status;
      const previousAssignees = normalizeAssigneeList([tasks[idx].assignee].concat(tasks[idx].assignees || [])).slice().sort().join('|');
      // Students editing their own tasks can update all fields.
      updated = { ...tasks[idx], ...values, id: id };
      updated.assignees = picked.slice();
      tasks[idx] = updated;
      // Activity log
      if (oldStatus !== values.status) addActivity(updated, 'changed status from ' + oldStatus + ' to ' + values.status);
      if (previousAssignees !== normalizeAssigneeList(picked).slice().sort().join('|')) addActivity(updated, 'updated assignees');
      // Run automations
      if (values.status === 'Completed' && oldStatus !== 'Completed') {
        runAutomations('completed', updated);
        if (updated.repeat) generateRecurringInstance(updated);
      }
      if (values.status !== oldStatus) runAutomations('status-changed', updated);
    }
  } else if (canCreate) {
    updated = { ...values, id: generateId(), subtasks: [], comments: [], timeLogged: 0, customFields: {}, dependencies: [], tags: [], assignees: picked.slice(), attachments: [], activity: [], attendance: '' };
    tasks.push(updated);
    addActivity(updated, 'created task');
  } else {
    closeModal();
    return null;
  }
  if (!updated) return null;
  saveTasks();
  return updated;
}

function saveTask() {
  const updated = commitTaskFromForm();
  if (!updated) return;
  syncTaskToSupabase(updated);
  renderSidebar();
  render();
  closeModal();
}

function canLinkLessonDocuments(task) {
  if (!currentUser) return false;
  if (!task) return true;
  return !!canEditTask(task);
}

function documentOwnerLabel(doc) {
  const email = String(doc && doc.owner_email || '').toLowerCase();
  if (currentUser && email === currentUser.email) return 'My documents';
  const person = userMap[email];
  return person && person.name ? person.name : 'Student';
}

function ownerForNewLessonDocument(task) {
  if (currentUser.role !== 'manager') {
    if (!currentUser.id) {
      alert('Your login is missing an id, so the document could not be created.');
      return null;
    }
    return { id: currentUser.id, email: currentUser.email };
  }
  const email = String(task.assignee || '').toLowerCase();
  const person = userMap[email];
  if (!person || !person.authId) {
    alert('That student login is not linked yet. Save the student once in Settings, then create the document.');
    return null;
  }
  return { id: person.authId, email: email };
}

async function ensureLessonSaved() {
  const id = document.getElementById('modal').dataset.id;
  let task = id ? tasks.find(item => item.id === id) : null;
  const created = !task;
  if (!task) {
    task = commitTaskFromForm();
    if (!task) return null;
    document.getElementById('modal').dataset.id = task.id;
    document.getElementById('modalTitle').textContent = 'Edit lesson';
    document.getElementById('deleteTaskBtn').classList.toggle('hidden', !canEditTask(task));
    document.getElementById('printNotesBtn').classList.remove('hidden');
    document.getElementById('duplicateTaskBtn').classList.remove('hidden');
    document.getElementById('shareTaskBtn').classList.remove('hidden');
    updateShareLink(task);
  }
  const ok = await upsertTaskRow(task);
  if (!ok) {
    alert('The lesson could not be saved, so the document was not linked.');
    return null;
  }
  if (created) {
    renderSidebar();
    render();
  }
  return task;
}

async function insertLessonLink(taskId, documentId) {
  if (lessonDocLinks.some(link => link.task_id === taskId && link.document_id === documentId)) return true;
  const { error } = await supabaseClient.from('hs_lesson_documents').insert({ task_id: taskId, document_id: documentId });
  if (error && error.code !== '23505') {
    alert('That document could not be linked.');
    console.error('Lesson link failed', error);
    return false;
  }
  lessonDocLinks.push({ task_id: taskId, document_id: documentId });
  lessonDocsDirty = true;
  return true;
}

function currentLessonTask() {
  const id = document.getElementById('modal').dataset.id;
  return id ? tasks.find(item => item.id === id) || null : null;
}

function renderLessonDocResults(task) {
  const box = document.getElementById('lessonDocsResults');
  const browseBtn = document.getElementById('lessonDocsBrowse');
  const query = document.getElementById('lessonDocsSearch').value;
  const browsing = box.dataset.browse === '1';
  if (browseBtn) browseBtn.textContent = browsing ? 'Hide' : 'Browse';
  box.innerHTML = '';
  if (!canLinkLessonDocuments(task) || (!browsing && !query.trim())) {
    box.hidden = true;
    return;
  }
  const taskId = task && task.id;
  const linked = new Set(lessonDocLinks.filter(link => link.task_id === taskId).map(link => link.document_id));
  const matches = (window.HSLessonLinks ? HSLessonLinks.filterDocuments(lessonDocCatalog, query) : lessonDocCatalog.slice())
    .filter(doc => !linked.has(doc.id));
  box.hidden = false;
  if (!matches.length) {
    const empty = document.createElement('div');
    empty.className = 'lesson-docs-result';
    empty.textContent = 'No matching documents.';
    box.appendChild(empty);
    return;
  }
  matches.slice(0, 40).forEach(doc => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lesson-docs-result';
    const title = document.createElement('span');
    title.textContent = doc.title || 'Untitled document';
    const meta = document.createElement('small');
    meta.textContent = documentOwnerLabel(doc);
    button.appendChild(title);
    button.appendChild(meta);
    button.addEventListener('click', () => linkLessonDocumentById(doc.id));
    box.appendChild(button);
  });
  if (matches.length > 40) {
    const more = document.createElement('div');
    more.className = 'lesson-docs-result';
    more.textContent = 'Keep typing to narrow the list.';
    box.appendChild(more);
  }
}

function appendLessonDocRow(list, task, doc) {
  const row = document.createElement('li');
  row.className = 'lesson-docs-row';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'lesson-docs-open';
  open.textContent = doc.title || 'Untitled document';
  open.addEventListener('click', () => openLessonDocument(doc.id));
  row.appendChild(open);
  if (currentUser && currentUser.role === 'manager' && task && window.HSLessonLinks && !HSLessonLinks.assigneeCanSeeDocument(doc, task, lessonDocShares, { folders: lessonFolders, folderShares: lessonFolderShares })) {
    const note = document.createElement('span');
    note.className = 'lesson-docs-meta';
    note.textContent = 'Not visible to the assignee';
    row.appendChild(note);
  }
  if (canLinkLessonDocuments(task)) {
    const unlink = document.createElement('button');
    unlink.type = 'button';
    unlink.className = 'btn btn-sm btn-ghost';
    unlink.textContent = 'Unlink';
    unlink.setAttribute('aria-label', 'Unlink ' + (doc.title || 'document'));
    unlink.addEventListener('click', () => unlinkLessonDocument(task.id, doc.id));
    row.appendChild(unlink);
  }
  list.appendChild(row);
}

async function renderLessonDocuments(task, options) {
  const requestId = ++lessonDocsRequest;
  const list = document.getElementById('lessonDocsList');
  const add = document.getElementById('lessonDocsAdd');
  const canLink = canLinkLessonDocuments(task);
  if (add) add.hidden = !canLink;
  if (!options || !options.keepCatalog) {
    document.getElementById('lessonDocsSearch').value = '';
    const box = document.getElementById('lessonDocsResults');
    box.dataset.browse = '';
    box.hidden = true;
    list.innerHTML = '';
    const loading = document.createElement('li');
    loading.className = 'lesson-docs-empty';
    loading.textContent = 'Loading documents…';
    list.appendChild(loading);
    const [docs, shares, folderRows, folderShareRows, fileRows] = await Promise.all([
      supabaseClient.from('hs_documents').select('id, title, owner_email, owner_id, folder_id').order('title'),
      supabaseClient.from('hs_document_shares').select('document_id, shared_with_email'),
      supabaseClient.from('hs_doc_folders').select('id, parent_id, owner_email, name'),
      supabaseClient.from('hs_folder_shares').select('folder_id, shared_with_email, permission'),
      supabaseClient.from('hs_files').select('id, name, owner_email, owner_id, folder_id, mime_type, size_bytes').order('name'),
    ]);
    if (requestId !== lessonDocsRequest) return;
    if (docs.error) {
      list.innerHTML = '';
      const err = document.createElement('li');
      err.className = 'lesson-docs-empty';
      err.textContent = 'Documents could not be loaded.';
      list.appendChild(err);
      console.error('Document catalog failed', docs.error);
      return;
    }
    lessonDocCatalog = docs.data || [];
    if (!shares.error) lessonDocShares = shares.data || [];
    if (!folderRows.error) lessonFolders = folderRows.data || [];
    if (!folderShareRows.error) lessonFolderShares = folderShareRows.data || [];
    if (!fileRows.error) lessonFileCatalog = fileRows.data || [];
  }
  if (requestId !== lessonDocsRequest) return;
  const taskId = task && task.id;
  const linkedIds = lessonDocLinks.filter(link => link.task_id === taskId).map(link => link.document_id);
  list.innerHTML = '';
  if (!linkedIds.length) {
    const empty = document.createElement('li');
    empty.className = 'lesson-docs-empty';
    empty.textContent = canLink ? 'No documents linked yet.' : 'No documents linked.';
    list.appendChild(empty);
  } else {
    linkedIds.forEach(documentId => {
      const doc = lessonDocCatalog.find(item => item.id === documentId) || { id: documentId, title: 'Document', owner_email: '' };
      appendLessonDocRow(list, task, doc);
    });
  }
  renderLessonDocResults(task);
  renderLessonFiles(task);
}

async function linkLessonDocumentById(documentId) {
  if (lessonDocsBusy) return;
  lessonDocsBusy = true;
  try {
    const task = await ensureLessonSaved();
    if (!task) return;
    const linked = await insertLessonLink(task.id, documentId);
    if (!linked) return;
    document.getElementById('lessonDocsSearch').value = '';
    document.getElementById('lessonDocsResults').dataset.browse = '';
    await renderLessonDocuments(tasks.find(item => item.id === task.id) || task, { keepCatalog: true });
  } finally {
    lessonDocsBusy = false;
  }
}

async function unlinkLessonDocument(taskId, documentId) {
  if (lessonDocsBusy || !taskId) return;
  lessonDocsBusy = true;
  try {
    const { error } = await supabaseClient.from('hs_lesson_documents').delete().eq('task_id', taskId).eq('document_id', documentId);
    if (error) {
      alert('That document could not be unlinked.');
      console.error('Lesson unlink failed', error);
      return;
    }
    lessonDocLinks = lessonDocLinks.filter(link => !(link.task_id === taskId && link.document_id === documentId));
    lessonDocsDirty = true;
    const task = tasks.find(item => item.id === taskId) || null;
    await renderLessonDocuments(task, { keepCatalog: true });
  } finally {
    lessonDocsBusy = false;
  }
}

async function createLinkedLessonDocument() {
  if (lessonDocsBusy) return;
  lessonDocsBusy = true;
  try {
    const task = await ensureLessonSaved();
    if (!task) return;
    const owner = ownerForNewLessonDocument(task);
    if (!owner) return;
    const title = String(task.title || 'Untitled document').trim().slice(0, 200) || 'Untitled document';
    const inserted = await supabaseClient.from('hs_documents').insert({
      title: title,
      body_html: '<p></p>',
      folder_id: null,
      owner_id: owner.id,
      owner_email: owner.email,
    }).select('id, title, owner_email, owner_id').single();
    if (inserted.error || !inserted.data) {
      alert('The document could not be created.');
      console.error('Lesson document insert failed', inserted.error);
      return;
    }
    lessonDocCatalog.push(inserted.data);
    const linked = await insertLessonLink(task.id, inserted.data.id);
    if (!linked) return;
    await renderLessonDocuments(tasks.find(item => item.id === task.id) || task, { keepCatalog: true });
  } finally {
    lessonDocsBusy = false;
  }
}

async function openLessonDocument(documentId) {
  const existingId = document.getElementById('modal').dataset.id;
  let task = existingId ? tasks.find(item => item.id === existingId) : null;
  if (task) {
    task = commitTaskFromForm();
    if (!task) return;
    const ok = await upsertTaskRow(task);
    if (!ok) {
      alert('The lesson could not be saved, so the document was not opened.');
      return;
    }
  } else {
    task = await ensureLessonSaved();
    if (!task) return;
  }
  closeModal();
  switchView('documents', { keepDocument: true });
  if (window.HSDocuments && HSDocuments.openDocument) await HSDocuments.openDocument(documentId);
}

document.getElementById('taskForm').addEventListener('submit', event => event.preventDefault());
document.getElementById('lessonDocsSearch').addEventListener('input', () => renderLessonDocResults(currentLessonTask()));
document.getElementById('lessonDocsSearch').addEventListener('keydown', event => {
  if (event.key === 'Enter') event.preventDefault();
});
document.getElementById('lessonDocsBrowse').addEventListener('click', () => {
  const box = document.getElementById('lessonDocsResults');
  box.dataset.browse = box.dataset.browse === '1' ? '' : '1';
  renderLessonDocResults(currentLessonTask());
});
document.getElementById('lessonDocsCreate').addEventListener('click', () => createLinkedLessonDocument());

function lessonVisibilityContext() {
  return { folders: lessonFolders, folderShares: lessonFolderShares };
}

function renderLessonFileResults(task) {
  const box = document.getElementById('lessonFilesResults');
  const browseBtn = document.getElementById('lessonFilesBrowse');
  const query = document.getElementById('lessonFilesSearch').value;
  const browsing = box.dataset.browse === '1';
  if (browseBtn) browseBtn.textContent = browsing ? 'Hide' : 'Browse';
  box.innerHTML = '';
  if (!canLinkLessonDocuments(task) || (!browsing && !query.trim())) {
    box.hidden = true;
    return;
  }
  const taskId = task && task.id;
  const linked = new Set(lessonFileLinks.filter(link => link.task_id === taskId).map(link => link.file_id));
  const matches = (window.HSLessonLinks ? HSLessonLinks.filterFiles(lessonFileCatalog, query) : lessonFileCatalog.slice())
    .filter(file => !linked.has(file.id));
  box.hidden = false;
  if (!matches.length) {
    const empty = document.createElement('div');
    empty.className = 'lesson-docs-result';
    empty.textContent = 'No matching files.';
    box.appendChild(empty);
    return;
  }
  matches.slice(0, 40).forEach(file => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lesson-docs-result';
    const title = document.createElement('span');
    title.textContent = file.name || 'File';
    const meta = document.createElement('small');
    meta.textContent = documentOwnerLabel(file);
    button.appendChild(title);
    button.appendChild(meta);
    button.addEventListener('click', () => linkLessonFileById(file.id));
    box.appendChild(button);
  });
  if (matches.length > 40) {
    const more = document.createElement('div');
    more.className = 'lesson-docs-result';
    more.textContent = 'Keep typing to narrow the list.';
    box.appendChild(more);
  }
}

function appendLessonFileRow(list, task, file) {
  const row = document.createElement('li');
  row.className = 'lesson-docs-row';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'lesson-docs-open';
  open.textContent = file.name || 'File';
  open.addEventListener('click', () => openLessonFile(file.id));
  row.appendChild(open);
  if (currentUser && currentUser.role === 'manager' && task && window.HSLessonLinks && !HSLessonLinks.assigneeCanSeeFile(file, task, lessonVisibilityContext())) {
    const note = document.createElement('span');
    note.className = 'lesson-docs-meta';
    note.textContent = 'Not visible to the assignee';
    row.appendChild(note);
  }
  if (canLinkLessonDocuments(task)) {
    const unlink = document.createElement('button');
    unlink.type = 'button';
    unlink.className = 'btn btn-sm btn-ghost';
    unlink.textContent = 'Unlink';
    unlink.setAttribute('aria-label', 'Unlink ' + (file.name || 'file'));
    unlink.addEventListener('click', () => unlinkLessonFile(task.id, file.id));
    row.appendChild(unlink);
  }
  list.appendChild(row);
}

function renderLessonFiles(task) {
  const list = document.getElementById('lessonFilesList');
  const add = document.getElementById('lessonFilesAdd');
  if (!list) return;
  const canLink = canLinkLessonDocuments(task);
  if (add) add.hidden = !canLink;
  const taskId = task && task.id;
  const linkedIds = lessonFileLinks.filter(link => link.task_id === taskId).map(link => link.file_id);
  list.innerHTML = '';
  if (!linkedIds.length) {
    const empty = document.createElement('li');
    empty.className = 'lesson-docs-empty';
    empty.textContent = canLink ? 'No files linked yet.' : 'No files linked.';
    list.appendChild(empty);
  } else {
    linkedIds.forEach(fileId => {
      const file = lessonFileCatalog.find(item => item.id === fileId) || { id: fileId, name: 'File', owner_email: '' };
      appendLessonFileRow(list, task, file);
    });
  }
  renderLessonFileResults(task);
}

async function linkLessonFileById(fileId) {
  if (lessonDocsBusy) return;
  lessonDocsBusy = true;
  try {
    const task = await ensureLessonSaved();
    if (!task) return;
    if (!lessonFileLinks.some(link => link.task_id === task.id && link.file_id === fileId)) {
      const { error } = await supabaseClient.from('hs_lesson_files').insert({ task_id: task.id, file_id: fileId });
      if (error && error.code !== '23505') {
        alert('That file could not be linked.');
        console.error('File lesson link failed', error);
        return;
      }
      lessonFileLinks.push({ task_id: task.id, file_id: fileId });
      lessonDocsDirty = true;
    }
    document.getElementById('lessonFilesSearch').value = '';
    document.getElementById('lessonFilesResults').dataset.browse = '';
    renderLessonFiles(tasks.find(item => item.id === task.id) || task);
  } finally {
    lessonDocsBusy = false;
  }
}

async function unlinkLessonFile(taskId, fileId) {
  if (lessonDocsBusy || !taskId) return;
  lessonDocsBusy = true;
  try {
    const { error } = await supabaseClient.from('hs_lesson_files').delete().eq('task_id', taskId).eq('file_id', fileId);
    if (error) {
      alert('That file could not be unlinked.');
      console.error('File lesson unlink failed', error);
      return;
    }
    lessonFileLinks = lessonFileLinks.filter(link => !(link.task_id === taskId && link.file_id === fileId));
    lessonDocsDirty = true;
    renderLessonFiles(tasks.find(item => item.id === taskId) || null);
  } finally {
    lessonDocsBusy = false;
  }
}

async function openLessonFile(fileId) {
  const existingId = document.getElementById('modal').dataset.id;
  let task = existingId ? tasks.find(item => item.id === existingId) : null;
  if (task) {
    task = commitTaskFromForm();
    if (!task) return;
    const ok = await upsertTaskRow(task);
    if (!ok) {
      alert('The lesson could not be saved, so the file was not opened.');
      return;
    }
  } else {
    task = await ensureLessonSaved();
    if (!task) return;
  }
  closeModal();
  switchView('documents', { keepDocument: true });
  if (window.HSDocuments && HSDocuments.openFile) await HSDocuments.openFile(fileId);
}

document.getElementById('lessonFilesSearch').addEventListener('input', () => renderLessonFileResults(currentLessonTask()));
document.getElementById('lessonFilesSearch').addEventListener('keydown', event => {
  if (event.key === 'Enter') event.preventDefault();
});
document.getElementById('lessonFilesBrowse').addEventListener('click', () => {
  const box = document.getElementById('lessonFilesResults');
  box.dataset.browse = box.dataset.browse === '1' ? '' : '1';
  renderLessonFileResults(currentLessonTask());
});

function generateRecurringInstance(task) {
  if (!task.repeat || !task.startDate) return;
  const startD = new Date(task.startDate);
  let nextD = null;
  if (task.repeat === 'daily') {
    nextD = addDays(startD, 1);
  } else if (task.repeat === 'weekdays') {
    nextD = addDays(startD, 1);
    while (nextD.getDay() === 0 || nextD.getDay() === 6) nextD = addDays(nextD, 1);
  } else if (task.repeat === 'weekly') {
    nextD = addDays(startD, 7);
  } else if (task.repeat === 'monthly') {
    nextD = addMonths(startD, 1);
  }
  if (!nextD) return;
  const nextDateStr = toISODate(nextD);
  // Check if an instance already exists for this date with same title
  const exists = tasks.some(t => t.title === task.title && t.startDate === nextDateStr);
  if (exists) return;
  const newTask = {
    ...task,
    id: generateId(),
    status: 'Planned',
    startDate: nextDateStr,
    dueDate: task.dueDate ? toISODate(addDays(new Date(task.dueDate), Math.round((nextD - startD) / (24*60*60*1000)))) : nextDateStr,
    subtasks: (task.subtasks || []).map(s => ({ ...s, id: generateId(), done: false })),
    comments: [],
    timeLogged: 0,
    customFields: { ...task.customFields },
    dependencies: [],
    tags: [...(task.tags || [])],
    assignees: [...(task.assignees || [])],
    attachments: [],
    activity: [],
    attendance: ''
  };
  tasks.push(newTask);
  saveTasks();
  syncTaskToSupabase(newTask);
}

function duplicateTask(task) {
  if (!task) return;
  const newTask = {
    ...task,
    id: generateId(),
    title: task.title + ' (copy)',
    status: 'Planned',
    subtasks: (task.subtasks || []).map(s => ({ ...s, id: generateId(), done: false })),
    comments: [],
    timeLogged: 0,
    customFields: { ...task.customFields },
    dependencies: [],
    tags: [...(task.tags || [])],
    assignees: [...(task.assignees || [])],
    attachments: [],
    activity: [],
    attendance: ''
  };
  tasks.push(newTask);
  addActivity(newTask, 'duplicated from "' + task.title + '"');
  saveTasks();
  syncTaskToSupabase(newTask);
  renderSidebar();
  render();
  closeModal();
  openTask(newTask.id);
}

function deleteTask() {
  const id = document.getElementById('modal').dataset.id;
  const task = tasks.find(t => t.id === id);
  if (!id || !task) return;
  if (!canEditTask(task)) return;
  if (confirm('Delete this task?')) {
    tasks = tasks.filter(t => t.id !== id);
    lessonDocLinks = lessonDocLinks.filter(link => link.task_id !== id);
    lessonFileLinks = lessonFileLinks.filter(link => link.task_id !== id);
    lessonDocsDirty = true;
    saveTasks();
    taskSync.remove([id]);
    renderSidebar();
    render();
    closeModal();
  }
}

function printTaskNotes(task) {
  const found = findList(task.listId);
  const printArea = document.getElementById('printArea');
  printArea.innerHTML =
    '<h1>' + escapeHtml(task.title) + '</h1>' +
    '<div class="meta">' +
    (found ? escapeHtml(found.space.name + ' / ' + found.folder.name + ' / ' + found.list.name) + ' &bull; ' : '') +
    'Status: ' + escapeHtml(task.status) + ' &bull; ' +
    'Priority: ' + escapeHtml(task.priority) + ' &bull; ' +
    'Assignee: ' + (userMap[task.assignee]?.name || task.assignee) + '<br>' +
    'Start: ' + formatDateTime(task.startDate, task.startTime) + '<br>' +
    'Due: ' + formatDateTime(task.dueDate, task.dueTime) +
    '</div>' +
    '<div class="section"><h4>Description</h4><p>' + (task.desc ? escapeHtml(task.desc) : '—') + '</p></div>' +
    '<div class="section"><h4>Notes</h4><p>' + (task.notes ? escapeHtml(task.notes) : '—') + '</p></div>';
  printArea.style.display = 'block';
  window.print();
  printArea.style.display = 'none';
}

function findFolder(folderId) {
  for (const space of getAllSpaces()) {
    const res = findFolderIn(space.folders, [], space, space.folders, folderId);
    if (res) return res;
  }
  return null;
}

function findFolderIn(folders, ancestors, space, parent, folderId) {
  for (let i = 0; i < folders.length; i++) {
    const f = folders[i];
    if (f.id === folderId) return { space, parent, folder: f, ancestors: [...ancestors] };
    const res = findFolderIn(f.folders, [...ancestors, f], space, f.folders, folderId);
    if (res) return res;
  }
  return null;
}

function canManageSpace(spaceId, studentEmail) {
  if (currentUser.role === 'manager') return true;
  return studentEmail === currentUser.email && getStudentSpaces(currentUser.email).some(s => s.id === spaceId);
}

function canManageFolder(folderId) {
  if (currentUser.role === 'manager') return true;
  const found = findFolder(folderId);
  return !!(found && getStudentSpaces(currentUser.email).some(s => s.id === found.space.id));
}

function canManageList(listId) {
  if (currentUser.role === 'manager') return true;
  const found = findList(listId);
  return !!(found && getStudentSpaces(currentUser.email).some(s => s.id === found.space.id));
}

// Students have full control over tasks assigned to them.
function canEditTask(task) {
  if (!task) return false;
  if (currentUser.role === 'manager') return true;
  return task.assignee === currentUser.email || (task.assignees && task.assignees.includes(currentUser.email));
}

// Students can create tasks in lists that belong to their own spaces.
function canCreateTaskInList(listId) {
  if (currentUser.role === 'manager') return true;
  return canManageList(listId);
}

function promptAddFolderToSpace(spaceId, studentEmail) {
  if (!canManageSpace(spaceId, studentEmail)) { alert('You can only manage your own categories.'); return; }
  const studentSpaces = getStudentSpaces(studentEmail);
  const space = studentSpaces.find(s => s.id === spaceId);
  if (!space) { alert('Space not found.'); return; }
  const name = prompt('Add folder to "' + space.name + '" for ' + (userMap[studentEmail]?.name || studentEmail) + ':');
  if (!name || !name.trim()) return;
  const id = generateId();
  space.folders.push({ id, name: name.trim(), folders: [], lists: [] });
  saveSpaces();
  syncSpaceRowToSupabase(studentEmail);
  expandedFolders.add(id);
  renderSidebar();
}

function promptAddFolder() {
  if (currentUser.role === 'manager') {
    const students = Object.entries(userMap).filter(([_, u]) => u.role === 'student');
    const options = students.map(([email, u], i) => (i + 1) + '. ' + u.name).join('\n');
    const choice = prompt('Add folder for which student?\n' + options);
    if (!choice) return;
    const idx = parseInt(choice, 10) - 1;
    const studentEmail = students[idx] && students[idx][0];
    if (!studentEmail) { alert('Student not found.'); return; }
    const studentSpaces = getStudentSpaces(studentEmail);
    const spaceOptions = studentSpaces.map((s, i) => (i + 1) + '. ' + s.name).join('\n');
    const spaceChoice = prompt('Add folder to which space?\n' + spaceOptions);
    if (!spaceChoice) return;
    const spaceIdx = parseInt(spaceChoice, 10) - 1;
    const space = studentSpaces[spaceIdx];
    if (!space) { alert('Space not found.'); return; }
    promptAddFolderToSpace(space.id, studentEmail);
  } else {
    // Students: skip student selection, use their own spaces
    const studentSpaces = getStudentSpaces(currentUser.email);
    const spaceOptions = studentSpaces.map((s, i) => (i + 1) + '. ' + s.name).join('\n');
    const spaceChoice = prompt('Add folder to which space?\n' + spaceOptions);
    if (!spaceChoice) return;
    const spaceIdx = parseInt(spaceChoice, 10) - 1;
    const space = studentSpaces[spaceIdx];
    if (!space) { alert('Space not found.'); return; }
    promptAddFolderToSpace(space.id, currentUser.email);
  }
}

function promptAddSubfolder(parentFolderId) {
  if (!canManageFolder(parentFolderId)) { alert('You can only manage your own categories.'); return; }
  const name = prompt('Subfolder name:');
  if (!name) return;
  const found = findFolder(parentFolderId);
  if (!found) { alert('Folder not found.'); return; }
  const id = generateId();
  found.folder.folders.push({ id, name: name.trim(), folders: [], lists: [] });
  expandedFolders.add(id);
  saveSpaces();
  syncSpaceRowToSupabase(getSpaceOwnerEmail(found.space.id));
  renderSidebar();
}

function promptAddList() {
  // Build a flat list of all folders (with path) the current user can manage
  const allSpaces = currentUser.role === 'manager' ? getAllSpaces() : getStudentSpaces(currentUser.email);
  const folderChoices = [];
  allSpaces.forEach(space => {
    (function walk(folders, path) {
      (folders || []).forEach(folder => {
        const fullPath = path.concat([space.name, folder.name]).join(' / ');
        folderChoices.push({ id: folder.id, label: fullPath, spaceId: space.id });
        walk(folder.folders, path.concat([space.name, folder.name]));
      });
    })(space.folders, []);
  });
  if (folderChoices.length === 0) { alert('No folders available. Add a folder first.'); return; }
  const options = folderChoices.map((f, i) => (i + 1) + '. ' + f.label).join('\n');
  const choice = prompt('Add list to which folder?\n' + options);
  if (!choice) return;
  const idx = parseInt(choice, 10) - 1;
  const selected = folderChoices[idx];
  if (!selected) { alert('Folder not found.'); return; }
  const found = findFolder(selected.id);
  if (!found) { alert('Folder not found.'); return; }
  const name = prompt('List name:');
  if (!name) return;
  found.folder.lists.push({ id: generateId(), name: Core.addYearToTerm(name.trim(), new Date().getFullYear()) });
  saveSpaces();
  syncSpaceRowToSupabase(getSpaceOwnerEmail(found.space.id));
  renderSidebar();
}

function promptAddListToFolder(folderId) {
  if (!canManageFolder(folderId)) { alert('You can only manage your own categories.'); return; }
  const found = findFolder(folderId);
  if (!found) { alert('Folder not found.'); return; }
  const name = prompt('List name:');
  if (!name) return;
  found.folder.lists.push({ id: generateId(), name: Core.addYearToTerm(name.trim(), new Date().getFullYear()) });
  saveSpaces();
  syncSpaceRowToSupabase(getSpaceOwnerEmail(found.space.id));
  renderSidebar();
}

function renameFolder(folderId) {
  if (!canManageFolder(folderId)) { alert('You can only manage your own categories.'); return; }
  const found = findFolder(folderId);
  if (!found) return;
  const name = prompt('Rename folder:', found.folder.name);
  if (name) { found.folder.name = name.trim(); saveSpaces(); syncSpaceRowToSupabase(getSpaceOwnerEmail(found.space.id)); renderSidebar(); }
}

function renameList(listId) {
  if (!canManageList(listId)) { alert('You can only manage your own categories.'); return; }
  const found = findList(listId);
  if (!found) return;
  const name = prompt('Rename list:', found.list.name);
  if (name) { found.list.name = Core.addYearToTerm(name.trim(), new Date().getFullYear()); saveSpaces(); syncSpaceRowToSupabase(getSpaceOwnerEmail(found.space.id)); renderSidebar(); }
}

function deleteFolder(folderId) {
  if (!canManageFolder(folderId)) { alert('You can only delete your own categories.'); return; }
  const found = findFolder(folderId);
  if (!found) return;
  if (!confirm('Delete folder "' + found.folder.name + '" and all its lists?')) return;
  const ownerEmail = getSpaceOwnerEmail(found.space.id);
  const listIds = collectListIds(found.folder);
  const deletedTaskIds = tasks.filter(t => listIds.has(t.listId)).map(t => t.id);
  const idx = found.parent.findIndex(f => f.id === folderId);
  if (idx !== -1) found.parent.splice(idx, 1);
  tasks = tasks.filter(t => !listIds.has(t.listId));
  saveSpaces();
  syncSpaceRowToSupabase(ownerEmail);
  saveTasks();
  if (deletedTaskIds.length) {
    taskSync.remove(deletedTaskIds);
  }
  expandedFolders.delete(folderId);
  if (activeListId && listIds.has(activeListId)) {
    activeListId = null;
    setPageHeading('Select a list', '');
  }
  renderSidebar();
  render();
}

function deleteList(listId) {
  if (!canManageList(listId)) { alert('You can only delete your own lists.'); return; }
  const found = findList(listId);
  if (!found) return;
  if (!confirm('Delete list "' + found.list.name + '"?')) return;
  const ownerEmail = getSpaceOwnerEmail(found.space.id);
  const idx = found.folder.lists.findIndex(l => l.id === listId);
  if (idx !== -1) found.folder.lists.splice(idx, 1);
  const deletedTaskIds = tasks.filter(t => t.listId === listId).map(t => t.id);
  tasks = tasks.filter(t => t.listId !== listId);
  saveSpaces();
  syncSpaceRowToSupabase(ownerEmail);
  saveTasks();
  if (deletedTaskIds.length) {
    taskSync.remove(deletedTaskIds);
  }
  if (activeListId === listId) {
    activeListId = null;
    setPageHeading('Select a list', '');
  }
  renderSidebar();
  render();
}

function collectListIds(folder) {
  const set = new Set();
  (folder.lists || []).forEach(l => set.add(l.id));
  (folder.folders || []).forEach(sub => {
    collectListIds(sub).forEach(id => set.add(id));
  });
  return set;
}

const SCHOOL_VIEWS = ['today', 'lesson', 'coverage', 'progress', 'planner', 'portfolio', 'transcript', 'training', 'tutor'];
const VIEW_PANES = {
  board: 'board', list: 'listView', gantt: 'ganttView', myTasks: 'myTasksView', workload: 'workloadView',
  goals: 'goalsView', calendar: 'calendarView', dashboard: 'dashboardView', documents: 'documentsView',
};
const QUICK_ADD_VIEWS = ['calendar', 'dashboard', 'list', 'gantt', 'board'];

function homeView() { return currentUser && currentUser.role === 'student' ? 'today' : 'dashboard'; }

function switchView(view, options) {
  const previousView = currentView;
  const isSchool = SCHOOL_VIEWS.includes(view);
  if (!isSchool && !VIEW_PANES[view]) view = 'board';
  currentView = view;
  document.body.classList.toggle('view-documents', view === 'documents');
  document.body.classList.toggle('view-school', isSchool);
  if (previousView === 'documents' && view !== 'documents' && window.HSDocuments) HSDocuments.leave();
  const shown = isSchool ? 'schoolView' : VIEW_PANES[view];
  Object.values(VIEW_PANES).concat('schoolView').forEach(id => {
    const el = document.getElementById(id);
    if (id === 'board' || id === 'goalsView') el.style.display = id === shown ? 'block' : 'none';
    else el.classList.toggle('active', id === shown);
  });
  document.querySelectorAll('[data-view]').forEach(el => {
    const on = el.dataset.view === view;
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  });
  ['calDay', 'calWeek', 'calMonth'].forEach(id => {
    const el = document.getElementById(id);
    el.hidden = view !== 'calendar';
    el.disabled = view !== 'calendar';
    el.classList.remove('active');
  });
  document.getElementById('calendarNav').style.display = view === 'calendar' ? 'flex' : 'none';
  const quickAdd = document.getElementById('quickAddWrap');
  if (quickAdd) quickAdd.style.display = currentUser && QUICK_ADD_VIEWS.includes(view) ? 'flex' : 'none';

  if (isSchool) HSSchool.show(view, options);
  else if (view === 'calendar') setCalendarMode(calendarMode);
  else if (view === 'dashboard') renderDashboard();
  else if (view === 'list') renderList();
  else if (view === 'gantt') renderGantt();
  else if (view === 'myTasks') renderMyTasks();
  else if (view === 'workload') renderWorkload();
  else if (view === 'goals') renderGoals();
  else if (view === 'documents') {
    if (window.HSDocuments && !(options && options.keepDocument)) HSDocuments.open();
  } else { renderSidebar(); renderBoard(); }
  renderFilterBar();
  renderSavedViewsBar();
}

function renderDashboard() {
  const today = toISODate(new Date());
  const filtered = getFilteredTasks();
  const visibleTasks = currentUser.role === 'manager' ? filtered : filtered.filter(t => t.assignee === currentUser.email || (t.assignees && t.assignees.includes(currentUser.email)));
  const todayTasks = visibleTasks.filter(t => {
    const d = getDisplayDate(t);
    return d === today;
  });
  const upcomingTasks = visibleTasks.filter(t => {
    const d = getDisplayDate(t);
    return d && d > today;
  }).sort((a, b) => (getDisplayDate(a) || '').localeCompare(getDisplayDate(b) || ''));
  const overdueTasks = visibleTasks.filter(t => {
    const d = getDisplayDate(t);
    return d && d < today && t.status !== 'Completed' && t.status !== 'Cancelled';
  });
  const completedToday = todayTasks.filter(t => t.status === 'Completed');

  const content = document.getElementById('dashboardContent');
  const now = new Date();
  const greeting = now.getHours() < 12 ? 'Good morning' : now.getHours() < 18 ? 'Good afternoon' : 'Good evening';
  setPageHeading('Dashboard', 'Overview');
  const firstName = escapeHtml((currentUser.name || '').split(' ')[0] || 'there');
  content.innerHTML = `
    <header class="dash-intro">
      <h2 class="dash-hello">${greeting}, ${firstName}</h2>
      <p class="dash-date">${DAY_NAMES[now.getDay()]}, ${now.getDate()} ${MONTH_NAMES[now.getMonth()]} ${now.getFullYear()}</p>
    </header>
    <div class="dash-grid">
      <div class="dash-card dash-card-clickable" id="dashTodayCard">
        <div class="dash-label">Today's Events</div>
        <div class="dash-value">${todayTasks.length}</div>
        <div class="dash-sub">${completedToday.length} completed</div>
      </div>
      <div class="dash-card dash-card-clickable" id="dashUpcomingCard">
        <div class="dash-label">Upcoming</div>
        <div class="dash-value">${upcomingTasks.length}</div>
        <div class="dash-sub">In the next days</div>
      </div>
      <div class="dash-card dash-card-clickable" id="dashOverdueCard">
        <div class="dash-label">Overdue</div>
        <div class="dash-value" style="color:${overdueTasks.length > 0 ? 'var(--danger)' : 'var(--text)'}">${overdueTasks.length}</div>
        <div class="dash-sub">Needs attention</div>
      </div>
      <div class="dash-card dash-card-clickable" id="dashActiveCard">
        <div class="dash-label">Total Active</div>
        <div class="dash-value">${visibleTasks.filter(t => t.status !== 'Completed' && t.status !== 'Cancelled').length}</div>
        <div class="dash-sub">Across all lists</div>
      </div>
    </div>
    <div class="progress-section">
      <h3>Progress by List</h3>
      <div id="dashProgress"></div>
    </div>
    <div class="dash-section">
      <h3>Today's Schedule</h3>
      <div class="dash-timeline" id="dashTimeline"></div>
    </div>
    ${overdueTasks.length > 0 ? `<div class="dash-section"><h3 style="color:var(--danger)">Overdue</h3><div class="dash-timeline" id="dashOverdue"></div></div>` : ''}
  `;
  // Make stat cards clickable to navigate to relevant views
  document.getElementById('dashTodayCard').addEventListener('click', () => {
    // Go to calendar day view for today
    calendarDate = new Date();
    setCalendarMode('day');
    switchView('calendar');
  });
  document.getElementById('dashUpcomingCard').addEventListener('click', () => {
    switchView('myTasks');
  });
  document.getElementById('dashOverdueCard').addEventListener('click', () => {
    switchView('myTasks');
  });
  document.getElementById('dashActiveCard').addEventListener('click', () => {
    switchView('list');
  });
  // Render progress bars per list
  const progressWrap = document.getElementById('dashProgress');
  const allLists = getAllLists();
  const listsWithTasks = allLists.filter(list => {
    return visibleTasks.some(t => t.listId === list.id);
  });
  if (listsWithTasks.length === 0) {
    progressWrap.innerHTML = '<div class="dash-empty">No lists with tasks yet</div>';
  } else {
    listsWithTasks.forEach(list => {
      const listTasks = visibleTasks.filter(t => t.listId === list.id && t.status !== 'Cancelled');
      const completed = listTasks.filter(t => t.status === 'Completed').length;
      const pct = listTasks.length ? Math.round(completed / listTasks.length * 100) : 0;
      const color = pct === 100 ? 'var(--success)' : pct > 50 ? 'var(--primary)' : 'var(--warning)';
      const row = document.createElement('div');
      row.className = 'progress-row progress-row-clickable';
      row.title = 'Click to open ' + list.name;
      row.innerHTML =
        '<div class="progress-label" title="' + escapeHtml(list.name) + '">' + escapeHtml(list.name) + '</div>' +
        '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%;background:' + color + '"></div></div>' +
        '<div class="progress-count">' + completed + '/' + listTasks.length + '</div>';
      row.addEventListener('click', () => {
        activeListId = list.id;
        listHeading(list.id);
        switchView('list');
      });
      progressWrap.appendChild(row);
    });
  }
  const timeline = document.getElementById('dashTimeline');
  if (todayTasks.length === 0) {
    timeline.innerHTML = '<div class="dash-empty">No events scheduled for today</div>';
  } else {
    todayTasks.sort((a, b) => (getDisplayTime(a, today) || 'zz').localeCompare(getDisplayTime(b, today) || 'zz'));
    todayTasks.forEach(task => {
      const item = createDashTimelineItem(task, today);
      timeline.appendChild(item);
    });
  }
  if (overdueTasks.length > 0) {
    const overdue = document.getElementById('dashOverdue');
    overdueTasks.forEach(task => {
      const item = createDashTimelineItem(task, getDisplayDate(task));
      item.style.borderLeftColor = 'var(--danger)';
      overdue.appendChild(item);
    });
  }
}

function createDashTimelineItem(task, dateStr) {
  const item = document.createElement('div');
  item.className = 'dash-timeline-item';
  const color = getListColor(task.listId, task.assignee);
  item.style.borderLeftColor = color.border;
  const time = getDisplayTime(task, dateStr) || 'All day';
  const assigneeName = userMap[task.assignee]?.name || task.assignee;
  const listInfo = findList(task.listId);
  const listName = listInfo ? listInfo.list.name : '';
  item.innerHTML = `
    <div class="dash-timeline-time">${escapeHtml(time)}</div>
    <div>
      <div class="dash-timeline-title">${escapeHtml(task.title)}</div>
      <div class="dash-timeline-meta">${escapeHtml(assigneeName)}${listName ? ' &bull; ' + escapeHtml(listName) : ''} &bull; <span class="badge priority-${task.priority.toLowerCase()}">${task.priority}</span></div>
    </div>
  `;
  item.addEventListener('click', () => openTask(task.id));
  return item;
}

function setCalendarMode(mode) {
  calendarMode = mode;
  ['calDay','calWeek','calMonth'].forEach(id => {
    document.getElementById(id).classList.toggle('active', (id === 'cal' + (mode.charAt(0).toUpperCase() + mode.slice(1))));
  });
  renderCalendar();
}

function render() {
  if (currentView === 'board') renderBoard();
  else if (currentView === 'list') renderList();
  else if (currentView === 'gantt') renderGantt();
  else if (currentView === 'calendar') renderCalendar();
  else if (currentView === 'dashboard') renderDashboard();
  else if (currentView === 'myTasks') renderMyTasks();
  else if (currentView === 'workload') renderWorkload();
  else if (currentView === 'goals') renderGoals();
  else if (SCHOOL_VIEWS.includes(currentView)) HSSchool.render();
  renderFilterBar();
}

function getVisibleCalendarTasks() {
  let visible = getFilteredTasks();
  if (currentUser.role !== 'manager') visible = visible.filter(t => t.assignee === currentUser.email || (t.assignees && t.assignees.includes(currentUser.email)));
  return visible;
}

const filterHidden = { students: new Set(), folders: new Set(), spaces: new Set() };

function getFilteredTasks() {
  return tasks.filter(t => {
    if (filterHidden.students.has(t.assignee)) return false;
    if (t.assignees && t.assignees.some(a => filterHidden.students.has(a))) return false;
    const folderId = getListFolderId(t.listId);
    if (folderId && filterHidden.folders.has(folderId)) return false;
    const spaceId = getListSpaceId(t.listId);
    if (spaceId && filterHidden.spaces.has(spaceId)) return false;
    if (activeTagFilter && !(t.tags || []).includes(activeTagFilter)) return false;
    return true;
  });
}

function buildDropdownMenu(menuId, items, hiddenSet, getKey, getLabel) {
  const menu = document.getElementById(menuId);
  menu.innerHTML = '';
  items.forEach(item => {
    const key = getKey(item);
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !hiddenSet.has(key);
    cb.addEventListener('change', () => {
      if (cb.checked) hiddenSet.delete(key); else hiddenSet.add(key);
      render();
    });
    label.appendChild(cb);
    label.appendChild(document.createTextNode(getLabel(item)));
    menu.appendChild(label);
  });
}

function toggleFilterDropdown(btnId, menuId) {
  const menu = document.getElementById(menuId);
  const isOpen = menu.classList.contains('open');
  document.querySelectorAll('.filter-dropdown-menu').forEach(m => m.classList.remove('open'));
  if (!isOpen) menu.classList.add('open');
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.filter-dropdown')) {
    document.querySelectorAll('.filter-dropdown-menu').forEach(m => m.classList.remove('open'));
  }
});

function renderFilterBar() {
  const bar = document.getElementById('filterBar');
  if (!currentUser || currentView === 'documents') {
    bar.classList.remove('active');
    return;
  }
  bar.classList.add('active');
  const students = Object.entries(userMap).filter(([_, u]) => u.role === 'student').map(([email, u]) => ({ email, name: u.name }));
  buildDropdownMenu('studentDropdownMenu', students, filterHidden.students, s => s.email, s => s.name);
  buildDropdownMenu('categoryDropdownMenu', getTopLevelFolders(), filterHidden.folders, f => f.id, f => f.name);
  buildDropdownMenu('spaceDropdownMenu', getAllSpaces(), filterHidden.spaces, s => s.id, s => s.name);
  // Add tag filter chips after the dropdowns
  let tagContainer = document.getElementById('tagFilterContainer');
  if (!tagContainer) {
    tagContainer = document.createElement('div');
    tagContainer.id = 'tagFilterContainer';
    tagContainer.style.display = 'flex';
    tagContainer.style.gap = '6px';
    tagContainer.style.flexWrap = 'wrap';
    tagContainer.style.alignItems = 'center';
    bar.appendChild(tagContainer);
  }
  tagContainer.innerHTML = '';
  const allTags = getAllTags();
  if (allTags.length > 0) {
    allTags.forEach(tag => {
      const chip = document.createElement('span');
      chip.className = 'tag tag-filter-chip';
      chip.style.background = activeTagFilter === tag ? 'var(--primary)' : getTagColor(tag) + '22';
      chip.style.color = activeTagFilter === tag ? 'var(--on-primary)' : getTagColor(tag);
      chip.style.cursor = 'pointer';
      chip.textContent = '#' + tag;
      chip.addEventListener('click', () => {
        activeTagFilter = activeTagFilter === tag ? null : tag;
        renderFilterBar();
        render();
      });
      tagContainer.appendChild(chip);
    });
  }
}

function getDisplayDate(task) {
  return task.dueDate || task.startDate;
}

function getDisplayTime(task, dateStr) {
  if (task.dueDate === dateStr) return task.dueTime || task.startTime || '';
  return task.startTime || task.dueTime || '';
}

function getDayTasks(dateStr, visibleTasks) {
  const list = [];
  visibleTasks.forEach(t => {
    const d = getDisplayDate(t);
    if (d === dateStr) {
      list.push({ task: t, time: getDisplayTime(t, dateStr) });
    }
  });
  list.sort((a, b) => {
    if (a.time && b.time) return a.time.localeCompare(b.time);
    if (a.time) return -1;
    if (b.time) return 1;
    return a.task.title.localeCompare(b.task.title);
  });
  return list.map(x => x.task);
}

function createCalendarTask(task, dateStr) {
  const time = getDisplayTime(task, dateStr);
  const el = document.createElement('div');
  const color = getListColor(task.listId, task.assignee);
  el.className = 'calendar-task';
  el.style.backgroundColor = color.bg;
  el.style.borderLeftColor = color.border;
  el.style.color = color.fg;
  el.innerHTML = '<div>' + escapeHtml(task.title) + lessonDocBadge(task.id) + '</div>' +
    (time ? '<div class="time">' + time + '</div>' : '') +
    '<div><span class="badge priority-' + task.priority.toLowerCase() + '">' + task.priority + '</span></div>';
  el.addEventListener('click', () => openTask(task.id));
  return el;
}

function formatShortDate(d) {
  return d.getDate() + ' ' + MONTH_NAMES[d.getMonth()] + ' ' + d.getFullYear();
}

function renderCalendar() {
  _listColorCache = null;
  const grid = document.getElementById('calendarGrid');
  grid.innerHTML = '';
  setPageHeading('Calendar', 'Schedule');

  const visibleTasks = getVisibleCalendarTasks();

  if (calendarMode === 'month') {
    grid.className = 'month-view';
    const months = [addMonths(calendarDate, -1), calendarDate, addMonths(calendarDate, 1)];
    months.forEach((m, idx) => {
      const panel = document.createElement('div');
      panel.className = 'month-panel';
      const monthGrid = document.createElement('div');
      monthGrid.className = 'calendar-grid';
      const startOfMonth = new Date(m.getFullYear(), m.getMonth(), 1);
      const gridStart = startOfWeek(startOfMonth);
      for (let i = 0; i < 42; i++) {
        const d = addDays(gridStart, i);
        const dateStr = toISODate(d);
        const isCurrentMonth = d.getMonth() === m.getMonth();
        const cell = document.createElement('div');
        cell.className = 'calendar-day' + (isCurrentMonth ? '' : ' calendar-other-month');
        cell.innerHTML = '<div class="day-label">' + DAY_NAMES[d.getDay()] + ' ' + d.getDate() + '</div>';
        const taskList = document.createElement('div');
        taskList.className = 'day-tasks';
        const dayTasks = getDayTasks(dateStr, visibleTasks);
        if (dayTasks.length === 0) {
          taskList.innerHTML = '<span class="dash-empty" style="padding:8px">No tasks</span>';
        } else {
          dayTasks.forEach(task => taskList.appendChild(createCalendarTask(task, dateStr)));
        }
        cell.appendChild(taskList);
        monthGrid.appendChild(cell);
      }
      panel.appendChild(monthGrid);
      grid.appendChild(panel);
    });
    setTimeout(() => { grid.scrollLeft = grid.clientWidth; }, 0);
    document.getElementById('calDateLabel').textContent = MONTH_NAMES[calendarDate.getMonth()] + ' ' + calendarDate.getFullYear();
  } else if (calendarMode === 'week') {
    const start = startOfWeek(calendarDate);
    grid.className = 'calendar-time-view week-view';
    const header = document.createElement('div');
    header.className = 'time-view-header';
    header.innerHTML = '<div class="time-gutter"></div>';
    const allDayRow = document.createElement('div');
    allDayRow.className = 'all-day-row';
    allDayRow.innerHTML = '<div class="all-day-label">All day</div><div class="all-day-cells"></div>';
    const allDayCells = allDayRow.querySelector('.all-day-cells');
    const weekColumns = document.createElement('div');
    weekColumns.className = 'week-columns';
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const dateStr = toISODate(d);
      const dayHeader = document.createElement('div');
      dayHeader.className = 'day-header-cell';
      dayHeader.innerHTML = '<span class="day-name">' + DAY_NAMES[d.getDay()] + '</span><span class="day-date">' + d.getDate() + '</span>';
      header.appendChild(dayHeader);
      const allDayCell = document.createElement('div');
      allDayCell.className = 'all-day-cell';
      const ranges = getDayTaskRanges(dateStr, visibleTasks);
      ranges.forEach(r => { if (r.allDay) allDayCell.appendChild(createTimeEvent(r.task, r.startMins, r.endMins, true)); });
      allDayCells.appendChild(allDayCell);
      const dayCol = document.createElement('div');
      dayCol.className = 'day-column';
      for (let h = 0; h < 24; h++) {
        const row = document.createElement('div');
        row.className = 'hour-row';
        dayCol.appendChild(row);
      }
      const dayEvents = [];
      ranges.forEach(r => {
        if (!r.allDay) {
          const el = createTimeEvent(r.task, r.startMins, r.endMins, false);
          dayCol.appendChild(el);
          dayEvents.push({ el, startMins: r.startMins, endMins: r.endMins });
        }
      });
      positionEvents(dayEvents);
      weekColumns.appendChild(dayCol);
    }
    grid.appendChild(header);
    if (allDayCells.querySelector('.calendar-event')) grid.appendChild(allDayRow);
    const timeGrid = document.createElement('div');
    timeGrid.className = 'time-grid';
    const gutter = document.createElement('div');
    gutter.className = 'time-gutter-col';
    for (let h = 0; h < 24; h++) {
      const slot = document.createElement('div');
      slot.className = 'time-slot';
      slot.textContent = formatHourLabel(h);
      gutter.appendChild(slot);
    }
    timeGrid.appendChild(gutter);
    timeGrid.appendChild(weekColumns);
    grid.appendChild(timeGrid);
    const end = addDays(start, 6);
    document.getElementById('calDateLabel').textContent = formatShortDate(start) + ' – ' + formatShortDate(end);
  } else if (calendarMode === 'day') {
    const dateStr = toISODate(calendarDate);
    grid.className = 'calendar-time-view day-view';
    const header = document.createElement('div');
    header.className = 'time-view-header';
    header.innerHTML = '<div class="time-gutter"></div><div class="day-header-cell"><span class="day-name">' + DAY_NAMES[calendarDate.getDay()] + '</span><span class="day-date">' + calendarDate.getDate() + '</span></div>';
    grid.appendChild(header);
    const ranges = getDayTaskRanges(dateStr, visibleTasks);
    const hasAllDay = ranges.some(r => r.allDay);
    if (hasAllDay) {
      const allDayRow = document.createElement('div');
      allDayRow.className = 'all-day-row';
      allDayRow.innerHTML = '<div class="all-day-label">All day</div><div class="all-day-cells"><div class="all-day-cell"></div></div>';
      const allDayCell = allDayRow.querySelector('.all-day-cell');
      ranges.forEach(r => { if (r.allDay) allDayCell.appendChild(createTimeEvent(r.task, r.startMins, r.endMins, true)); });
      grid.appendChild(allDayRow);
    }
    const dayCol = document.createElement('div');
    dayCol.className = 'day-column';
    for (let h = 0; h < 24; h++) {
      const row = document.createElement('div');
      row.className = 'hour-row';
      dayCol.appendChild(row);
    }
    const dayEvents = [];
    ranges.forEach(r => {
      if (!r.allDay) {
        const el = createTimeEvent(r.task, r.startMins, r.endMins, false);
        dayCol.appendChild(el);
        dayEvents.push({ el, startMins: r.startMins, endMins: r.endMins });
      }
    });
    positionEvents(dayEvents);
    const timeGrid = document.createElement('div');
    timeGrid.className = 'time-grid';
    const gutter = document.createElement('div');
    gutter.className = 'time-gutter-col';
    for (let h = 0; h < 24; h++) {
      const slot = document.createElement('div');
      slot.className = 'time-slot';
      slot.textContent = formatHourLabel(h);
      gutter.appendChild(slot);
    }
    timeGrid.appendChild(gutter);
    timeGrid.appendChild(dayCol);
    grid.appendChild(timeGrid);
    document.getElementById('calDateLabel').textContent = formatShortDate(calendarDate);
  }
}

function navigateCalendar(dir) {
  if (calendarMode === 'day') calendarDate = addDays(calendarDate, dir);
  else if (calendarMode === 'week') calendarDate = addDays(calendarDate, dir * 7);
  else if (calendarMode === 'month') calendarDate = addMonths(calendarDate, dir);
  renderCalendar();
}

document.getElementById('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const email = document.getElementById('username').value.trim().toLowerCase();
  const password = document.getElementById('password').value;
  const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    document.getElementById('loginError').style.display = 'block';
    return;
  }
  await loadUserDirectory();
  currentUser = sessionUserFromAuth(data.user);
  if (!currentUser) {
    document.getElementById('loginError').style.display = 'block';
    await supabaseClient.auth.signOut();
    return;
  }
  document.getElementById('loginError').style.display = 'none';
  await startApp();
});

async function startApp() {
  startSync();
  setViews();
  await loadSpaces();
  await loadTasks();
  await Promise.all([loadLessonDocumentLinks(), HSSchool.load(), loadAccountState()]);
  HSSchool.renderNav();
  renderSidebar();
  switchView(homeView());
  renderSaveState();
  startReminderChecker();
}

document.getElementById('logoutBtn').addEventListener('click', async () => {
  const button = document.getElementById('logoutBtn');
  button.disabled = true;
  try {
    if (taskSync) {
      await Promise.race([Promise.all([taskSync.flush(), spaceSync.flush()]), new Promise(done => setTimeout(done, 6000))]);
      const waiting = taskSync.status().waiting + spaceSync.status().waiting;
      if (waiting && !confirm(waiting + (waiting === 1 ? ' change has' : ' changes have') + ' not reached your account yet. Log out and lose ' + (waiting === 1 ? 'it' : 'them') + '?')) return;
    }
    if (window.HSSchool) await HSSchool.stopReminders(true);
    const { error } = await supabaseClient.auth.signOut({ scope: 'local' });
    if (error) console.warn('Server sign-out failed, clearing this device anyway', error);
    if (taskSync) { taskSync.clear(); spaceSync.clear(); }
    clearDeviceData();
    Object.keys(localStorage).forEach(key => { if (/^sb-.*-auth-token/.test(key)) localStorage.removeItem(key); });
    // A reload also clears everything held in memory.
    window.location.replace(window.location.pathname);
  } finally { button.disabled = false; }
});

document.getElementById('addTaskBtn').addEventListener('click', () => openTask(null));
document.getElementById('settingsBtn').addEventListener('click', openSettings);
document.getElementById('closeSettings').addEventListener('click', closeSettings);
document.getElementById('closeSettingsBtn').addEventListener('click', closeSettings);
document.getElementById('spaceDropdownBtn').addEventListener('click', () => toggleFilterDropdown('spaceDropdownBtn', 'spaceDropdownMenu'));
document.getElementById('studentDropdownBtn').addEventListener('click', () => toggleFilterDropdown('studentDropdownBtn', 'studentDropdownMenu'));
document.getElementById('categoryDropdownBtn').addEventListener('click', () => toggleFilterDropdown('categoryDropdownBtn', 'categoryDropdownMenu'));
document.getElementById('closeModal').addEventListener('click', closeModal);
document.getElementById('cancelModal').addEventListener('click', closeModal);
document.getElementById('saveTaskBtn').addEventListener('click', saveTask);
document.getElementById('deleteTaskBtn').addEventListener('click', deleteTask);
document.getElementById('addFolderBtn').addEventListener('click', promptAddFolder);
document.getElementById('addListBtn').addEventListener('click', promptAddList);

// Mobile sidebar toggle
document.getElementById('sidebarToggle').addEventListener('click', openMobileSidebar);
document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

document.addEventListener('click', e => {
  const button = e.target.closest('button[data-view]');
  if (!button || !currentUser) return;
  switchView(button.dataset.view);
  closeMobileSidebar();
});
document.getElementById('lessonPageBtn').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const updated = id && canEditTask(tasks.find(t => t.id === id)) ? commitTaskFromForm() : null;
  if (updated) syncTaskToSupabase(updated);
  closeModal();
  if (id) HSSchool.openLesson(id);
});
document.getElementById('calDay').addEventListener('click', () => setCalendarMode('day'));
document.getElementById('calWeek').addEventListener('click', () => setCalendarMode('week'));
document.getElementById('calMonth').addEventListener('click', () => setCalendarMode('month'));
document.getElementById('calPrev').addEventListener('click', () => navigateCalendar(-1));
document.getElementById('calNext').addEventListener('click', () => navigateCalendar(1));
document.getElementById('calToday').addEventListener('click', () => { calendarDate = new Date(); renderCalendar(); });

window.addEventListener('click', e => {
  if (!e.target.closest('.menu-btn') && !e.target.closest('.dropdown-menu')) {
    closeAllDropdowns();
  }
  if (e.target.id === 'modal') closeModal();
  if (e.target.id === 'datePickerModal') closeDatePicker();
  if (e.target.id === 'timePickerModal') closeTimePicker();
  if (e.target.id === 'settingsModal') closeSettings();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const assigneeMenu = document.getElementById('assigneeMenu');
    if (assigneeMenu && !assigneeMenu.hidden) { closeAssigneeMenu(); return; }
    closeAllDropdowns();
    if (document.getElementById('datePickerModal').classList.contains('active')) { closeDatePicker(); return; }
    if (document.getElementById('timePickerModal').classList.contains('active')) { closeTimePicker(); return; }
    if (document.getElementById('modal').classList.contains('active')) closeModal();
  }
});

// Date & Time Picker state and functions
let datePickerInput = null;
let datePickerSelected = null;
let datePickerView = new Date();

function openDatePicker(input) {
  datePickerInput = input;
  const val = input.value;
  if (val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const [y, m, d] = val.split('-').map(Number);
    datePickerSelected = new Date(y, m - 1, d);
    datePickerView = new Date(y, m - 1, d);
  } else {
    datePickerSelected = null;
    datePickerView = new Date();
  }
  document.getElementById('datePickerModal').classList.add('active');
  renderDatePicker();
}

function renderDatePicker() {
  const year = datePickerView.getFullYear();
  const month = datePickerView.getMonth();
  document.getElementById('dpMonthYear').textContent = MONTH_NAMES[month] + ' ' + year;
  const start = startOfWeek(new Date(year, month, 1));
  const daysEl = document.getElementById('dpDays');
  daysEl.innerHTML = '';
  const today = toISODate(new Date());
  const selectedStr = datePickerSelected ? toISODate(datePickerSelected) : null;
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    const dateStr = toISODate(d);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-cell' +
      (d.getMonth() !== month ? ' other' : '') +
      (dateStr === today ? ' today' : '') +
      (dateStr === selectedStr ? ' selected' : '');
    btn.textContent = d.getDate();
    btn.addEventListener('click', () => {
      datePickerSelected = d;
      renderDatePicker();
    });
    daysEl.appendChild(btn);
  }
}

function closeDatePicker() {
  document.getElementById('datePickerModal').classList.remove('active');
  datePickerInput = null;
}

let timePickerInput = null;
let timePickerHour = 12;
let timePickerMinute = 0;
let timePickerAmPm = 'AM';
let timePickerMode = 'hour';

function openTimePicker(input) {
  timePickerInput = input;
  timePickerMode = 'hour';
  const val = input.value;
  if (val && /^\d{1,2}:\d{2}$/.test(val)) {
    const [h, m] = val.split(':').map(Number);
    const h24 = h % 24;
    timePickerMinute = m;
    timePickerAmPm = h24 < 12 ? 'AM' : 'PM';
    let h12 = h24 % 12;
    if (h12 === 0) h12 = 12;
    timePickerHour = h12;
  } else {
    const now = new Date();
    const h24 = now.getHours();
    timePickerMinute = now.getMinutes();
    timePickerAmPm = h24 < 12 ? 'AM' : 'PM';
    let h12 = h24 % 12;
    if (h12 === 0) h12 = 12;
    timePickerHour = h12;
  }
  document.getElementById('timePickerModal').classList.add('active');
  renderTimePicker();
}

function renderTimePicker() {
  document.getElementById('tpSub').textContent = timePickerMode === 'hour' ? 'SELECT HOUR' : 'SELECT MINUTE';
  document.getElementById('tpDisplay').textContent =
    String(timePickerHour).padStart(2, '0') + ':' + String(timePickerMinute).padStart(2, '0') + ' ' + timePickerAmPm;
  document.getElementById('tpAM').classList.toggle('active', timePickerAmPm === 'AM');
  document.getElementById('tpPM').classList.toggle('active', timePickerAmPm === 'PM');
  const dial = document.getElementById('tpDial');
  dial.innerHTML = '';
  // Both hour and minute dials show 12 evenly-spaced marks. Minutes snap to
  // 5-minute increments, which is precise enough for scheduling and keeps
  // the dial readable (60 crammed numbers is impractical to tap).
  const radius = 40;
  const step = timePickerMode === 'hour' ? 1 : 5;
  const nearestStep = Math.round(timePickerMinute / 5) * 5 % 60;
  for (let i = 0; i < 12; i++) {
    const n = timePickerMode === 'hour' ? (i === 0 ? 12 : i) : i * step;
    const angle = (i / 12 * 360) - 90;
    const rad = angle * Math.PI / 180;
    const x = 50 + Math.cos(rad) * radius;
    const y = 50 + Math.sin(rad) * radius;
    const btn = document.createElement('button');
    btn.type = 'button';
    const isSelected = timePickerMode === 'hour' ? n === timePickerHour : n === nearestStep;
    btn.className = 'dial-number' + (isSelected ? ' selected' : '');
    btn.textContent = timePickerMode === 'hour' ? n : String(n).padStart(2, '0');
    btn.style.left = x + '%';
    btn.style.top = y + '%';
    btn.addEventListener('click', () => {
      if (timePickerMode === 'hour') {
        timePickerHour = n;
        timePickerMode = 'minute';
        renderTimePicker();
      } else {
        timePickerMinute = n;
        renderTimePicker();
      }
    });
    dial.appendChild(btn);
  }
}

function closeTimePicker() {
  document.getElementById('timePickerModal').classList.remove('active');
  timePickerInput = null;
}

document.getElementById('dpPrev').addEventListener('click', () => { datePickerView = addMonths(datePickerView, -1); renderDatePicker(); });
document.getElementById('dpNext').addEventListener('click', () => { datePickerView = addMonths(datePickerView, 1); renderDatePicker(); });
document.getElementById('dpClear').addEventListener('click', () => { if (datePickerInput) datePickerInput.value = ''; closeDatePicker(); });
document.getElementById('dpCancel').addEventListener('click', closeDatePicker);
document.getElementById('dpDone').addEventListener('click', () => {
  if (datePickerInput && datePickerSelected) datePickerInput.value = toISODate(datePickerSelected);
  closeDatePicker();
});
document.getElementById('dpToday').addEventListener('click', () => {
  const now = new Date();
  datePickerSelected = now;
  datePickerView = new Date(now.getFullYear(), now.getMonth(), 1);
  renderDatePicker();
  if (datePickerInput) datePickerInput.value = toISODate(now);
  closeDatePicker();
});
document.getElementById('tpAM').addEventListener('click', () => { timePickerAmPm = 'AM'; renderTimePicker(); });
document.getElementById('tpPM').addEventListener('click', () => { timePickerAmPm = 'PM'; renderTimePicker(); });
document.getElementById('tpCancel').addEventListener('click', closeTimePicker);
document.getElementById('tpDone').addEventListener('click', () => {
  if (timePickerInput) {
    let hour24 = timePickerHour;
    if (timePickerHour === 12) hour24 = timePickerAmPm === 'AM' ? 0 : 12;
    else hour24 = timePickerAmPm === 'AM' ? timePickerHour : timePickerHour + 12;
    timePickerInput.value = String(hour24).padStart(2, '0') + ':' + String(timePickerMinute).padStart(2, '0');
  }
  closeTimePicker();
});
document.getElementById('tStartDate').addEventListener('click', () => openDatePicker(document.getElementById('tStartDate')));
document.getElementById('tDueDate').addEventListener('click', () => openDatePicker(document.getElementById('tDueDate')));
document.getElementById('tStartTime').addEventListener('click', () => openTimePicker(document.getElementById('tStartTime')));
document.getElementById('tDueTime').addEventListener('click', () => openTimePicker(document.getElementById('tDueTime')));

// Search functionality
function openSearch() {
  document.getElementById('searchOverlay').classList.add('active');
  const input = document.getElementById('searchInput');
  input.value = '';
  searchSelectedIndex = -1;
  renderSearchResults('');
  setTimeout(() => input.focus(), 50);
}

function closeSearch() {
  document.getElementById('searchOverlay').classList.remove('active');
}

function renderSearchResults(query) {
  const results = document.getElementById('searchResults');
  results.innerHTML = '';
  if (!query || query.trim().length < 1) {
    results.innerHTML = '<div class="search-empty">Start typing to search across all tasks...</div>';
    return;
  }
  const q = query.toLowerCase().trim();
  let visible = getFilteredTasks();
  if (currentUser.role !== 'manager') visible = visible.filter(t => t.assignees && t.assignees.includes(currentUser.email));
  const matched = visible.filter(t => {
    return (t.title && t.title.toLowerCase().includes(q)) ||
           (t.desc && t.desc.toLowerCase().includes(q)) ||
           (t.notes && t.notes.toLowerCase().includes(q));
  }).slice(0, 20);
  if (matched.length === 0) {
    results.innerHTML = '<div class="search-empty">No tasks found matching "' + escapeHtml(query) + '"</div>';
    return;
  }
  matched.forEach((task, idx) => {
    const item = document.createElement('div');
    item.className = 'search-result' + (idx === searchSelectedIndex ? ' selected' : '');
    item.dataset.idx = idx;
    const listInfo = findList(task.listId);
    const listName = listInfo ? listInfo.list.name : '';
    const assigneeName = userMap[task.assignee]?.name || task.assignee;
    item.innerHTML =
      '<div class="search-result-title">' + escapeHtml(task.title) + '</div>' +
      '<div class="search-result-meta">' + escapeHtml(assigneeName) + (listName ? ' &bull; ' + escapeHtml(listName) : '') + ' &bull; ' + escapeHtml(task.status) + '</div>';
    item.addEventListener('click', () => {
      closeSearch();
      openTask(task.id);
    });
    results.appendChild(item);
  });
}

document.getElementById('searchBtn').addEventListener('click', openSearch);
document.getElementById('searchInput').addEventListener('input', e => {
  searchSelectedIndex = -1;
  renderSearchResults(e.target.value);
});
document.getElementById('searchInput').addEventListener('keydown', e => {
  const results = document.querySelectorAll('.search-result');
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    searchSelectedIndex = Math.min(results.length - 1, searchSelectedIndex + 1);
    renderSearchResults(document.getElementById('searchInput').value);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    searchSelectedIndex = Math.max(-1, searchSelectedIndex - 1);
    renderSearchResults(document.getElementById('searchInput').value);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (searchSelectedIndex >= 0 && results[searchSelectedIndex]) {
      results[searchSelectedIndex].click();
    } else if (results[0]) {
      results[0].click();
    }
  } else if (e.key === 'Escape') {
    closeSearch();
  }
});
document.getElementById('searchOverlay').addEventListener('click', e => {
  if (e.target.id === 'searchOverlay') closeSearch();
});

// Quick add with natural language parsing
document.getElementById('quickAddInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const raw = e.target.value.trim();
    if (!raw) return;
    const listId = activeListId;
    if (!listId) { alert('Select a list from the sidebar first.'); return; }
    // Students can only create tasks in their own lists
    if (currentUser.role !== 'manager' && !canManageList(listId)) { alert('You can only create tasks in your own lists.'); return; }
    const parsed = parseQuickAdd(raw);
    const studentOptions = Object.entries(userMap).filter(([_, u]) => u.role === 'student').map(([email]) => email);
    const listInfo = findList(listId);
    let assignee = currentUser.role === 'manager' ? (studentOptions[0] || currentUser.email) : currentUser.email;
    if (currentUser.role === 'manager' && listInfo) {
      const ownerEmail = getSpaceOwnerEmail(listInfo.space.id);
      if (ownerEmail && studentOptions.includes(ownerEmail)) assignee = ownerEmail;
    }
    const newTask = {
      id: generateId(),
      title: parsed.title,
      listId,
      status: 'Planned',
      assignee,
      assignees: [assignee],
      priority: parsed.priority,
      repeat: '',
      reminder: 0,
      startDate: parsed.startDate || toISODate(new Date()),
      startTime: parsed.startTime,
      dueDate: parsed.dueDate || parsed.startDate || toISODate(new Date()),
      dueTime: parsed.startTime || '',
      desc: '',
      notes: '',
      subtasks: [],
      comments: [],
      timeLogged: 0,
      customFields: {},
      dependencies: [],
      tags: [],
      attachments: [],
      activity: [],
      attendance: ''
    };
    tasks.push(newTask);
    addActivity(newTask, 'created task via quick add');
    saveTasks();
    syncTaskToSupabase(newTask);
    e.target.value = '';
    renderSidebar();
    render();
  }
});

// Reminder checking
function checkReminders() {
  // Phone reminders already cover this device when they are on.
  if (!currentUser || (window.HSSchool && HSSchool.remindersOn())) return;
  const now = new Date();
  const today = toISODate(now);
  let visible = getFilteredTasks();
  if (currentUser.role !== 'manager') visible = visible.filter(t => t.assignee === currentUser.email);
  visible.forEach(task => {
    if (!task.reminder || task.reminder <= 0) return;
    if (!task.startDate || !task.startTime) return;
    if (task.status === 'Completed' || task.status === 'Cancelled') return;
    const taskStart = new Date(task.startDate + 'T' + task.startTime + ':00');
    const remindAt = new Date(taskStart.getTime() - task.reminder * 60000);
    const reminderKey = task.id + '|' + task.startDate;
    if (now >= remindAt && now <= taskStart && !shownReminders.has(reminderKey)) {
      shownReminders.add(reminderKey);
      if (window.Notification && Notification.permission === 'granted') {
        new Notification('Upcoming: ' + task.title, {
          body: 'Starts at ' + formatTime12(task.startTime) + (task.dueTime ? ', due ' + formatTime12(task.dueTime) : ''),
          tag: reminderKey
        });
      }
    }
  });
}

function startReminderChecker() {
  if (reminderCheckInterval) clearInterval(reminderCheckInterval);
  reminderCheckInterval = setInterval(checkReminders, 30000);
  checkReminders();
}

// Cmd+K shortcut for search + keyboard shortcuts
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault();
    if (document.getElementById('searchOverlay').classList.contains('active')) closeSearch();
    else openSearch();
  }
  // Keyboard shortcuts (only when no input is focused)
  const tag = document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (document.getElementById('modal').classList.contains('active')) return;
  if (document.getElementById('searchOverlay').classList.contains('active')) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'n') { e.preventDefault(); if (currentUser && currentUser.role === 'manager') openTask(null); }
  else if (e.key === 'd' && !e.metaKey && !e.ctrlKey) { if (currentUser) switchView(homeView()); }
  else if (e.key === 'b' && !e.metaKey && !e.ctrlKey) { if (currentUser && currentUser.role === 'manager') switchView('board'); }
  else if (e.key === 'l' && !e.metaKey && !e.ctrlKey) { if (currentUser) switchView('list'); }
  else if (e.key === 'c' && !e.metaKey && !e.ctrlKey) { if (currentUser) switchView('calendar'); }
  else if (e.key === 'g' && !e.metaKey && !e.ctrlKey) { if (currentUser && currentUser.role === 'manager') switchView('gantt'); }
  else if (e.key === 'm' && !e.metaKey && !e.ctrlKey) { if (currentUser) switchView('myTasks'); }
});

// ===== Feature 1: My Tasks View =====
function renderMyTasks() {
  const content = document.getElementById('myTasksContent');
  content.innerHTML = '';
  setPageHeading('My lessons', (currentUser.name || 'You') + ' · To do');
  let visible = getFilteredTasks();
  if (currentUser.role === 'manager') {
    // Manager sees all, but My Tasks is more of a personal view — show all tasks grouped
  } else {
    visible = visible.filter(t => t.assignees && t.assignees.includes(currentUser.email));
  }
  const today = toISODate(new Date());
  const groups = {
    overdue: { label: 'Overdue', items: [], class: 'overdue' },
    today: { label: 'Today', items: [], class: 'today' },
    upcoming: { label: 'Upcoming', items: [], class: '' },
    nodate: { label: 'No Date', items: [], class: '' }
  };
  visible.forEach(t => {
    if (t.status === 'Completed' || t.status === 'Cancelled') return;
    const d = getDisplayDate(t);
    if (!d) groups.nodate.items.push(t);
    else if (d < today) groups.overdue.items.push(t);
    else if (d === today) groups.today.items.push(t);
    else groups.upcoming.items.push(t);
  });
  // Sort each group
  Object.values(groups).forEach(g => g.items.sort((a, b) => (getDisplayDate(a) || 'zz').localeCompare(getDisplayDate(b) || 'zz')));
  Object.entries(groups).forEach(([key, group]) => {
    if (group.items.length === 0) return;
    const section = document.createElement('div');
    section.className = 'my-tasks-group';
    const header = document.createElement('div');
    header.className = 'my-tasks-group-header ' + group.class;
    header.innerHTML = '<span>&#9662;</span> ' + escapeHtml(group.label) + ' <span class="count">' + group.items.length + '</span>';
    section.appendChild(header);
    group.items.forEach(task => {
      const item = createMyTaskItem(task);
      section.appendChild(item);
    });
    content.appendChild(section);
  });
  if (content.children.length === 0) {
    content.innerHTML = '<div class="dash-empty">Nothing left to do. Great job!</div>';
  }
}

function createMyTaskItem(task) {
  const item = document.createElement('div');
  item.className = 'my-tasks-item' + (task.status === 'Completed' ? ' completed' : '');
  const isDone = task.status === 'Completed';
  const d = getDisplayDate(task);
  const today = toISODate(new Date());
  const dateClass = d && d < today ? 'overdue' : '';
  const listInfo = findList(task.listId);
  const listName = listInfo ? listInfo.list.name : '';
  const tagsHtml = (task.tags || []).map(tag => '<span class="tag" style="background:' + getTagColor(tag) + '22;color:' + getTagColor(tag) + '">' + escapeHtml(tag) + '</span>').join('');
  item.innerHTML =
    '<div class="mt-checkbox' + (isDone ? ' done' : '') + '">&#10003;</div>' +
    '<div class="mt-title">' + escapeHtml(task.title) + ' ' + tagsHtml + '</div>' +
    '<div class="mt-meta"><span class="badge priority-' + task.priority.toLowerCase() + '">' + task.priority + '</span>' + (listName ? '<span>' + escapeHtml(listName) + '</span>' : '') + '</div>' +
    '<div class="mt-date ' + dateClass + '">' + (d || 'No date') + '</div>';
  item.querySelector('.mt-checkbox').addEventListener('click', e => {
    e.stopPropagation();
    const editable = currentUser.role === 'manager' || (task.assignees && task.assignees.includes(currentUser.email));
    if (!editable) return;
    task.status = isDone ? 'Planned' : 'Completed';
    if (task.status === 'Completed' && task.repeat) generateRecurringInstance(task);
    saveTasks();
    syncTaskToSupabase(task);
    addActivity(task, 'status changed to ' + task.status);
    renderMyTasks();
    renderSidebar();
  });
  item.addEventListener('click', e => { if (!e.target.closest('.mt-checkbox')) openTask(task.id); });
  return item;
}

// ===== Feature 2: Tags =====
function getTagColor(tag) {
  const dark = document.body.classList.contains('dark');
  if (!tag) return dark ? '#e7e5e4' : '#3f3a34';
  if (TAG_COLOR_INDEX[tag] == null) {
    let hash = 0;
    for (let i = 0; i < tag.length; i++) hash = ((hash << 5) - hash + tag.charCodeAt(i)) | 0;
    TAG_COLOR_INDEX[tag] = Math.abs(hash) % TAG_COLOR_PALETTE.length;
  }
  const pair = TAG_COLOR_PALETTE[TAG_COLOR_INDEX[tag]];
  return dark ? pair.dark : pair.light;
}

function getAllTags() {
  const set = new Set();
  tasks.forEach(t => (t.tags || []).forEach(tag => set.add(tag)));
  return Array.from(set).sort();
}

function renderTagsInput(task) {
  const wrap = document.getElementById('tagsWrap');
  // Remove existing tag chips
  wrap.querySelectorAll('.tag').forEach(t => t.remove());
  const input = document.getElementById('tagsInput');
  input.value = '';
  (task && task.tags || []).forEach(tag => {
    const chip = document.createElement('span');
    chip.className = 'tag';
    chip.style.background = getTagColor(tag) + '22';
    chip.style.color = getTagColor(tag);
    chip.innerHTML = escapeHtml(tag) + ' <span class="tag-remove">&times;</span>';
    chip.querySelector('.tag-remove').addEventListener('click', () => {
      if (!task) return;
      task.tags = task.tags.filter(t => t !== tag);
      saveTasks();
      syncTaskToSupabase(task);
      renderTagsInput(task);
    });
    wrap.insertBefore(chip, input);
  });
  input.disabled = !task;
}

document.getElementById('tagsInput').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  const val = e.target.value.trim().replace(/^#/, '');
  if (!val) return;
  if (!Array.isArray(task.tags)) task.tags = [];
  if (!task.tags.includes(val)) {
    task.tags.push(val);
    saveTasks();
    syncTaskToSupabase(task);
  }
  e.target.value = '';
  renderTagsInput(task);
});

// ===== Feature 3: Group-by in List View =====
function renderListGroupByBar() {
  // This is rendered at the top of the list view
}

// ===== Feature 4: Saved Views =====
function loadSavedViews() {
  try { savedViews = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY) || '[]'); } catch { savedViews = []; }
}
function saveSavedViews() { cacheSet(SAVED_VIEWS_KEY, savedViews); saveAccountState('savedViews', savedViews); }

function renderSavedViewsBar() {
  const bar = document.getElementById('savedViewsBar');
  if (!currentUser || currentView === 'documents' || savedViews.length === 0) { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';
  bar.innerHTML = '';
  savedViews.forEach((sv, idx) => {
    const chip = document.createElement('div');
    chip.className = 'saved-view-chip';
    chip.innerHTML = escapeHtml(sv.name) + ' <span class="sv-del">&times;</span>';
    chip.addEventListener('click', e => {
      if (e.target.classList.contains('sv-del')) {
        savedViews.splice(idx, 1);
        saveSavedViews();
        renderSavedViewsBar();
        return;
      }
      applySavedView(sv);
    });
    bar.appendChild(chip);
  });
  const addChip = document.createElement('div');
  addChip.className = 'saved-view-chip';
  addChip.style.borderStyle = 'dashed';
  addChip.textContent = '+ Save Current View';
  addChip.addEventListener('click', saveCurrentView);
  bar.appendChild(addChip);
}

function saveCurrentView() {
  const name = prompt('Name this view:', 'My View');
  if (!name) return;
  const sv = {
    name: name.trim(),
    view: currentView,
    activeListId,
    filterHidden: {
      students: Array.from(filterHidden.students),
      folders: Array.from(filterHidden.folders),
      spaces: Array.from(filterHidden.spaces)
    },
    listGroupBy,
    listSortCol,
    listSortDir,
    activeTagFilter
  };
  savedViews.push(sv);
  saveSavedViews();
  renderSavedViewsBar();
}

function applySavedView(sv) {
  if (sv.view) switchView(sv.view);
  if (sv.activeListId) { activeListId = sv.activeListId; }
  if (sv.filterHidden) {
    filterHidden.students = new Set(sv.filterHidden.students || []);
    filterHidden.folders = new Set(sv.filterHidden.folders || []);
    filterHidden.spaces = new Set(sv.filterHidden.spaces || []);
  }
  if (sv.listGroupBy) listGroupBy = sv.listGroupBy;
  if (sv.listSortCol) listSortCol = sv.listSortCol;
  if (sv.listSortDir) listSortDir = sv.listSortDir;
  if (sv.activeTagFilter !== undefined) activeTagFilter = sv.activeTagFilter;
  renderFilterBar();
  render();
}

// ===== Feature 5: Natural Language Quick Add =====
function parseQuickAdd(text) {
  const result = { title: text, priority: 'Medium', startDate: '', startTime: '', dueDate: '', dueTime: '' };
  let working = text;
  // Parse priority: #high, #medium, #low, #optional
  const priorityMatch = working.match(/#(high|medium|low|optional)/i);
  if (priorityMatch) {
    result.priority = priorityMatch[1].charAt(0).toUpperCase() + priorityMatch[1].slice(1).toLowerCase();
    working = working.replace(priorityMatch[0], '').trim();
  }
  // Parse "today", "tomorrow", "next week"
  const today = new Date();
  if (/\btoday\b/i.test(working)) { result.startDate = toISODate(today); working = working.replace(/\btoday\b/i, '').trim(); }
  if (/\btomorrow\b/i.test(working)) { const t = addDays(today, 1); result.startDate = toISODate(t); working = working.replace(/\btomorrow\b/i, '').trim(); }
  if (/\bnext week\b/i.test(working)) { const t = addDays(today, 7); result.startDate = toISODate(t); working = working.replace(/\bnext week\b/i, '').trim(); }
  // Parse "at 9am", "at 3:30pm", "at 14:00"
  const timeMatch = working.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (timeMatch) {
    let h = parseInt(timeMatch[1], 10);
    const m = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;
    const ampm = timeMatch[3] ? timeMatch[3].toLowerCase() : '';
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    result.startTime = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
    working = working.replace(timeMatch[0], '').trim();
  }
  // Parse "on Monday", "on Tue"
  const dayMatch = working.match(/\bon\s+(\w{3,9})\b/i);
  if (dayMatch) {
    const dayName = dayMatch[1].toLowerCase().substring(0, 3);
    const dayIdx = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(dayName);
    if (dayIdx >= 0) {
      let diff = dayIdx - today.getDay();
      if (diff <= 0) diff += 7;
      result.startDate = toISODate(addDays(today, diff));
      working = working.replace(dayMatch[0], '').trim();
    }
  }
  // Parse YYYY-MM-DD
  const dateMatch = working.match(/(\d{4}-\d{2}-\d{2})/);
  if (dateMatch) { result.startDate = dateMatch[1]; working = working.replace(dateMatch[1], '').trim(); }
  result.title = working.replace(/\s+/g, ' ').trim() || text;
  if (result.startDate && !result.dueDate) result.dueDate = result.startDate;
  return result;
}

// ===== Feature 6: Progress Report (PDF) =====
function generateReport() {
  const period = prompt('Report period: (1) This week  (2) This month  (3) All time', '1');
  if (!period) return;
  const now = new Date();
  let startDate, endDate, periodLabel;
  if (period === '1') {
    startDate = startOfWeek(now);
    endDate = addDays(startDate, 6);
    periodLabel = 'Week of ' + formatShortDate(startDate);
  } else if (period === '2') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    periodLabel = MONTH_NAMES[now.getMonth()] + ' ' + now.getFullYear();
  } else {
    startDate = new Date(2000, 0, 1);
    endDate = now;
    periodLabel = 'All Time';
  }
  const startStr = toISODate(startDate);
  const endStr = toISODate(endDate);
  let visible = getFilteredTasks();
  if (currentUser.role !== 'manager') visible = visible.filter(t => t.assignees && t.assignees.includes(currentUser.email));
  const periodTasks = visible.filter(t => {
    const d = getDisplayDate(t);
    return d && d >= startStr && d <= endStr;
  });
  const students = Object.entries(userMap).filter(([_, u]) => u.role === 'student');
  const printArea = document.getElementById('printArea');
  let html = '<h1>Home Schooling &amp; Sports Training Report</h1>';
  html += '<div class="meta">Period: ' + escapeHtml(periodLabel) + '<br>Generated: ' + now.toLocaleString() + '<br>By: ' + escapeHtml(currentUser.name) + '</div>';
  // Summary
  const completed = periodTasks.filter(t => t.status === 'Completed');
  const planned = periodTasks.filter(t => t.status === 'Planned');
  const inProgress = periodTasks.filter(t => t.status === 'In Progress');
  const overdue = periodTasks.filter(t => { const d = getDisplayDate(t); return d && d < toISODate(now) && t.status !== 'Completed' && t.status !== 'Cancelled'; });
  html += '<div class="section"><h4>Summary</h4><p>Total tasks: ' + periodTasks.length + '<br>Completed: ' + completed.length + '<br>In Progress: ' + inProgress.length + '<br>Planned: ' + planned.length + '<br>Overdue: ' + overdue.length + '</p></div>';
  // Per student breakdown
  students.forEach(([email, u]) => {
    const studentTasks = periodTasks.filter(t => t.assignees && t.assignees.includes(email));
    if (studentTasks.length === 0) return;
    const studentCompleted = studentTasks.filter(t => t.status === 'Completed');
    const rate = studentTasks.length ? Math.round(studentCompleted.length / studentTasks.length * 100) : 0;
    html += '<div class="section"><h4>' + escapeHtml(u.name) + ' - Completion: ' + rate + '%</h4>';
    // Per list breakdown
    const lists = getAllLists();
    lists.forEach(list => {
      const listTasks = studentTasks.filter(t => t.listId === list.id);
      if (listTasks.length === 0) return;
      const listCompleted = listTasks.filter(t => t.status === 'Completed');
      html += '<p><strong>' + escapeHtml(list.name) + '</strong>: ' + listCompleted.length + '/' + listTasks.length + ' completed';
      // Attendance for sports
      const attended = listTasks.filter(t => t.attendance === 'Attended').length;
      const missed = listTasks.filter(t => t.attendance === 'Missed').length;
      if (attended + missed > 0) html += ' | Attendance: ' + attended + ' attended, ' + missed + ' missed (' + Math.round(attended / (attended + missed) * 100) + '%)';
      html += '</p>';
    });
    html += '</div>';
  });
  // Task list
  html += '<div class="section"><h4>Task Details</h4>';
  periodTasks.forEach(t => {
    const listInfo = findList(t.listId);
    html += '<p><strong>' + escapeHtml(t.title) + '</strong> - ' + escapeHtml(t.status) + ' | ' + escapeHtml(t.priority) + ' | Due: ' + (t.dueDate || 'N/A');
    if (t.attendance) html += ' | Attendance: ' + escapeHtml(t.attendance);
    if (t.timeLogged) html += ' | Time: ' + Math.floor(t.timeLogged / 60) + 'h ' + (t.timeLogged % 60) + 'm';
    html += '</p>';
  });
  html += '</div>';
  printArea.innerHTML = html;
  printArea.style.display = 'block';
  window.print();
  printArea.style.display = 'none';
}

// ===== Feature 7: Attendance Tracking =====
function isSportsTask(task) {
  const listInfo = findList(task.listId);
  if (!listInfo) return false;
  const spaceName = listInfo.space.name.toLowerCase();
  const folderName = listInfo.folder.name.toLowerCase();
  return spaceName.includes('activities') || spaceName.includes('sport') || folderName.includes('physical education');
}

function setAttendance(task, status) {
  task.attendance = status;
  saveTasks();
  syncTaskToSupabase(task);
  addActivity(task, 'attendance marked as ' + status);
  renderAttendance(task);
}

function renderAttendance(task) {
  const field = document.getElementById('attendanceField');
  if (!task || !isSportsTask(task)) { field.style.display = 'none'; return; }
  field.style.display = 'block';
  field.querySelectorAll('.attendance-btn').forEach(btn => {
    btn.classList.remove('attended', 'missed', 'cancelled');
    if (btn.dataset.attendance === task.attendance) {
      btn.classList.add(task.attendance.toLowerCase());
    }
  });
  // Show attendance rate for this student's sports tasks in the same list
  const rateEl = document.getElementById('attendanceRate');
  if (task.assignees && task.assignees.length) {
    const sportsTasks = tasks.filter(t => t.listId === task.listId && t.assignees && t.assignees.some(a => task.assignees.includes(a)) && t.attendance);
    const attended = sportsTasks.filter(t => t.attendance === 'Attended').length;
    const missed = sportsTasks.filter(t => t.attendance === 'Missed').length;
    const total = attended + missed;
    if (total > 0) rateEl.textContent = 'Attendance rate: ' + Math.round(attended / total * 100) + '% (' + attended + ' attended, ' + missed + ' missed)';
    else rateEl.textContent = '';
  } else rateEl.textContent = '';
}

document.querySelectorAll('.attendance-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const id = document.getElementById('modal').dataset.id;
    const task = id ? tasks.find(t => t.id === id) : null;
    if (!task) return;
    const editable = currentUser.role === 'manager' || (task.assignees && task.assignees.includes(currentUser.email));
    if (!editable) return;
    setAttendance(task, btn.dataset.attendance);
  });
});

// ===== Feature 8: Automations =====
function loadAutomations() {
  try { automations = JSON.parse(localStorage.getItem(AUTOMATIONS_KEY) || '[]'); } catch { automations = []; }
}
function saveAutomations() { cacheSet(AUTOMATIONS_KEY, automations); saveAccountState('automations', automations); }

function renderAutomations() {
  const list = document.getElementById('automationList');
  list.innerHTML = '';
  if (automations.length === 0) {
    list.innerHTML = '<div class="search-empty">No automations yet. Create one below.</div>';
    return;
  }
  const triggerLabels = { completed: 'Task is completed', overdue: 'Task becomes overdue', 'status-changed': 'Status changes', missed: 'Sports session marked Missed' };
  const actionLabels = { 'create-followup': 'Create follow-up task', 'set-priority-high': 'Set priority to High', 'move-delayed': 'Move to Delayed status', 'notify-manager': 'Notify manager' };
  automations.forEach((auto, idx) => {
    const row = document.createElement('div');
    row.className = 'automation-row';
    row.innerHTML = '<span class="auto-trigger">When ' + escapeHtml(triggerLabels[auto.trigger] || auto.trigger) + '</span><span class="auto-arrow">&rarr;</span><span class="auto-action">' + escapeHtml(actionLabels[auto.action] || auto.action) + '</span><div style="flex:1"></div><button type="button" class="subtask-del">&times;</button>';
    row.querySelector('.subtask-del').addEventListener('click', () => {
      automations.splice(idx, 1);
      saveAutomations();
      renderAutomations();
    });
    list.appendChild(row);
  });
}

function runAutomations(event, task) {
  automations.forEach(auto => {
    if (auto.trigger !== event) return;
    if (auto.action === 'create-followup' && task.startDate) {
      const nextD = addDays(new Date(task.startDate), 7);
      const followup = { ...task, id: generateId(), title: task.title + ' (follow-up)', status: 'Planned', startDate: toISODate(nextD), dueDate: task.dueDate ? toISODate(addDays(new Date(task.dueDate), 7)) : toISODate(nextD), subtasks: [], comments: [], timeLogged: 0, dependencies: [], activity: [] };
      tasks.push(followup);
      saveTasks();
      syncTaskToSupabase(followup);
    } else if (auto.action === 'set-priority-high') {
      task.priority = 'High';
      saveTasks();
      syncTaskToSupabase(task);
    } else if (auto.action === 'move-delayed') {
      task.status = 'Delayed';
      saveTasks();
      syncTaskToSupabase(task);
    } else if (auto.action === 'notify-manager') {
      if (window.Notification && Notification.permission === 'granted') {
        new Notification('Automation: ' + task.title, { body: 'Trigger: ' + event });
      }
    }
  });
}

document.getElementById('addAutomationBtn').addEventListener('click', () => {
  const trigger = document.getElementById('autoTrigger').value;
  const action = document.getElementById('autoAction').value;
  automations.push({ trigger, action });
  saveAutomations();
  renderAutomations();
});

function openAutomationModal() { renderAutomations(); document.getElementById('automationModal').classList.add('active'); }
function closeAutomationModal() { document.getElementById('automationModal').classList.remove('active'); }
document.getElementById('automationBtn').addEventListener('click', openAutomationModal);
document.getElementById('closeAutomation').addEventListener('click', closeAutomationModal);
document.getElementById('closeAutomationBtn').addEventListener('click', closeAutomationModal);

// ===== Feature 9: Activity Log =====
function addActivity(task, text) {
  if (!task) return;
  if (!Array.isArray(task.activity)) task.activity = [];
  task.activity.unshift({ id: generateId(), text, author: currentUser.email, createdAt: new Date().toISOString() });
  if (task.activity.length > 50) task.activity = task.activity.slice(0, 50);
  saveTasks();
  syncTaskToSupabase(task);
}

function renderActivityLog(task) {
  const list = document.getElementById('activityList');
  list.innerHTML = '';
  const activities = (task && task.activity) || [];
  if (activities.length === 0) {
    list.innerHTML = '<div class="search-empty">No activity yet. Changes to this task will be logged here.</div>';
    return;
  }
  activities.forEach(a => {
    const item = document.createElement('div');
    item.className = 'activity-item';
    const author = userMap[a.author]?.name || a.author;
    const time = new Date(a.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    item.innerHTML = '<span class="activity-time">' + time + '</span><span class="activity-text">' + escapeHtml(author) + ' ' + escapeHtml(a.text) + '</span>';
    list.appendChild(item);
  });
}

// ===== Feature 10: Workload View =====
function renderWorkload() {
  const content = document.getElementById('workloadContent');
  content.innerHTML = '';
  setPageHeading('Workload', 'Capacity per student per day');
  const start = startOfWeek(new Date());
  const students = Object.entries(userMap).filter(([_, u]) => u.role === 'student');
  let visible = getFilteredTasks();
  if (currentUser.role !== 'manager') visible = visible.filter(t => t.assignees && t.assignees.includes(currentUser.email));
  const grid = document.createElement('div');
  grid.className = 'workload-grid';
  // Header row
  const corner = document.createElement('div');
  corner.className = 'workload-header-cell';
  grid.appendChild(corner);
  const todayStr = toISODate(new Date());
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    const ds = toISODate(d);
    const cell = document.createElement('div');
    cell.className = 'workload-header-cell' + (ds === todayStr ? ' today' : '');
    cell.innerHTML = DAY_NAMES[d.getDay()] + '<br>' + d.getDate();
    grid.appendChild(cell);
  }
  // Student rows
  students.forEach(([email, u]) => {
    const nameCell = document.createElement('div');
    nameCell.className = 'workload-name-cell';
    nameCell.textContent = u.name.split(' ')[0];
    grid.appendChild(nameCell);
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const ds = toISODate(d);
      const dayTasks = visible.filter(t => t.assignees && t.assignees.includes(email) && getDisplayDate(t) === ds && t.status !== 'Cancelled');
      const count = dayTasks.length;
      const cell = document.createElement('div');
      cell.className = 'workload-cell';
      if (count > 0) {
        cell.classList.add(count <= 2 ? 'light' : count <= 4 ? 'medium' : 'heavy');
        cell.textContent = count;
        cell.title = count + ' tasks on ' + ds;
        cell.addEventListener('click', () => { calendarDate = d; switchView('calendar'); setCalendarMode('day'); });
      }
      grid.appendChild(cell);
    }
  });
  content.appendChild(grid);
}

// ===== Feature 11: Multiple Assignees =====
// Assignees are chosen from the private directory (hs_users), not typed in.
function normalizeAssigneeList(emails) {
  const out = [];
  (emails || []).forEach(email => {
    const key = String(email || '').trim().toLowerCase();
    if (key && !out.includes(key)) out.push(key);
  });
  return out;
}

function assignableStudents() {
  return Object.entries(userMap)
    .filter(([, user]) => user && user.role === 'student')
    .map(([email, user]) => ({
      email: String(email).toLowerCase(),
      name: (user.name && String(user.name).trim()) || 'Student'
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

function assigneeLabel(email) {
  const key = String(email || '').toLowerCase();
  const info = userMap[key];
  if (info && info.name && String(info.name).trim()) return String(info.name).trim();
  return key || 'Student';
}

function initialAssignees(task, isManager) {
  if (task) return normalizeAssigneeList([task.assignee].concat(task.assignees || []));
  if (!isManager) return normalizeAssigneeList([currentUser && currentUser.email]);
  const listInfo = activeListId ? findList(activeListId) : null;
  const owner = listInfo ? String(getSpaceOwnerEmail(listInfo.space.id) || '').toLowerCase() : '';
  const students = assignableStudents();
  if (owner && students.some(student => student.email === owner)) return [owner];
  return students[0] ? [students[0].email] : [];
}

function peopleForAssigneePicker(selected) {
  const people = assignableStudents();
  selected.forEach(email => {
    if (!people.some(person => person.email === email)) {
      people.push({ email, name: assigneeLabel(email) });
    }
  });
  return people;
}

function updateAssigneeSummary() {
  const summary = document.getElementById('tAssigneeSummary');
  if (!summary) return;
  if (!modalAssignees.length) {
    summary.textContent = 'Select assignee…';
    summary.classList.add('is-placeholder');
    return;
  }
  summary.textContent = modalAssignees.map(assigneeLabel).join(', ');
  summary.classList.remove('is-placeholder');
}

function closeAssigneeMenu() {
  const menu = document.getElementById('assigneeMenu');
  const btn = document.getElementById('tAssigneeButton');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function positionAssigneeMenu() {
  const btn = document.getElementById('tAssigneeButton');
  const menu = document.getElementById('assigneeMenu');
  if (!btn || !menu || menu.hidden) return;
  const rect = btn.getBoundingClientRect();
  menu.style.width = rect.width + 'px';
  menu.style.left = Math.max(8, rect.left) + 'px';
  const menuHeight = menu.offsetHeight || 0;
  const spaceBelow = window.innerHeight - rect.bottom;
  const top = (spaceBelow < menuHeight + 12 && rect.top > menuHeight + 12)
    ? rect.top - menuHeight - 4
    : rect.bottom + 4;
  menu.style.top = Math.max(8, top) + 'px';
}

function openAssigneeMenu() {
  const btn = document.getElementById('tAssigneeButton');
  const menu = document.getElementById('assigneeMenu');
  if (!btn || btn.disabled || !menu || menu.dataset.locked === 'true') return;
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  assigneeMenuIgnoreScroll = true;
  positionAssigneeMenu();
  requestAnimationFrame(() => { assigneeMenuIgnoreScroll = false; });
  const first = menu.querySelector('input:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
}

function renderAssigneePicker(selected, locked) {
  modalAssignees = normalizeAssigneeList(selected);
  const menu = document.getElementById('assigneeMenu');
  const btn = document.getElementById('tAssigneeButton');
  closeAssigneeMenu();
  menu.innerHTML = '';
  menu.dataset.locked = locked ? 'true' : 'false';
  btn.disabled = !!locked;
  const people = locked
    ? modalAssignees.map(email => ({ email, name: assigneeLabel(email) }))
    : peopleForAssigneePicker(modalAssignees);
  if (!people.length) {
    const empty = document.createElement('div');
    empty.className = 'assignee-empty';
    empty.textContent = 'No students available to assign.';
    menu.appendChild(empty);
  } else {
    people.forEach(person => {
      const label = document.createElement('label');
      label.className = modalAssignees.includes(person.email) ? 'selected' : '';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = person.email;
      input.checked = modalAssignees.includes(person.email);
      input.disabled = !!locked;
      input.setAttribute('role', 'option');
      input.setAttribute('aria-selected', input.checked ? 'true' : 'false');
      input.addEventListener('change', () => {
        if (locked) return;
        if (input.checked) {
          if (!modalAssignees.includes(person.email)) modalAssignees.push(person.email);
        } else {
          modalAssignees = modalAssignees.filter(email => email !== person.email);
        }
        input.setAttribute('aria-selected', input.checked ? 'true' : 'false');
        label.classList.toggle('selected', input.checked);
        updateAssigneeSummary();
      });
      const text = document.createElement('span');
      text.textContent = person.name;
      label.appendChild(input);
      label.appendChild(text);
      menu.appendChild(label);
    });
  }
  updateAssigneeSummary();
}

document.getElementById('tAssigneeButton').addEventListener('click', () => {
  const menu = document.getElementById('assigneeMenu');
  if (menu.hidden) openAssigneeMenu();
  else closeAssigneeMenu();
});
document.addEventListener('click', e => {
  const menu = document.getElementById('assigneeMenu');
  const btn = document.getElementById('tAssigneeButton');
  if (!menu || menu.hidden) return;
  if (menu.contains(e.target) || (btn && btn.contains(e.target))) return;
  closeAssigneeMenu();
});
window.addEventListener('resize', closeAssigneeMenu);
document.querySelector('#modal .modal').addEventListener('scroll', () => {
  if (assigneeMenuIgnoreScroll) { positionAssigneeMenu(); return; }
  closeAssigneeMenu();
});

// ===== Feature 12: Task Templates =====
function loadTemplates() {
  try { taskTemplates = JSON.parse(localStorage.getItem(TEMPLATES_KEY) || '[]'); } catch { taskTemplates = []; }
}
function saveTemplates() { cacheSet(TEMPLATES_KEY, taskTemplates); saveAccountState('templates', taskTemplates); }

function renderTemplates() {
  const list = document.getElementById('templateList');
  list.innerHTML = '';
  if (taskTemplates.length === 0) {
    list.innerHTML = '<div class="search-empty">No templates yet. Save one below.</div>';
    return;
  }
  taskTemplates.forEach((tpl, idx) => {
    const row = document.createElement('div');
    row.className = 'automation-row';
    row.innerHTML = '<span class="auto-trigger">' + escapeHtml(tpl.name) + '</span><div style="flex:1"></div><button type="button" class="btn btn-sm">Use</button><button type="button" class="subtask-del">&times;</button>';
    row.querySelector('.btn').addEventListener('click', () => {
      closeTemplateModal();
      const newTask = { ...tpl.data, id: generateId(), status: 'Planned', subtasks: (tpl.data.subtasks || []).map(s => ({ ...s, id: generateId(), done: false })), comments: [], timeLogged: 0, activity: [] };
      tasks.push(newTask);
      saveTasks();
      syncTaskToSupabase(newTask);
      renderSidebar();
      render();
      openTask(newTask.id);
    });
    row.querySelector('.subtask-del').addEventListener('click', () => {
      taskTemplates.splice(idx, 1);
      saveTemplates();
      renderTemplates();
    });
    list.appendChild(row);
  });
}

document.getElementById('saveTemplateBtn').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  const name = document.getElementById('templateName').value.trim();
  if (!task || !name) { alert('Open a task and enter a template name.'); return; }
  taskTemplates.push({ name, data: { ...task, id: undefined, activity: undefined, comments: undefined } });
  saveTemplates();
  document.getElementById('templateName').value = '';
  renderTemplates();
});

function openTemplateModal() { renderTemplates(); document.getElementById('templateModal').classList.add('active'); }
function closeTemplateModal() { document.getElementById('templateModal').classList.remove('active'); }
document.getElementById('templateBtn').addEventListener('click', openTemplateModal);
document.getElementById('closeTemplate').addEventListener('click', closeTemplateModal);
document.getElementById('closeTemplateBtn').addEventListener('click', closeTemplateModal);

// ===== Feature 13: File Attachments =====
function renderAttachments(task) {
  const list = document.getElementById('attachmentList');
  list.innerHTML = '';
  const atts = (task && task.attachments) || [];
  atts.forEach((att, idx) => {
    const row = document.createElement('div');
    row.className = 'attachment-item';
    const icon = att.type && att.type.startsWith('image/') ? '&#128247;' : '&#128206;';
    row.innerHTML = '<span class="att-icon">' + icon + '</span><span class="att-name">' + escapeHtml(att.name) + '</span><a href="' + escapeHtml(att.dataUrl || att.url || '') + '" download="' + escapeHtml(att.name) + '" style="font-size:12px;color:var(--primary)">Download</a><button type="button" class="att-del">&times;</button>';
    row.querySelector('.att-del').addEventListener('click', () => {
      task.attachments.splice(idx, 1);
      saveTasks();
      syncTaskToSupabase(task);
      renderAttachments(task);
    });
    list.appendChild(row);
  });
}

document.getElementById('attFileInput').addEventListener('change', e => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  const files = Array.from(e.target.files || []);
  files.forEach(file => {
    if (file.size > 500000) { alert('File "' + file.name + '" is too large (max 500KB for inline storage).'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      if (!Array.isArray(task.attachments)) task.attachments = [];
      task.attachments.push({ id: generateId(), name: file.name, type: file.type, dataUrl: reader.result, createdAt: new Date().toISOString() });
      saveTasks();
      syncTaskToSupabase(task);
      renderAttachments(task);
    };
    reader.readAsDataURL(file);
  });
  e.target.value = '';
});

// ===== Feature 14: List Color Coding =====
function getListCustomColor(list) {
  if (list && list.color) return list.color;
  return null;
}

function setListColor(listId, color) {
  const found = findList(listId);
  if (!found) return;
  found.list.color = color;
  saveSpaces();
  syncSpaceRowToSupabase(getSpaceOwnerEmail(found.space.id));
  renderSidebar();
  render();
}

// ===== Feature 15: Goals =====
// Goals, templates, automations and saved views live in the account. Anything an
// earlier version left on this device is moved up the first time it is seen.
async function saveAccountState(key, list) {
  const { error } = await supabaseClient.from('hs_user_state').upsert({ user_id: currentUser.id, key, data: list });
  if (error) { console.error('Settings save failed', error); toast('That change is on this device only. It could not be saved to your account.', 'problem'); }
  return !error;
}

async function loadAccountState() {
  loadSavedViews(); loadAutomations(); loadTemplates();
  const local = { savedViews, automations, templates: taskTemplates };
  const [state, goalRows] = await Promise.all([
    supabaseClient.from('hs_user_state').select('key, data'),
    supabaseClient.from('hs_goals').select('*').order('created_at'),
  ]);
  if (state.error) console.error('Settings load failed', state.error);
  else {
    const moved = localStorage.getItem('hst_state_moved') === '1';
    const saved = Object.fromEntries((state.data || []).map(row => [row.key, row.data]));
    const next = {};
    for (const key of Object.keys(local)) {
      next[key] = Array.isArray(saved[key]) ? saved[key].slice() : [];
      if (moved) continue;
      const extra = local[key].filter(item => !next[key].some(other => Core.same(other, item)));
      if (extra.length) { next[key].push(...extra); await saveAccountState(key, next[key]); }
    }
    savedViews = next.savedViews; automations = next.automations; taskTemplates = next.templates;
    cacheSet(SAVED_VIEWS_KEY, savedViews); cacheSet(AUTOMATIONS_KEY, automations); cacheSet(TEMPLATES_KEY, taskTemplates);
  }
  if (goalRows.error) console.error('Goals load failed', goalRows.error);
  else {
    goals = goalRows.data || [];
    await moveLocalGoals();
  }
  if (!state.error && !goalRows.error) { try { localStorage.setItem('hst_state_moved', '1'); } catch (err) { /* cache only */ } }
}

async function moveLocalGoals() {
  const old = readCache(GOALS_KEY, []);
  if (!Array.isArray(old) || !old.length) return;
  const manager = currentUser.role === 'manager';
  const rows = old.filter(goal => goal && goal.id && goal.name && !goals.some(saved => saved.id === goal.id))
    .filter(goal => manager || !goal.assignee || goal.assignee === currentUser.email)
    .map(goal => ({
      id: String(goal.id), name: String(goal.name).slice(0, 300), target: Math.max(0, parseInt(goal.target, 10) || 0), list_id: goal.listId || '',
      student_id: manager ? (goal.assignee ? (userMap[goal.assignee] && userMap[goal.assignee].authId) || null : null) : currentUser.id,
      start_date: goal.startDate || null, end_date: goal.endDate || null, created_by: currentUser.id,
    }));
  if (rows.length) {
    const { data, error } = await supabaseClient.from('hs_goals').insert(rows).select('*');
    if (error) { console.error('Goal move failed', error); return; }
    goals.push(...(data || []));
  }
  localStorage.removeItem(GOALS_KEY);
}

function emailForId(id) {
  const found = Object.entries(userMap).find(([, user]) => user.authId && user.authId === id);
  return found ? found[0] : '';
}

function goalProgress(goal) {
  const email = goal.student_id ? emailForId(goal.student_id) : '';
  const matching = tasks.filter(task => {
    const people = task.assignees && task.assignees.length ? task.assignees : [task.assignee];
    if (currentUser.role !== 'manager' && !people.includes(currentUser.email)) return false;
    if (email && !people.includes(email)) return false;
    if (goal.list_id && task.listId !== goal.list_id) return false;
    const day = getDisplayDate(task);
    if (goal.start_date && !(day && day >= goal.start_date)) return false;
    if (goal.end_date && !(day && day <= goal.end_date)) return false;
    return task.status !== 'Cancelled';
  });
  const done = matching.filter(task => task.status === 'Completed').length;
  const target = goal.target || matching.length;
  return { done, target, percent: target ? Math.min(100, Math.round(done / target * 100)) : 0 };
}

function renderGoals() {
  const content = document.getElementById('goalsContent');
  setPageHeading('Goals', 'Targets and progress');
  const manager = currentUser.role === 'manager';
  let html = '<div class="school-bar"><button id="addGoalBtn" class="btn btn-sm" type="button">Add goal</button></div>';
  if (!goals.length) html += '<div class="school-empty">No goals yet. Try something like "Finish 20 maths lessons this term".</div>';
  goals.forEach(goal => {
    const progress = goalProgress(goal);
    const email = goal.student_id ? emailForId(goal.student_id) : '';
    const list = goal.list_id ? findList(goal.list_id) : null;
    const details = [email ? (userMap[email] || {}).name || email : 'All students'];
    if (list) details.push(list.folder.name + ' / ' + list.list.name);
    if (goal.end_date) details.push('by ' + goal.end_date);
    const mine = manager || goal.created_by === currentUser.id;
    html += '<article class="goal-card"><div class="goal-header"><div><div class="goal-title">' + escapeHtml(goal.name) + '</div><div class="goal-desc">' + escapeHtml(details.join(' · ')) + '</div></div>' +
      '<div class="goal-progress">' + progress.done + ' / ' + progress.target + '</div></div>' +
      '<div class="goal-bar" role="progressbar" aria-valuenow="' + progress.percent + '" aria-valuemin="0" aria-valuemax="100" aria-label="' + escapeHtml(goal.name) + '"><div class="goal-bar-fill" style="width:' + progress.percent + '%"></div></div>' +
      '<div class="goal-foot"><span>' + progress.percent + '% complete</span>' +
      (mine ? '<span><button type="button" class="link-btn" data-edit-goal="' + escapeHtml(goal.id) + '">Edit</button> <button type="button" class="link-btn danger" data-del-goal="' + escapeHtml(goal.id) + '">Delete</button></span>' : '') + '</div></article>';
  });
  content.innerHTML = html;
  content.querySelector('#addGoalBtn').addEventListener('click', () => editGoal(null));
  content.querySelectorAll('[data-edit-goal]').forEach(btn => btn.addEventListener('click', () => editGoal(goals.find(goal => goal.id === btn.dataset.editGoal))));
  content.querySelectorAll('[data-del-goal]').forEach(btn => btn.addEventListener('click', async () => {
    const goal = goals.find(item => item.id === btn.dataset.delGoal);
    if (!goal || !confirm('Delete the goal "' + goal.name + '"?')) return;
    const { error } = await supabaseClient.from('hs_goals').delete().eq('id', goal.id);
    if (error) { toast('That goal could not be deleted.', 'problem'); return; }
    goals = goals.filter(item => item.id !== goal.id);
    renderGoals();
  }));
}

function editGoal(goal) {
  const manager = currentUser.role === 'manager';
  const students = Object.entries(userMap).filter(([, user]) => user.role === 'student' && user.authId);
  const fields = [
    { name: 'name', label: 'Goal', value: goal ? goal.name : '', required: true, max: 300 },
    { name: 'target', label: 'Lessons to finish', type: 'number', min: 0, value: goal ? goal.target : 20, hint: 'Use 0 to count every matching lesson.' },
    { name: 'list_id', label: 'Count lessons from', type: 'select', value: goal ? goal.list_id : '', options: [['', 'Any list']].concat(buildListOptions().map(option => [option.value, option.label])) },
    { name: 'start_date', label: 'From', type: 'date', value: goal ? goal.start_date : '' },
    { name: 'end_date', label: 'To', type: 'date', value: goal ? goal.end_date : '' },
  ];
  if (manager) fields.splice(1, 0, { name: 'student_id', label: 'Student', type: 'select', value: goal ? goal.student_id || '' : '', options: [['', 'All students']].concat(students.map(([, user]) => [user.authId, user.name])) });
  HSSchool.form({
    title: goal ? 'Edit goal' : 'New goal', fields,
    async save(values) {
      const row = {
        name: values.name, target: values.target || 0, list_id: values.list_id,
        student_id: manager ? values.student_id || null : currentUser.id,
        start_date: values.start_date || null, end_date: values.end_date || null,
      };
      if (row.start_date && row.end_date && row.end_date < row.start_date) return 'The end date is before the start date.';
      const result = goal
        ? await supabaseClient.from('hs_goals').update(row).eq('id', goal.id).select('*')
        : await supabaseClient.from('hs_goals').insert({ ...row, id: generateId(), created_by: currentUser.id }).select('*');
      if (result.error || !result.data.length) { console.error('Goal save failed', result.error); return 'That goal could not be saved.'; }
      goals = goal ? goals.map(item => (item.id === goal.id ? result.data[0] : item)) : goals.concat(result.data[0]);
      renderGoals();
      return '';
    },
  });
}

// ===== Feature 16: Keyboard shortcuts (added above) =====

// ===== Feature 17: Dark Mode =====
function loadTheme() {
  darkMode = localStorage.getItem(THEME_KEY) === 'dark';
  applyTheme();
}
function applyTheme() {
  document.body.classList.toggle('dark', darkMode);
  const toggle = document.getElementById('themeToggle');
  const label = darkMode ? 'Switch to light mode' : 'Switch to dark mode';
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', darkMode ? '#101211' : '#f3f1eb');
  const appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (appleStatus) appleStatus.setAttribute('content', darkMode ? 'black' : 'default');
  _listColorCache = null;
  if (currentUser) render();
}
function toggleTheme() {
  darkMode = !darkMode;
  localStorage.setItem(THEME_KEY, darkMode ? 'dark' : 'light');
  applyTheme();
}
document.getElementById('themeToggle').addEventListener('click', toggleTheme);

// ===== Feature 18: Mobile nav (event listeners) =====
document.querySelectorAll('.mobile-nav button').forEach(btn => {
  btn.addEventListener('click', () => {
    switchView(btn.dataset.view);
    document.querySelectorAll('.mobile-nav button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

// ===== Feature 19: Share Task Link =====
function generateShareLink(task) {
  const baseUrl = window.location.origin + window.location.pathname;
  return baseUrl + '#task=' + task.id;
}

function updateShareLink(task) {
  const input = document.getElementById('shareLinkInput');
  input.value = task ? generateShareLink(task) : '';
}

document.getElementById('copyShareLink').addEventListener('click', () => {
  const input = document.getElementById('shareLinkInput');
  input.select();
  document.execCommand('copy');
  alert('Link copied to clipboard!');
});

document.getElementById('shareTaskBtn').addEventListener('click', () => {
  const id = document.getElementById('modal').dataset.id;
  const task = id ? tasks.find(t => t.id === id) : null;
  if (!task) return;
  const link = generateShareLink(task);
  navigator.clipboard?.writeText(link).then(() => alert('Share link copied!')).catch(() => { input.select(); document.execCommand('copy'); alert('Link copied!'); });
});

// ===== Feature 20: Recurring Task Preview =====
function updateRepeatPreview() {
  const repeat = document.getElementById('tRepeat').value;
  const startDate = document.getElementById('tStartDate').value;
  const preview = document.getElementById('repeatPreview');
  if (!repeat || !startDate) { preview.style.display = 'none'; return; }
  const startD = new Date(startDate);
  let next1, next2, next3;
  if (repeat === 'daily') { next1 = addDays(startD, 1); next2 = addDays(startD, 2); next3 = addDays(startD, 3); }
  else if (repeat === 'weekdays') {
    next1 = addDays(startD, 1); while (next1.getDay() === 0 || next1.getDay() === 6) next1 = addDays(next1, 1);
    next2 = addDays(next1, 1); while (next2.getDay() === 0 || next2.getDay() === 6) next2 = addDays(next2, 1);
    next3 = addDays(next2, 1); while (next3.getDay() === 0 || next3.getDay() === 6) next3 = addDays(next3, 1);
  }
  else if (repeat === 'weekly') { next1 = addDays(startD, 7); next2 = addDays(startD, 14); next3 = addDays(startD, 21); }
  else if (repeat === 'monthly') { next1 = addMonths(startD, 1); next2 = addMonths(startD, 2); next3 = addMonths(startD, 3); }
  if (next1) {
    preview.style.display = 'block';
    preview.innerHTML = '<strong>Next occurrences:</strong> ' + toISODate(next1) + ', ' + toISODate(next2) + ', ' + toISODate(next3) + ' (auto-created when marked Completed)';
  }
}
document.getElementById('tRepeat').addEventListener('change', updateRepeatPreview);
document.getElementById('tStartDate').addEventListener('change', updateRepeatPreview);

// Report button
document.getElementById('reportBtn').addEventListener('click', generateReport);

if (window.HSDocuments) {
  HSDocuments.mount({
    supabase: supabaseClient,
    getUser: () => currentUser,
    getDirectory: () => userMap,
    setPageHeading,
    getTasks: () => tasks,
    openTask(id) {
      const task = tasks.find(item => item.id === id);
      if (task) openTask(task.id);
    },
    onLinksChanged() {
      loadLessonDocumentLinks().then(() => {
        if (currentView === 'calendar') renderCalendar();
      });
    },
  });
}

HSSchool.mount({
  supabase: supabaseClient,
  getUser: () => currentUser,
  getDirectory: () => userMap,
  getTasks: () => tasks,
  addTasks(list) { list.forEach(task => { tasks.push(migrateTaskFields([task])[0]); syncTaskToSupabase(task); }); saveTasks(); renderSidebar(); },
  saveTask(task, note) { if (note) addActivity(task, note); saveTasks(); return upsertTaskRow(task); },
  finishTask(task) {
    const before = task.status;
    if (before === 'Completed') return;
    task.status = 'Completed';
    addActivity(task, 'changed status from ' + before + ' to Completed');
    runAutomations('completed', task);
    runAutomations('status-changed', task);
    if (task.repeat) generateRecurringInstance(task);
  },
  editTask: id => openTask(id, { edit: true }),
  canEditTask, findList, getStudentSpaces, generateId, escapeHtml, toast, setPageHeading, switchView,
  saveSpaces(email) { saveSpaces(); syncSpaceRowToSupabase(email); },
  renderSidebar,
  selectAll,
  getLessonLinks: () => ({ docs: lessonDocLinks, files: lessonFileLinks }),
  addFileLink(link) { lessonFileLinks.push(link); },
  openFile(id) { switchView('documents', { keepDocument: true }); HSDocuments.openFile(id); },
  openDocument(id) { switchView('documents', { keepDocument: true }); HSDocuments.openDocument(id); },
  formatTime: formatTime12,
  homeView,
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data && event.data.type === 'OPEN_TASK' && currentUser && tasks.some(t => t.id === event.data.task)) openTask(event.data.task);
  });
}

async function init() {
  loadTheme();
  // Check for shared task link
  const hashMatch = window.location.hash.match(/task=([^&]+)/);
  const { data: { session } } = await supabaseClient.auth.getSession();
  const email = session && session.user ? (session.user.email || '').toLowerCase() : '';
  if (email) {
    await loadUserDirectory();
  }
  currentUser = email ? sessionUserFromAuth(session.user) : null;
  if (currentUser) {
    supabaseClient.auth.refreshSession().catch(err => console.error('Session refresh failed', err));
    await startApp();
    // Open shared task if link present
    if (hashMatch && hashMatch[1]) {
      const taskId = decodeURIComponent(hashMatch[1]);
      setTimeout(() => {
        const task = tasks.find(t => t.id === taskId);
        if (task) {
          const canView = currentUser.role === 'manager' || (task.assignees && task.assignees.includes(currentUser.email));
          if (canView) openTask(taskId);
        }
      }, 500);
    }
  } else {
    setViews();
  }
}

init();
