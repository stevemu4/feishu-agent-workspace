// One writer process per store. Lock the complete read-compare-write operation,
// not only the atomic rename. Keep failed writes visible to their own caller.
const tails = new Map<string, Promise<void>>();

export async function inSequence<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = tails.get(key);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  tails.set(key, gate);
  try {
    await previous;
    return await operation();
  } finally {
    if (tails.get(key) === gate) tails.delete(key);
    release();
  }
}
