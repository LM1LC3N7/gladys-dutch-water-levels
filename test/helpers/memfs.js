// -----------------------------------------------------------------------------
// An in-memory stand-in for the few node:fs/promises calls of src/store.js,
// with failures injected per call (EACCES, EIO, EISDIR...) and calls that
// never return: /data is tested without chmod, as root too.
// -----------------------------------------------------------------------------

const errno = (code) => Object.assign(new Error(`${code}: injected`), { code });
const never = () => new Promise(() => {});

export function memFs(files = {}) {
  const fs = {
    files: new Map(Object.entries(files)),
    /** A code to throw, per call: { open, read, writeFile, rename }. */
    fail: {},
    /** Calls that never return: { open, writeFile }. */
    hang: {},
    /** Calls held until a promise settles: { open, writeFile }. */
    gate: {},
    calls: { open: 0, writeFile: 0, rename: 0 },

    async open(path) {
      fs.calls.open += 1;
      if (fs.gate.open) await fs.gate.open;
      if (fs.hang.open) return never();
      if (fs.fail.open) throw errno(fs.fail.open);
      if (!fs.files.has(path)) throw errno('ENOENT');
      const data = Buffer.from(fs.files.get(path));
      return {
        async read(buffer, offset, length, position) {
          if (fs.fail.read) throw errno(fs.fail.read);
          const n = Math.max(0, Math.min(length, data.length - position));
          data.copy(buffer, offset, position, position + n);
          return { bytesRead: n };
        },
        async close() {},
      };
    },

    async writeFile(path, text) {
      fs.calls.writeFile += 1;
      if (fs.gate.writeFile) await fs.gate.writeFile;
      if (fs.hang.writeFile) return never();
      if (fs.fail.writeFile) throw errno(fs.fail.writeFile);
      fs.files.set(path, String(text));
    },

    async rename(from, to) {
      fs.calls.rename += 1;
      if (fs.fail.rename) throw errno(fs.fail.rename);
      if (!fs.files.has(from)) throw errno('ENOENT');
      fs.files.set(to, fs.files.get(from));
      fs.files.delete(from);
    },

    /** The saved state, parsed. */
    state(path = '/data/dutch-water-levels-state.json') {
      return fs.files.has(path) ? JSON.parse(fs.files.get(path)) : undefined;
    },
  };
  return fs;
}

/** A gate for `fs.gate.<call>`: `{ promise, open() }`. */
export function gate() {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
