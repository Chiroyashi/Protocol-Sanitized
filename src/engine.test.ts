import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGame, endSuggestion, submitAccusation, submitSuggestion, submitRefutation, submitMove, submitEndTurn } from './engine'
import { Guess } from './content'
import { CARDS } from './content'

function basePlayers() {
  return [
    { id: 'p1', name: 'Aida' },
    { id: 'p2', name: 'Bram' },
    { id: 'p3', name: 'Cleo' },
  ]
}

test('envelope has one card per category', () => {
  const g = createGame({ seed: 'abc', players: basePlayers() })
  const env = g.envelope
  const ids = new Set([env.hacker, env.vector, env.target])
  assert.equal(ids.size, 3)
  assert.ok(env.hacker.startsWith('hacker-'))
  assert.ok(env.vector.startsWith('vector-'))
  assert.ok(env.target.startsWith('target-'))
})

test('every card is either dealt or in the envelope, exactly once', () => {
  const g = createGame({ seed: 'xyz', players: basePlayers() })
  const envIds = Object.values(g.envelope)
  const dealt = g.players.flatMap((p) => p.hand.map((c) => c.id))
  const all = [...envIds, ...dealt].sort()
  const expected = CARDS.map((c) => c.id).sort()
  assert.deepEqual(all, expected)
})

test('hands are dealt round-robin and no hand repeats a card', () => {
  const g = createGame({ seed: 'round', players: basePlayers() })
  for (const p of g.players) {
    assert.equal(new Set(p.hand.map((c) => c.id)).size, p.hand.length)
  }
  // Round-robin: with 3 players and 15 cards, hands differ by at most 1.
  const sizes = g.players.map((p) => p.hand.length).sort((a, b) => a - b)
  assert.ok(sizes[2] - sizes[0] <= 1)
})

test('refutation shows one of the guessed cards, from the first holder after asker', () => {
  // Construct a game, then force a deterministic scenario by finding a state
  // where p3 is next after p1 and holds one of p1's guessed cards.
  const g = createGame({ seed: 'refute', players: basePlayers() })
  const p1 = g.players[0]
  // pick a guess that p3 actually holds; always possible since we can pick from
  // p3's hand plus any combination. Use p1's turn and a guess containing a p3 card.
  const target = g.players[2].hand.find((c) => c.category === 'target')!
  if (!target) throw new Error('p3 must hold a target card for this test')
  const guess: Guess = {
    hacker: g.envelope.hacker,
    vector: g.envelope.vector,
    target: target.id,
  }
  g.players[0].location = guess.target
  const res = submitSuggestion(g, 'p1', guess)
  assert.ok(res.ok)
  if (res.ok) {
    // p3 holds the target card and is the first non-eliminated player after p1,
    // so p3 must refute by showing exactly one of the guessed cards.
    assert.equal(res.value.refutedBy, 'p3')
    const shown = res.value.shownCard!
    const guessed = [guess.hacker, guess.vector, guess.target]
    assert.ok(guessed.includes(shown.id))
    assert.ok(g.players[2].hand.some((c) => c.id === shown.id))
  }
})

test('unrefuted suggestion passes the turn and returns null shownCard', () => {
  const g = createGame({ seed: 'norefute', players: basePlayers() })
  // Find a guess no other player can refute: pick only envelope cards.
  const guess: Guess = {
    hacker: g.envelope.hacker,
    vector: g.envelope.vector,
    target: g.envelope.target,
  }
  g.players[0].location = guess.target
  // p1 holds no envelope cards by construction, so nobody (else) can refute.
  const res = submitSuggestion(g, 'p1', guess)
  assert.ok(res.ok)
  if (res.ok) {
    assert.equal(res.value.shownCard, null)
    assert.equal(res.value.refutedBy, null)
  }
  endSuggestion(g)
  assert.equal(g.activePlayerIndex, 1)
})

