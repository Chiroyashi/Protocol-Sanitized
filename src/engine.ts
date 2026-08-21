/**
 * Core game engine — the mechanics of deduction, independent of theme.
 *
 * This is the part of the game that *cannot* be copyrighted (rules/mechanics
 * are not copyrightable); the theme layer lives in `content.ts` and is swappable.
 *
 * Phase 1 scope: server-owned state machine. Deal, envelope, turn validation,
 * suggestion/refutation cycle, accusation + win detection. No network, no board.
 */

import { Card, Guess } from './content'
import { CATEGORIES, CARDS, CARD_BY_ID, CARDS_BY_CATEGORY } from './content'
import { createRng, shuffle } from './random'

export type Phase = 'lobby' | 'playing' | 'over'

export const TARGET_ADJACENCY: Record<string, string[]> = {
  'target-core-db': ['target-backup-vault', 'target-gateway'],
  'target-backup-vault': ['target-core-db', 'target-cloud-node'],
  'target-cloud-node': ['target-backup-vault', 'target-sec-terminal'],
  'target-sec-terminal': ['target-cloud-node', 'target-gateway'],
  'target-gateway': ['target-sec-terminal', 'target-core-db'],
}

export interface PlayerState {
  id: string
  name: string
  /** Cards the player holds. Server-owned; the client only learns these via play. */
  hand: Card[]
  /** Target server id the player is currently at (null until the board exists). */
  location: string | null
  eliminated: boolean
  ap: number
}

export interface Envelope {
  hacker: string
  vector: string
  target: string
}

export interface PendingRefutation {
  askerId: string
  refuterId: string
  guess: Guess
  matchingCards: Card[]
}

export interface SuggestionResult {
  status: 'resolved' | 'pending_refutation'
  suggestion: Guess
  /** Card shown to the asker only, or null when no player could refute. */
  shownCard: Card | null
  /** Id of the player who refuted, or null. */
  refutedBy: string | null
  refuterId?: string
  matchingCards?: Card[]
}

export interface AccusationResult {
  correct: boolean
  winnerId: string | null
  eliminatedId: string | null
}

export interface GameState {
  id: string
  seed: string
  phase: Phase
  players: PlayerState[]
  activePlayerIndex: number
  turnNumber: number
  envelope: Envelope
  log: string[]
  pendingRefutation?: PendingRefutation | null
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export interface NewPlayer {
  id: string
  name: string
}

/** Randomly pick one element from a non-empty array. */
function pick<T>(arr: T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)]
}

/** Deal deck around the table (round-robin), skipping the envelope cards. */
export function dealCards(
  players: PlayerState[],
  envelope: Envelope,
  rng: () => number,
): void {
  const deck = shuffle(
    CARDS.filter((c) => !Object.values(envelope).includes(c.id)),
    rng,
  )
  deck.forEach((card, i) => players[i % players.length].hand.push(card))
}

export function createGame(opts: { id?: string; seed: string; players: NewPlayer[] }): GameState {
  const rng = createRng(opts.seed)
  const envelope: Envelope = {
    hacker: pick(CARDS_BY_CATEGORY.hacker, rng).id,
    vector: pick(CARDS_BY_CATEGORY.vector, rng).id,
    target: pick(CARDS_BY_CATEGORY.target, rng).id,
  }

  const players: PlayerState[] = opts.players.map((p) => ({
    id: p.id,
    name: p.name,
    hand: [],
    location: null,
    eliminated: false,
    ap: 3,
  }))

  dealCards(players, envelope, rng)

  const state: GameState = {
    id: opts.id ?? `room-${opts.seed}`,
    seed: opts.seed,
    phase: 'playing',
    players,
    activePlayerIndex: 0,
    turnNumber: 1,
    envelope,
    log: [
      `Game started. Envelope sealed (hacker/vector/target). Hands dealt: ${players
        .map((p) => `${p.name} (${p.hand.length} cards)`)
        .join(', ')}.`,
    ],
  }
  return state
}

export function currentPlayer(state: GameState): PlayerState {
  return state.players[state.activePlayerIndex]
}

function requirePlayer(state: GameState, playerId: string): Result<PlayerState> {
  const player = state.players.find((p) => p.id === playerId)
  if (!player) return { ok: false, error: `unknown player: ${playerId}` }
  return { ok: true, value: player }
}

