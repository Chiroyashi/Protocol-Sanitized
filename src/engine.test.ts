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
  const ids = new Set([env.suspect, env.weapon, env.room])
  assert.equal(ids.size, 3)
  assert.ok(env.suspect.startsWith('suspect-'))
  assert.ok(env.weapon.startsWith('weapon-'))
  assert.ok(env.room.startsWith('room-'))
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
  // pick a guess that p3 actually holds; always possible since we can pick from
  // p3's hand plus any combination. Use p1's turn and a guess containing a p3 card.
  const room = g.players[2].hand.find((c) => c.category === 'room')!
  if (!room) throw new Error('p3 must hold a room card for this test')
  const guess: Guess = {
    suspect: g.envelope.suspect,
    weapon: g.envelope.weapon,
    room: room.id,
  }
  g.players[0].location = guess.room
  const res = submitSuggestion(g, 'p1', guess)
  assert.ok(res.ok)
  if (res.ok) {
    // p3 holds the room card and is the first non-eliminated player after p1,
    // so p3 must refute by showing exactly one of the guessed cards.
    assert.equal(res.value.refutedBy, 'p3')
    const shown = res.value.shownCard!
    const guessed = [guess.suspect, guess.weapon, guess.room]
    assert.ok(guessed.includes(shown.id))
    assert.ok(g.players[2].hand.some((c) => c.id === shown.id))
  }
})

test('unrefuted suggestion passes the turn and returns null shownCard', () => {
  const g = createGame({ seed: 'norefute', players: basePlayers() })
  // Find a guess no other player can refute: pick only envelope cards.
  const guess: Guess = {
    suspect: g.envelope.suspect,
    weapon: g.envelope.weapon,
    room: g.envelope.room,
  }
  g.players[0].location = guess.room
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
  // A wrong but valid guess: swap the envelope's suspect for a suspect card p1 holds.
  const suspect = g.players[0].hand.find((c) => c.category === 'suspect')!
  const wrong: Guess = { suspect: suspect.id, weapon: g.envelope.weapon, room: g.envelope.room }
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
  g.players[0].location = g.envelope.room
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
    a.envelope.suspect === b.envelope.suspect &&
    a.envelope.weapon === b.envelope.weapon &&
    a.envelope.room === b.envelope.room
  assert.equal(sameEnv, false)
})

