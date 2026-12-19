// Fresh row per ordinal within a key. Only one simulation is live at a time.
export function shuffledDraws(width: number, seed: number, keyed = true) {
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ seed >>> 15, 1 | seed);
    x ^= x + Math.imul(x ^ x >>> 7, 61 | x);
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
  const rows = new Map<string, number[][]>();
  return (lane: number) => {
    const counts = new Map<string, number>();
    return (slot: string, kind: string) => {
      const key = keyed ? slot + '/' + kind : '*';
      const n = counts.get(key) ?? 0;
      counts.set(key, n + 1);
      if (!rows.has(key)) rows.set(key, []);
      const group = rows.get(key)!;
      if (!group[n]) {
        const offset = random();
        const row: number[] = [];
        for (let i = 0; i < width; i++) {
          const j = Math.floor(random() * (i + 1));
          if (j !== i) row[i] = row[j]!;
          row[j] = (offset + i / width) % 1;
        }
        group[n] = row;
      }
      return group[n]![lane]!;
    };
  };
}
