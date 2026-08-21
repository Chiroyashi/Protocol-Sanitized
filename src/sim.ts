/**
 * Headless game simulator — play a full match from the terminal to sanity-check
 * the engine end to end. Not a bot; it asks the human for moves.
 *
 * Run: npm run sim
 */
import * as readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import { createGame, currentPlayer, endSuggestion, submitAccusation, submitSuggestion, submitRefutation } from './engine'
import { CARD_BY_ID, CARDS, CATEGORIES, Guess } from './content'

const rl = readline.createInterface({ input, output })

const players = [
  { id: 'p1', name: 'Aida' },
  { id: 'p2', name: 'Bram' },
  { id: 'p3', name: 'Cleo' },
]
const game = createGame({ seed: 'demo', players })

function pickFromPrompt(prompt: string, ids: string[]): Promise<string> {
  return rl.question(
    `${prompt}\n${ids
      .map((id, i) => `  ${i + 1}. ${CARD_BY_ID.get(id)!.name}`)
      .join('\n')}\n> `,
  )
}

async function chooseGuess(prompt: string): Promise<Guess> {
  const guess: Partial<Guess> = {}
  for (const cat of CATEGORIES) {
    const choice = await pickFromPrompt(
      `${prompt} — pick a ${cat} card`,
      CARDS.filter((c) => c.category === cat).map((c) => c.id),
    )
    guess[cat] = CARDS.filter((c) => c.category === cat)[Number(choice) - 1].id
  }
  return guess as Guess
}

async function main() {
  console.log('=== Protocol: Sanitized — engine demo ===')
  for (const p of game.players) {
    console.log(`${p.name} hand: ${p.hand.map((c) => c.name).join(', ')}`)
  }
  console.log('(envelope stays secret)\n')

  while (game.phase === 'playing') {
    const p = currentPlayer(game)
    console.log(`--- Turn ${game.turnNumber}: ${p.name} ---`)
    const action = await rl.question('(s)uggest / (a)ccuse / (q)uit > ')
    if (action === 'q') break

    if (action === 'a') {
      const guess = await chooseGuess('Accuse')
      const res = submitAccusation(game, p.id, guess)
      if (!res.ok) {
        console.log(`! ${res.error}`)
      } else if (res.value.correct) {
        console.log(`WINNER: ${p.name}`)
      } else {
        console.log(`${p.name} was wrong and is out.`)
      }
      continue
    }

    const guess = await chooseGuess('Suggest')
    const res = submitSuggestion(game, p.id, guess)
    if (!res.ok) {
      console.log(`! ${res.error}`)
      continue
    }
    if (res.value.status === 'pending_refutation') {
      const refuterId = res.value.refuterId!
      const refuter = game.players.find((pl) => pl.id === refuterId)!
      const matchingCards = res.value.matchingCards!

      console.log(`\n${refuter.name} must choose a card to refute:`)
      const choice = await pickFromPrompt(
        `Choose a card to show to ${p.name}`,
        matchingCards.map((c) => c.id),
      )
      const chosenCard = matchingCards[Number(choice) - 1]

      const refuteRes = submitRefutation(game, refuterId, chosenCard.id)
      if (!refuteRes.ok) {
        console.log(`! ${refuteRes.error}`)
        continue
      }
      console.log(`Refuted — you were shown: ${refuteRes.value.shownCard!.name}`)
    } else {
      if (res.value.shownCard) {
        console.log(`Refuted — you were shown: ${res.value.shownCard.name}`)
      } else {
        console.log('Nobody could refute you.')
      }
    }
    endSuggestion(game)
  }

  console.log('\nGame over. Envelope:')
  for (const cat of CATEGORIES) {
    const id = game.envelope[cat]
    console.log(`  ${cat}: ${CARD_BY_ID.get(id)!.name}`)
  }
  rl.close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