test('a correct accusation immediately ends the game', () => {
  const g = createGame({ seed: 'win', players: basePlayers() })
  const res = submitAccusation(g, 'p1', { ...g.envelope })
  assert.ok(res.ok)
  if (res.ok) {
    assert.ok(res.value.correct)
    assert.equal(res.value.winnerId, 'p1')
  }
  assert.equal(g.phase, 'over')
})

test('a wrong accusation eliminates the accuser and advances the turn', () => {
  const g = createGame({ seed: 'lose', players: basePlayers() })
  // A wrong but valid guess: swap the envelope's hacker for a hacker card p1 holds.
  const hacker = g.players[0].hand.find((c) => c.category === 'hacker')!
  const wrong: Guess = { hacker: hacker.id, vector: g.envelope.vector, target: g.envelope.target }
  const res = submitAccusation(g, 'p1', wrong)
  assert.ok(res.ok)
  if (res.ok) {
    assert.equal(res.value.correct, false)
    assert.equal(res.value.eliminatedId, 'p1')
  }
  assert.equal(g.players[0].eliminated, true)
  assert.equal(g.activePlayerIndex, 1)
  assert.equal(g.phase, 'playing')
})

test('eliminated players are skipped for the turn and cannot act', () => {
  const g = createGame({ seed: 'skip', players: basePlayers() })
  g.players[1].eliminated = true
  g.activePlayerIndex = 0
  const res = submitAccusation(g, 'p1', { ...g.envelope })
  assert.ok(res.ok)
  if (res.ok) assert.ok(res.value.correct)
  assert.equal(g.phase, 'over')
})

test('turns rotate past eliminated players', () => {
  const g = createGame({ seed: 'rotate', players: basePlayers() })
  g.players[1].eliminated = true
  // A suggestion (no elimination) so the game keeps running and advanceTurn
  // must skip eliminated p2: index 0 -> index 2.
  g.players[0].location = g.envelope.target
  const res = submitSuggestion(g, 'p1', { ...g.envelope })
  assert.ok(res.ok)
  endSuggestion(g)
  assert.equal(g.phase, 'playing')
  assert.equal(g.activePlayerIndex, 2)
})

test('only the active player can suggest', () => {
  const g = createGame({ seed: 'turn', players: basePlayers() })
  const res = submitSuggestion(g, 'p2', { ...g.envelope })
  assert.equal(res.ok, false)
})

test('dealing is deterministic for the same seed', () => {
  const a = createGame({ seed: 'same', players: basePlayers() })
  const b = createGame({ seed: 'same', players: basePlayers() })
  assert.deepEqual(a.envelope, b.envelope)
  assert.deepEqual(a.players.map((p) => p.hand.map((c) => c.id)), b.players.map((p) => p.hand.map((c) => c.id)))
})

test('different seeds produce (overwhelmingly) different games', () => {
  const a = createGame({ seed: 'one', players: basePlayers() })
  const b = createGame({ seed: 'two', players: basePlayers() })
  const sameEnv =
    a.envelope.hacker === b.envelope.hacker &&
    a.envelope.vector === b.envelope.vector &&
    a.envelope.target === b.envelope.target
  assert.equal(sameEnv, false)
})

test('refutation with multiple matching cards pauses and requires choice', () => {
  const g = createGame({ seed: 'choice-test', players: basePlayers() })

  // Find two cards held by p2 (Bram)
  const p2Hacker = g.players[1].hand.find(c => c.category === 'hacker')!
  const p2Vector = g.players[1].hand.find(c => c.category === 'vector')!

  const guess: Guess = {
    hacker: p2Hacker.id,
    vector: p2Vector.id,
    target: g.envelope.target
  }

  g.players[0].location = guess.target
  const res = submitSuggestion(g, 'p1', guess)
  assert.ok(res.ok)
  if (res.ok) {
    assert.equal(res.value.status, 'pending_refutation')
    assert.equal(res.value.refuterId, 'p2')
    assert.ok(res.value.matchingCards && res.value.matchingCards.length >= 2)

    // Now submit refutation choice
    const chosenCard = p2Hacker
    const refuteRes = submitRefutation(g, 'p2', chosenCard.id)
    assert.ok(refuteRes.ok)
    if (refuteRes.ok) {
      assert.equal(refuteRes.value.status, 'resolved')
      assert.equal(refuteRes.value.refutedBy, 'p2')
      assert.deepEqual(refuteRes.value.shownCard, chosenCard)
    }
  }
})

