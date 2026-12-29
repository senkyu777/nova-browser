/** Значения из nova.config.json, которые сборка подставляет в программу. Секретов здесь быть не должно. */
declare const NOVA_CONFIG: {
  supabase: { url: string; key: string };
  updates: { owner: string; repo: string };
};

export const CONFIG = NOVA_CONFIG;
