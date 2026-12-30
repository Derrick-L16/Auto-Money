export const authStorage = {
  getItem: (key: string) =>
    Promise.resolve(
      typeof window !== 'undefined' ? window.localStorage.getItem(key) : null,
    ),
  setItem: (key: string, value: string) => {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
    return Promise.resolve();
  },
  removeItem: (key: string) => {
    if (typeof window !== 'undefined') window.localStorage.removeItem(key);
    return Promise.resolve();
  },
};