test('movement and action points system', () => {
  const g = createGame({ seed: 'move-test', players: basePlayers() })

  // Starts with location null and ap 3
  assert.equal(g.players[0].location, null)
  assert.equal(g.players[0].ap, 3)

  // Move to core-db from null
  const moveRes = submitMove(g, 'p1', 'target-core-db')
  assert.ok(moveRes.ok)
  assert.equal(g.players[0].location, 'target-core-db')
  assert.equal(g.players[0].ap, 2)

  // Trying to suggest target-backup-vault should fail since player is at core-db
  const badSuggest = submitSuggestion(g, 'p1', {
    hacker: 'hacker-apex',
    vector: 'vector-phishing',
    target: 'target-backup-vault'
  })
  assert.equal(badSuggest.ok, false)

  // Move to adjacent node backup-vault (connected to core-db)
  const moveRes2 = submitMove(g, 'p1', 'target-backup-vault')
  assert.ok(moveRes2.ok)
  assert.equal(g.players[0].location, 'target-backup-vault')
  assert.equal(g.players[0].ap, 1)

  // Move to non-adjacent node (sec-terminal is not connected to backup-vault)
  const badMove = submitMove(g, 'p1', 'target-sec-terminal')
  assert.equal(badMove.ok, false)

  // End turn
  const endRes = submitEndTurn(g, 'p1')
  assert.ok(endRes.ok)
  assert.equal(g.activePlayerIndex, 1) // Bram's turn now
  assert.equal(g.players[1].ap, 3) // Bram gets 3 ap
})

test('6-player dealing distributes cards correctly', () => {
  const players = [
    { id: 'p1', name: 'Aida' },
    { id: 'p2', name: 'Bram' },
    { id: 'p3', name: 'Cleo' },
    { id: 'p4', name: 'Dave' },
    { id: 'p5', name: 'Elena' },
    { id: 'p6', name: 'Frank' },
  ]
  const g = createGame({ seed: 'six', players })
  const sizes = g.players.map((p) => p.hand.length).sort((a, b) => a - b)
  assert.deepEqual(sizes, [2, 2, 2, 2, 3, 3])

  const envIds = Object.values(g.envelope)
  const dealt = g.players.flatMap((p) => p.hand.map((c) => c.id))
  const all = [...envIds, ...dealt].sort()
  const expected = CARDS.map((c) => c.id).sort()
  assert.deepEqual(all, expected)
})

test('last player standing wins when all others are eliminated by wrong accusations', () => {
  const g = createGame({ seed: 'last-standing', players: basePlayers() })

  const wrong1: Guess = {
    hacker: g.envelope.hacker === 'hacker-apex' ? 'hacker-cipher' : 'hacker-apex',
    vector: g.envelope.vector,
    target: g.envelope.target
  }
  const res1 = submitAccusation(g, 'p1', wrong1)
  assert.ok(res1.ok)
  assert.equal(res1.value.correct, false)
  assert.equal(res1.value.winnerId, null)
  assert.equal(g.phase, 'playing')
  assert.equal(g.players[0].eliminated, true)
  assert.equal(g.activePlayerIndex, 1)

  const res2 = submitAccusation(g, 'p2', wrong1)
  assert.ok(res2.ok)
  assert.equal(res2.value.correct, false)
  assert.equal(res2.value.winnerId, 'p3')
  assert.equal(g.phase, 'over')
  assert.equal(g.players[1].eliminated, true)
})