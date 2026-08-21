/**
 * Randomness source. Games happen over the network, so reproducibility matters:
 * the server derives every room's shuffle and envelope from a single seed. A
 * disconnected player can reconnect and rebuild the exact same game state.
 *
 * @param seedString any string (e.g. a room code)
 * @returns a 32-bit uint PRNG: `rng()` -> [0, 1)
 */
export function createRng(seedString: string): () => number {
  let s = hashString(seedString)
  return () => {
    // mulberry32
    s = (s + 0x6d2b79f5) | 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashString(str: string): number {
  // FNV-1a
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Shuffle an array in place with the given PRNG (Fisher-Yates). */
export function shuffle<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}
