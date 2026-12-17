// A changed-file list as a folders-first tree (changes-copy's list, git-graph's commit files).
// Pure helpers: the mod draws the rows. Edit here, then run scripts/sync-lib.

// The tree's order as one flat sort: at every level folders first, then files, each by name.
export function treeOrder(a, b) {
  const x = a.split("/"), y = b.split("/");
  for (let i = 0; ; i++) {
    const xd = i < x.length - 1, yd = i < y.length - 1;
    if (xd !== yd) return xd ? -1 : 1;
    if (x[i] !== y[i]) return x[i].localeCompare(y[i]);
    if (!xd) return 0;
  }
}

// The tree's rows, top to bottom. files: objects with `path`; collapsed: a Set of folder paths.
// A folder row: { dir: true, path, label, depth, open, count } (count: files under it). A chain of
// single-child folders is one row (label "a/b/c"). A file row: { file, name, depth }.
export function treeRows(files, collapsed) {
  const top = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/"), name = parts.pop();
    let node = top;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push({ file: f, name });
  }
  const count = (n) => n.files.length + [...n.dirs.values()].reduce((sum, d) => sum + count(d), 0);
  const rows = [];
  const walk = (node, prefix, depth) => {
    for (const [name, first] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      let label = name, dir = first, path = prefix + name;
      while (dir.files.length === 0 && dir.dirs.size === 1) {
        const [k, v] = [...dir.dirs][0];
        label += "/" + k; path += "/" + k; dir = v;
      }
      const open = !collapsed.has(path);
      rows.push({ dir: true, path, label, depth, open, count: count(dir) });
      if (open) walk(dir, path + "/", depth + 1);
    }
    for (const entry of node.files.sort((a, b) => a.name.localeCompare(b.name))) rows.push({ ...entry, depth });
  };
  walk(top, "", 0);
  return rows;
}