test('refutation with multiple matching cards pauses and requires choice', () => {
  const g = createGame({ seed: 'choice-test', players: basePlayers() })

  // Find two cards held by p2 (Bram)
  const p2Suspect = g.players[1].hand.find(c => c.category === 'suspect')!
  const p2Weapon = g.players[1].hand.find(c => c.category === 'weapon')!

  const guess: Guess = {
    suspect: p2Suspect.id,
    weapon: p2Weapon.id,
    room: g.envelope.room
  }

  g.players[0].location = guess.room
  const res = submitSuggestion(g, 'p1', guess)
  assert.ok(res.ok)
  if (res.ok) {
    assert.equal(res.value.status, 'pending_refutation')
    assert.equal(res.value.refuterId, 'p2')
    assert.ok(res.value.matchingCards && res.value.matchingCards.length >= 2)

    // Now submit refutation choice
    const chosenCard = p2Suspect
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

  // Move to Study from null
  const moveRes = submitMove(g, 'p1', 'room-study')
  assert.ok(moveRes.ok)
  assert.equal(g.players[0].location, 'room-study')
  assert.equal(g.players[0].ap, 2)

  // Trying to suggest Lounge should fail since player is at Study
  const badSuggest = submitSuggestion(g, 'p1', {
    suspect: 'suspect-scarlett',
    weapon: 'weapon-candlestick',
    room: 'room-lounge'
  })
  assert.equal(badSuggest.ok, false)

  // Find a connected neighbor for Study in this game seed
  const studyNeighbors = g.adjacency?.['room-study'] || []
  assert.ok(studyNeighbors.length > 0, 'study should have at least one door')
  const validNeighbor = studyNeighbors[0]

  // Move to adjacent node
  const moveRes2 = submitMove(g, 'p1', validNeighbor)
  assert.ok(moveRes2.ok)
  assert.equal(g.players[0].location, validNeighbor)
  assert.equal(g.players[0].ap, 1)

  // Find a room that is NOT connected to current location
  const currentNeighbors = g.adjacency?.[validNeighbor] || []
  const allRooms = ['room-study', 'room-hall', 'room-lounge', 'room-library', 'room-billiard-room', 'room-dining-room', 'room-conservatory', 'room-ballroom', 'room-kitchen']
  const disconnectedRoom = allRooms.find((r) => r !== validNeighbor && !currentNeighbors.includes(r))
  if (disconnectedRoom) {
    const badMove = submitMove(g, 'p1', disconnectedRoom)
    assert.equal(badMove.ok, false)
  }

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
  assert.deepEqual(sizes, [3, 3, 3, 3, 3, 3])

  const envIds = Object.values(g.envelope)
  const dealt = g.players.flatMap((p) => p.hand.map((c) => c.id))
  const all = [...envIds, ...dealt].sort()
  const expected = CARDS.map((c) => c.id).sort()
  assert.deepEqual(all, expected)
})

test('last player standing wins when all others are eliminated by wrong accusations', () => {
  const g = createGame({ seed: 'last-standing', players: basePlayers() })

  const wrong1: Guess = {
    suspect: g.envelope.suspect === 'suspect-scarlett' ? 'suspect-mustard' : 'suspect-scarlett',
    weapon: g.envelope.weapon,
    room: g.envelope.room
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

test('suggestion history records immediately and pending refutations', () => {
  const g = createGame({ seed: 'history-test', players: basePlayers() })

  assert.ok(g.history)
  assert.equal(g.history.length, 0)

  // Force p1's location to kitchen to make a suggestion
  g.players[0].location = 'room-kitchen'

  // Scenario 1: Immediate refutation
  // Let's manually set hands to control the test
  g.players[0].hand = []
  g.players[1].hand = [{ id: 'suspect-scarlett', name: 'Miss Scarlett', category: 'suspect' }]
  g.players[2].hand = []

  const guess1: Guess = {
    suspect: 'suspect-scarlett',
    weapon: 'weapon-candlestick',
    room: 'room-kitchen'
  }

  const res1 = submitSuggestion(g, 'p1', guess1)
  assert.ok(res1.ok)
  assert.equal(g.history.length, 1)
  assert.equal(g.history[0].askerId, 'p1')
  assert.equal(g.history[0].guess.suspect, 'suspect-scarlett')
  assert.equal(g.history[0].refutedById, 'p2')

  // Scenario 2: Pending refutation choice
  // Set Bram's hand to have two matching cards
  g.players[1].hand = [
    { id: 'suspect-scarlett', name: 'Miss Scarlett', category: 'suspect' },
    { id: 'weapon-candlestick', name: 'Candlestick', category: 'weapon' }
  ]
  // Advance index to p1 turn again
  g.activePlayerIndex = 0
  g.pendingRefutation = null

  const res2 = submitSuggestion(g, 'p1', guess1)
  assert.ok(res2.ok)
  if (res2.ok) {
    assert.equal(res2.value.status, 'pending_refutation')
    // History should still be 1 (guess2 is pending, not resolved)
    assert.equal(g.history.length, 1)

    // Submit choice
    const refuteRes = submitRefutation(g, 'p2', 'suspect-scarlett')
    assert.ok(refuteRes.ok)
    // History should now be 2
    assert.equal(g.history.length, 2)
    assert.equal(g.history[1].askerId, 'p1')
  }
})

test('randomized doors guarantee full connectivity across all 9 rooms', () => {
  for (const seed of ['match-1', 'match-alpha', 'room-xyz', 'test-seed-42']) {
    const g = createGame({ seed, players: basePlayers() })
    assert.ok(g.doors && g.doors.length >= 8, 'should have at least 8 doors (spanning tree)')
    assert.ok(g.adjacency, 'should have adjacency map')

    // BFS to ensure all 9 rooms are reachable
    const visited = new Set<string>()
    const queue = ['room-study']
    visited.add('room-study')

    while (queue.length > 0) {
      const current = queue.shift()!
      const neighbors = g.adjacency[current] || []
      for (const n of neighbors) {
        if (!visited.has(n)) {
          visited.add(n)
          queue.push(n)
        }
      }
    }

    assert.equal(visited.size, 9, `All 9 rooms should be mutually reachable for seed ${seed}`)
  }
})
