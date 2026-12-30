import { Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const isSupabaseConfigured =
  supabaseUrl.startsWith('http') && supabaseAnonKey.length > 0;

function createAuthStorage() {
  if (Platform.OS === 'web') {
    return {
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
  }

  // Lazy-require expo-sqlite only on native so web never loads native SQLite modules
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Storage = require('expo-sqlite/kv-store').default;
  return {
    getItem: (key: string) => Storage.getItemAsync(key),
    setItem: (key: string, value: string) => Storage.setItemAsync(key, value),
    removeItem: async (key: string) => {
      await Storage.removeItemAsync(key);
    },
  };
}

export const supabase = createClient(
  isSupabaseConfigured ? supabaseUrl : 'https://placeholder.supabase.co',
  isSupabaseConfigured ? supabaseAnonKey : 'placeholder-anon-key',
  {
    auth: {
      storage: createAuthStorage(),
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  },
);