function requireValidGuess(guess: Guess): Result<void> {
  const ids = new Set(CARDS.map((c) => c.id))
  for (const cat of CATEGORIES) {
    const id = guess[cat]
    if (!id || !ids.has(id)) return { ok: false, error: `invalid ${cat} card id: ${id}` }
    if (CARD_BY_ID.get(id)!.category !== cat) {
      return { ok: false, error: `card ${id} is not a ${cat}` }
    }
  }
  return { ok: true, value: undefined }
}

/** Advance to the next non-eliminated player's turn; wrap at the end. */
function advanceTurn(state: GameState): void {
  const n = state.players.length
  for (let i = 1; i <= n; i++) {
    const idx = (state.activePlayerIndex + i) % n
    if (!state.players[idx].eliminated) {
      state.activePlayerIndex = idx
      state.turnNumber++
      state.players[idx].ap = 3
      return
    }
  }
  // Should be unreachable: an accusation ending the game flips phase to 'over'.
  state.phase = 'over'
}

export function submitMove(
  state: GameState,
  playerId: string,
  targetId: string
): Result<void> {
  if (state.phase !== 'playing') return { ok: false, error: 'game is not in play' }
  const playerResult = requirePlayer(state, playerId)
  if (!playerResult.ok) return playerResult
  const player = playerResult.value
  if (player.eliminated) return { ok: false, error: 'eliminated players cannot move' }
  if (state.activePlayerIndex !== state.players.findIndex((p) => p.id === playerId)) {
    return { ok: false, error: 'not your turn' }
  }
  if (state.pendingRefutation) {
    return { ok: false, error: 'cannot move while refutation is pending' }
  }
  if (player.ap <= 0) return { ok: false, error: 'no action points remaining' }

  const targetCard = CARD_BY_ID.get(targetId)
  if (!targetCard || targetCard.category !== 'target') {
    return { ok: false, error: `invalid target node: ${targetId}` }
  }

  if (player.location !== null) {
    const adjacent = TARGET_ADJACENCY[player.location]
    if (!adjacent || !adjacent.includes(targetId)) {
      return { ok: false, error: `node ${targetId} is not adjacent to current location ${player.location}` }
    }
  }

  player.location = targetId
  player.ap--
  state.log.push(`${player.name} moved to ${targetCard.name} (AP remaining: ${player.ap}).`)
  return { ok: true, value: undefined }
}

export function submitEndTurn(state: GameState, playerId: string): Result<void> {
  if (state.phase !== 'playing') return { ok: false, error: 'game is not in play' }
  const playerResult = requirePlayer(state, playerId)
  if (!playerResult.ok) return playerResult
  const player = playerResult.value
  if (player.eliminated) return { ok: false, error: 'eliminated players cannot end turn' }
  if (state.activePlayerIndex !== state.players.findIndex((p) => p.id === playerId)) {
    return { ok: false, error: 'not your turn' }
  }
  if (state.pendingRefutation) {
    return { ok: false, error: 'cannot end turn while refutation is pending' }
  }
  state.log.push(`${player.name} passed/ended their turn.`)
  advanceTurn(state)
  return { ok: true, value: undefined }
}

/**
 * A player asks "did <hacker>, <vector>, <target> do it?".
 * Every non-eliminated player after the asker in seating order who holds any of
 * the three cards must refute; the first one clockwise must show exactly one
 * card they hold. Shown card is revealed to the asker only (returned here).
 */
