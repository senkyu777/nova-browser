/** Значения из nova.config.json, которые сборка подставляет в программу. Секретов здесь быть не должно. */
declare const NOVA_CONFIG: {
  supabase: { url: string; key: string };
  /** url: вместо GitHub можно указать папку на своём сервере. */
  updates: { owner: string; repo: string; url?: string };
};

export const CONFIG = NOVA_CONFIG;
