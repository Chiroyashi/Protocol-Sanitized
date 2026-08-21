/**
 * Game content (theme data). This is the only IP-expression layer of the game —
 * everything else is generic mechanic. Swapping a theme here re-skins the game.
 *
 * Theme: Cyber-Heist / Data Espionage — "Protocol: Sanitized"
 */

export type Category = 'hacker' | 'vector' | 'target'

export interface Card {
  /** Stable id, e.g. "hacker-apex" */
  id: string
  name: string
  category: Category
}

export interface Guess {
  /** Card ids, one per category. */
  hacker: string
  vector: string
  target: string
}

export const HACKERS: Card[] = [
  { id: 'hacker-apex', name: 'Apex', category: 'hacker' },
  { id: 'hacker-cipher', name: 'Cipher', category: 'hacker' },
  { id: 'hacker-nova', name: 'Nova', category: 'hacker' },
  { id: 'hacker-echo', name: 'Echo', category: 'hacker' },
  { id: 'hacker-phantom', name: 'Phantom', category: 'hacker' },
  { id: 'hacker-glitch', name: 'Glitch', category: 'hacker' },
]

export const VECTORS: Card[] = [
  { id: 'vector-ransomware', name: 'Ransomware', category: 'vector' },
  { id: 'vector-sqli', name: 'SQL Injection', category: 'vector' },
  { id: 'vector-zero-day', name: 'Zero-Day Exploit', category: 'vector' },
  { id: 'vector-phishing', name: 'Phishing', category: 'vector' },
  { id: 'vector-physical', name: 'Physical Bypass', category: 'vector' },
  { id: 'vector-mitm', name: 'Man-in-the-Middle', category: 'vector' },
]

export const TARGETS: Card[] = [
  { id: 'target-core-db', name: 'Core Database', category: 'target' },
  { id: 'target-backup-vault', name: 'Backup Vault', category: 'target' },
  { id: 'target-cloud-node', name: 'Cloud Node', category: 'target' },
  { id: 'target-sec-terminal', name: 'Security Terminal', category: 'target' },
  { id: 'target-gateway', name: 'Gateway Router', category: 'target' },
]

export const CARDS: Card[] = [...HACKERS, ...VECTORS, ...TARGETS]

export const CATEGORIES: Category[] = ['hacker', 'vector', 'target']

/** Convenience lookup maps. */
export const CARD_BY_ID: Map<string, Card> = new Map(CARDS.map((c) => [c.id, c]))

export const CARDS_BY_CATEGORY: Record<Category, Card[]> = {
  hacker: HACKERS,
  vector: VECTORS,
  target: TARGETS,
}
