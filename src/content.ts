/**
 * Game content (theme data). This is the only IP-expression layer of the game —
 * everything else is generic mechanic. Swapping a theme here re-skins the game.
 *
 * Theme: Classic Cluedo / Clue
 */

export type Category = 'suspect' | 'weapon' | 'room'

export interface Card {
  /** Stable id, e.g. "suspect-scarlett" */
  id: string
  name: string
  category: Category
}

export interface Guess {
  /** Card ids, one per category. */
  suspect: string
  weapon: string
  room: string
}

export const SUSPECTS: Card[] = [
  { id: 'suspect-scarlett', name: 'Scarlett', category: 'suspect' },
  { id: 'suspect-mustard', name: 'Mustard', category: 'suspect' },
  { id: 'suspect-white', name: 'White', category: 'suspect' },
  { id: 'suspect-green', name: 'Green', category: 'suspect' },
  { id: 'suspect-peacock', name: 'Peacock', category: 'suspect' },
  { id: 'suspect-plum', name: 'Plum', category: 'suspect' },
]

export const WEAPONS: Card[] = [
  { id: 'weapon-candlestick', name: 'Candle', category: 'weapon' },
  { id: 'weapon-dagger', name: 'Dagger', category: 'weapon' },
  { id: 'weapon-lead-pipe', name: 'Pipe', category: 'weapon' },
  { id: 'weapon-revolver', name: 'Revolver', category: 'weapon' },
  { id: 'weapon-rope', name: 'Rope', category: 'weapon' },
  { id: 'weapon-spanner', name: 'Spanner', category: 'weapon' },
]

export const ROOMS: Card[] = [
  { id: 'room-study', name: 'Study', category: 'room' },
  { id: 'room-hall', name: 'Hall', category: 'room' },
  { id: 'room-lounge', name: 'Lounge', category: 'room' },
  { id: 'room-library', name: 'Library', category: 'room' },
  { id: 'room-billiard-room', name: 'Billiard', category: 'room' },
  { id: 'room-dining-room', name: 'Dining', category: 'room' },
  { id: 'room-conservatory', name: 'Garden', category: 'room' },
  { id: 'room-ballroom', name: 'Ballroom', category: 'room' },
  { id: 'room-kitchen', name: 'Kitchen', category: 'room' },
]

export const CARDS: Card[] = [...SUSPECTS, ...WEAPONS, ...ROOMS]

export const CATEGORIES: Category[] = ['suspect', 'weapon', 'room']

/** Convenience lookup maps. */
export const CARD_BY_ID: Map<string, Card> = new Map(CARDS.map((c) => [c.id, c]))

export const CARDS_BY_CATEGORY: Record<Category, Card[]> = {
  suspect: SUSPECTS,
  weapon: WEAPONS,
  room: ROOMS,
}
