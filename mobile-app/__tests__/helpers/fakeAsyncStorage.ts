// In-memory AsyncStorage. Kept on globalThis so the stored values survive
// jest.resetModules() — tests use that to simulate restarting the app.

const holder = globalThis as unknown as { __asyncStorage?: Map<string, string> };
const store = (holder.__asyncStorage ??= new Map<string, string>());

const AsyncStorage = {
  async getItem(key: string): Promise<string | null> {
    return store.has(key) ? store.get(key)! : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    store.set(key, String(value));
  },
  async removeItem(key: string): Promise<void> {
    store.delete(key);
  },
  async multiGet(keys: readonly string[]): Promise<[string, string | null][]> {
    return keys.map((k) => [k, store.has(k) ? store.get(k)! : null]);
  },
  async multiSet(pairs: readonly (readonly [string, string])[]): Promise<void> {
    for (const [k, v] of pairs) store.set(k, String(v));
  },
  async multiRemove(keys: readonly string[]): Promise<void> {
    for (const k of keys) store.delete(k);
  },
  async getAllKeys(): Promise<string[]> {
    return [...store.keys()].sort();
  },
  async clear(): Promise<void> {
    store.clear();
  },
};

export default AsyncStorage;
