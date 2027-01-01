// Saves rows of { id, data, revision } without losing anybody's work.
//  - Every change goes into a queue kept on the device until the server has it.
//  - A save names the revision it started from. If someone saved first, the two
//    versions are merged and saved again.
(function (root) {
  'use strict';

  function createSync(options) {
    const Core = root.HubCore;
    const client = options.client;
    const table = options.table;
    const storage = options.storage;
    const key = options.storageKey;
    const onRemote = options.onRemote || function () {};
    const onStatus = options.onStatus || function () {};
    const onProblem = options.onProblem || function () {};
    const retryMs = options.retryMs || 15000;
    const server = new Map();
    const running = new Map();
    let pending = {};
    let offline = false;
    let storageFull = false;
    let timer = null;

    try { pending = JSON.parse(storage.getItem(key) || '{}') || {}; } catch (error) { pending = {}; }
    Object.values(pending).forEach(entry => { entry.rejected = false; });

    function persist() {
      try {
        if (Object.keys(pending).length) storage.setItem(key, JSON.stringify(pending));
        else storage.removeItem(key);
        storageFull = false;
      } catch (error) { storageFull = true; }
    }
    function status() {
      const entries = Object.values(pending);
      return { waiting: entries.length, offline, rejected: entries.filter(entry => entry.rejected).length, storageFull };
    }
    function report() { onStatus(status()); }

    function later() {
      if (timer) return;
      timer = setTimeout(() => { timer = null; flush(); }, retryMs);
      if (timer && timer.unref) timer.unref();
    }

    // Temporary: no connection, the server is down, or the sign-in is refreshing.
    function isTemporary(result) {
      const code = result.status;
      return !code || code === 401 || code === 408 || code === 429 || code >= 500;
    }

    async function call(run) {
      try { return await run(); } catch (error) { return { error, status: 0 }; }
    }

    function settle(id, entry, seq, data, revision) {
      server.set(id, { data: Core.clone(data), revision });
      if (pending[id] === entry && entry.seq === seq) delete pending[id];
      else if (pending[id]) { pending[id].base = Core.clone(data); pending[id].revision = revision; }
      persist();
    }

    function fail(id, entry, result) {
      if (isTemporary(result)) { offline = true; later(); } else {
        entry.rejected = true;
        onProblem({ id, kind: 'rejected', error: result.error });
      }
      persist();
      report();
      return false;
    }

    async function pushOne(id) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const entry = pending[id];
        if (!entry) return true;
        const seq = entry.seq;
        if (entry.deleted) {
          const result = await call(() => client.from(table).delete().eq('id', id));
          if (result.error) return fail(id, entry, result);
          offline = false;
          server.delete(id);
          if (pending[id] === entry && entry.seq === seq) { delete pending[id]; persist(); }
          continue;
        }
        const data = Core.clone(entry.data);
        const fresh = entry.revision == null;
        const result = fresh
          ? await call(() => client.from(table).insert({ id, data }).select('revision'))
          : await call(() => client.from(table).update({ data }).eq('id', id).eq('revision', entry.revision).select('revision'));
        const exists = fresh && result.error && result.error.code === '23505';
        if (result.error && !exists) return fail(id, entry, result);
        offline = false;
        if (!result.error && result.data && result.data.length) {
          settle(id, entry, seq, data, result.data[0].revision);
          continue;
        }
        // Someone saved first, or the row is gone.
        const latest = await call(() => client.from(table).select('id, data, revision').eq('id', id));
        if (latest.error) return fail(id, entry, latest);
        const row = latest.data && latest.data[0];
        if (!row) {
          if (exists) return fail(id, entry, { error: result.error, status: 409 });
          delete pending[id];
          server.delete(id);
          persist();
          onRemote(id, null);
          onProblem({ id, kind: 'gone' });
          return false;
        }
        takeRemote(id, row);
      }
      later();
      return !pending[id];
    }

    // Fold the server's version into the waiting edit.
    function takeRemote(id, row) {
      server.set(id, { data: Core.clone(row.data), revision: row.revision });
      const entry = pending[id];
      if (!entry || entry.deleted) return;
      const merged = Core.merge3(entry.base == null ? row.data : entry.base, entry.data, row.data);
      entry.base = Core.clone(row.data);
      entry.revision = row.revision;
      entry.data = merged.value;
      entry.seq += 1;
      persist();
      onRemote(id, Core.clone(merged.value));
      if (merged.clashes.length) onProblem({ id, kind: 'merged', clashes: merged.clashes });
    }

    function push(id) {
      if (!running.has(id)) {
        running.set(id, pushOne(id).catch(error => {
          console.error('Save failed', error);
          later();
          return false;
        }).finally(() => { running.delete(id); report(); }));
      }
      return running.get(id);
    }

    async function flush() {
      const ids = Object.keys(pending).filter(id => !pending[id].rejected);
      const workers = Array.from({ length: Math.min(4, ids.length) }, async () => {
        while (ids.length) {
          const id = ids.shift();
          const ok = await push(id);
          if (!ok && offline) { ids.length = 0; later(); }
        }
      });
      await Promise.all(workers);
      report();
      return Object.keys(pending).length === 0;
    }

    return {
      // Take a full read from the server and return it with waiting edits on top.
      load(rows) {
        offline = false;
        const before = new Map(server);
        server.clear();
        const seen = new Set();
        rows.forEach(item => {
          const id = String(item.id);
          seen.add(id);
          // A save can finish while the read is on its way. Keep the newer one.
          const known = before.get(id);
          const row = known && known.revision > item.revision ? { id, data: known.data, revision: known.revision } : item;
          const entry = pending[id];
          if (entry && !entry.deleted && entry.revision !== row.revision) takeRemote(id, row);
          else server.set(id, { data: Core.clone(row.data), revision: row.revision });
        });
        Object.keys(pending).forEach(id => {
          const entry = pending[id];
          if (seen.has(id)) return;
          if (entry.deleted) delete pending[id];
          else if (entry.revision != null) { delete pending[id]; onProblem({ id, kind: 'gone' }); }
        });
        persist();
        const out = [];
        server.forEach((row, id) => {
          const entry = pending[id];
          if (entry && entry.deleted) return;
          out.push({ id, data: Core.clone(entry ? entry.data : row.data) });
        });
        Object.keys(pending).forEach(id => { if (!server.has(id)) out.push({ id, data: Core.clone(pending[id].data) }); });
        report();
        flush();
        return out;
      },
      save(id, data) {
        const known = server.get(id);
        const entry = pending[id];
        if (!entry && known && Core.same(known.data, data)) return Promise.resolve(true);
        if (entry && !entry.deleted) {
          entry.data = Core.clone(data);
          entry.seq += 1;
          entry.rejected = false;
        } else {
          pending[id] = {
            data: Core.clone(data), deleted: false, rejected: false, seq: 1,
            base: known ? Core.clone(known.data) : null, revision: known ? known.revision : null,
          };
        }
        persist();
        report();
        return push(id).then(() => !pending[id]);
      },
      remove(ids) {
        ids.forEach(id => {
          const entry = pending[id];
          if (entry && entry.revision == null && !running.has(id)) { delete pending[id]; return; }
          const known = server.get(id);
          pending[id] = { deleted: true, rejected: false, seq: (entry ? entry.seq : 0) + 1, base: null, revision: known ? known.revision : null };
        });
        persist();
        report();
        return flush();
      },
      flush, status,
      clear() { pending = {}; server.clear(); if (timer) clearTimeout(timer); timer = null; persist(); },
    };
  }

  root.HubSync = { createSync };
})(typeof window !== 'undefined' ? window : globalThis);
