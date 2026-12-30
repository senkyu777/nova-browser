const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Список как набор записей: по id, а строки по самим себе. null: это не такой список. */
function named(v: unknown): Map<string, unknown> | null {
  if (!Array.isArray(v)) return null;
  const out = new Map<string, unknown>();
  for (const x of v) {
    const key = typeof x === 'string' ? x : isMap(x) && typeof x.id === 'string' ? x.id : null;
    if (key === null) return null;
    out.set(key, x);
  }
  return out;
}

/**
 * Объединяет правки двух компьютеров. base: значение, с которого начали оба.
 * Одно и то же место изменили оба: остаётся более поздняя правка.
 */
export function merge3(base: unknown, mine: unknown, theirs: unknown, mineLater: boolean): unknown {
  if (same(mine, theirs) || same(base, mine)) return theirs;
  if (same(base, theirs)) return mine;

  if (isMap(mine) && isMap(theirs)) {
    const from = isMap(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge3(from[key], mine[key], theirs[key], mineLater);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  const [a, b, c] = [named(base ?? []), named(mine), named(theirs)];
  if (a && b && c) {
    return [...new Set([...c.keys(), ...b.keys()])].map((key) => merge3(a.get(key), b.get(key), c.get(key), mineLater)).filter((v) => v !== undefined);
  }
  return mineLater ? mine : theirs;
}