export function submitSuggestion(state: GameState, playerId: string, guess: Guess): Result<SuggestionResult> {
  if (state.phase !== 'playing') return { ok: false, error: 'game is not in play' }
  const asker = requirePlayer(state, playerId)
  if (!asker.ok) return asker
  if (asker.value.eliminated) return { ok: false, error: 'eliminated players cannot suggest' }
  if (state.activePlayerIndex !== state.players.findIndex((p) => p.id === playerId)) {
    return { ok: false, error: 'not your turn' }
  }
  const guessOk = requireValidGuess(guess)
  if (!guessOk.ok) return guessOk
  if (asker.value.location === null) {
    return { ok: false, error: 'you must be at a target to make a suggestion' }
  }
  if (asker.value.location !== guess.target) {
    return { ok: false, error: 'you may only suggest the server you are currently at' }
  }

  const guessCards = new Set([guess.hacker, guess.vector, guess.target])
  const n = state.players.length

  for (let i = 1; i < n; i++) {
    const idx = (state.activePlayerIndex + i) % n
    const refuter = state.players[idx]
    if (refuter.eliminated) continue
    const held = refuter.hand.filter((c) => guessCards.has(c.id))
    if (held.length === 0) continue

    // If refuter has exactly 1 matching card, automatically show it
    if (held.length === 1) {
      const shown = held[0]
      state.log.push(
        `${refuter.name} refuted ${asker.value.name}'s suggestion by showing a card.`,
      )
      return {
        ok: true,
        value: { status: 'resolved', suggestion: guess, shownCard: shown, refutedBy: refuter.id },
      }
    } else {
      // Pause suggestion phase for refuter choice
      state.pendingRefutation = {
        askerId: playerId,
        refuterId: refuter.id,
        guess,
        matchingCards: held
      }
      state.log.push(
        `${refuter.name} is choosing a card to refute ${asker.value.name}'s suggestion.`,
      )
      return {
        ok: true,
        value: {
          status: 'pending_refutation',
          suggestion: guess,
          shownCard: null,
          refutedBy: null,
          refuterId: refuter.id,
          matchingCards: held
        }
      }
    }
  }

  state.log.push(`Nobody could refute ${asker.value.name}'s suggestion.`)
  return { ok: true, value: { status: 'resolved', suggestion: guess, shownCard: null, refutedBy: null } }
}

/**
 * A player holding multiple matching cards submits which card they choose to show.
 */
export function submitRefutation(
  state: GameState,
  refuterId: string,
  cardId: string
): Result<SuggestionResult> {
  if (state.phase !== 'playing') return { ok: false, error: 'game is not in play' }
  const pending = state.pendingRefutation
  if (!pending) return { ok: false, error: 'no pending refutation' }
  if (pending.refuterId !== refuterId) {
    return { ok: false, error: 'not your turn to refute' }
  }
  const refuter = state.players.find((p) => p.id === refuterId)
  if (!refuter) return { ok: false, error: 'unknown refuter' }
  const card = refuter.hand.find((c) => c.id === cardId)
  if (!card) return { ok: false, error: 'you do not hold this card' }

  const guessCards = new Set([pending.guess.hacker, pending.guess.vector, pending.guess.target])
  if (!guessCards.has(cardId)) {
    return { ok: false, error: 'card does not match the suggestion' }
  }

  state.pendingRefutation = null
  state.log.push(
    `${refuter.name} refuted ${
      state.players.find((p) => p.id === pending.askerId)?.name
    }'s suggestion by showing a card.`,
  )

  return {
    ok: true,
    value: {
      status: 'resolved',
      suggestion: pending.guess,
      shownCard: card,
      refutedBy: refuterId
    }
  }
}

/** After a suggestion resolves, the turn passes. */
export function endSuggestion(state: GameState): void {
  advanceTurn(state)
}

/**
 * A player declares the envelope outright. Correct => they win. Wrong => they
 * are eliminated (and still must show cards, keeping the game playable).
 */
export function submitAccusation(state: GameState, playerId: string, guess: Guess): Result<AccusationResult> {
  if (state.phase !== 'playing') return { ok: false, error: 'game is not in play' }
  const accuser = requirePlayer(state, playerId)
  if (!accuser.ok) return accuser
  if (accuser.value.eliminated) return { ok: false, error: 'eliminated players cannot accuse' }
  if (state.activePlayerIndex !== state.players.findIndex((p) => p.id === playerId)) {
    return { ok: false, error: 'not your turn' }
  }
  const guessOk = requireValidGuess(guess)
  if (!guessOk.ok) return guessOk

  const correct =
    guess.hacker === state.envelope.hacker &&
    guess.vector === state.envelope.vector &&
    guess.target === state.envelope.target

  if (correct) {
    state.phase = 'over'
    state.log.push(`${accuser.value.name} accused correctly and won the game!`)
    return { ok: true, value: { correct, winnerId: playerId, eliminatedId: null } }
  }

  accuser.value.eliminated = true
  state.log.push(`${accuser.value.name} accused incorrectly and is eliminated.`)
  const alive = state.players.filter((p) => !p.eliminated)
  if (alive.length === 1) {
    state.phase = 'over'
    state.log.push(`${alive[0].name} is the last operative standing and wins!`)
    return { ok: true, value: { correct, winnerId: alive[0].id, eliminatedId: playerId } }
  }
  advanceTurn(state)
  return { ok: true, value: { correct, winnerId: null, eliminatedId: playerId } }
}
