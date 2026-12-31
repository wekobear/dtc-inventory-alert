// localStorage 的 getter 在隐私模式或受限来源中也可能抛错。
export function createStorage(storageLike, key = 'p076_inventory_v1') {
  if (storageLike === undefined) {
    try {
      storageLike = globalThis.localStorage;
    } catch {
      storageLike = null;
    }
  }

  // 保存序列化快照，让内存与磁盘读写具有相同的拷贝语义。
  let snapshot = null;
  let memoryOnly = !storageLike;

  function load() {
    if (!memoryOnly) {
      try {
        snapshot = storageLike.getItem(key);
      } catch {
        memoryOnly = true;
      }
    }
    try {
      return snapshot == null ? null : JSON.parse(snapshot);
    } catch {
      return null;
    }
  }

  // 写入失败后以当前快照为准，避免回读旧值。下一次写入仍会尝试持久化。
  function write(next) {
    snapshot = next;
    try {
      if (next === null) storageLike.removeItem(key);
      else storageLike.setItem(key, next);
      memoryOnly = false;
    } catch {
      memoryOnly = true;
    }
    return !memoryOnly;
  }

  function save(value) {
    let serialized;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return false;
    }
    return serialized !== undefined && write(serialized);
  }

  return { load, save, reset: () => write(null) };
}
