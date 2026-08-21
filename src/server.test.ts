import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { server, rooms, activeConnections, timeouts, clearRoomTimers } from './server'

function request(
  method: string,
  url: string,
  body?: any,
): Promise<{ statusCode: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
      },
      (res) => {
        let responseBody = ''
        res.on('data', (chunk) => {
          responseBody += chunk
        })
        res.on('end', () => {
          try {
            resolve({
              statusCode: res.statusCode || 0,
              body: responseBody ? JSON.parse(responseBody) : {},
            })
          } catch {
            resolve({
              statusCode: res.statusCode || 0,
              body: responseBody,
            })
          }
        })
      },
    )
    req.on('error', reject)
    if (body) {
      req.write(JSON.stringify(body))
    }
    req.end()
  })
}

test('server REST API and WebSocket flow', async (t) => {
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const address = server.address() as AddressInfo
  const port = address.port
  const baseUrl = `http://localhost:${port}`
  const wsUrl = `ws://localhost:${port}`

  t.after(() => {
    server.close()
    for (const ws of activeConnections.values()) {
      ws.close()
    }
    activeConnections.clear()
    for (const code of rooms.keys()) {
      clearRoomTimers(code)
    }
    rooms.clear()
  })

  let roomCode = ''
  let p1Id = ''
  let p2Id = ''
  let p3Id = ''

  await t.test('POST /rooms creates a room', async () => {
    const res = await request('POST', `${baseUrl}/rooms`, { seed: 'test-seed' })
    assert.equal(res.statusCode, 201)
    assert.ok(res.body.code)
    roomCode = res.body.code
  })

  await t.test('POST /rooms/:code/join allows players to join', async () => {
    const res1 = await request('POST', `${baseUrl}/rooms/${roomCode}/join`, { name: 'Aida' })
    assert.equal(res1.statusCode, 200)
    p1Id = res1.body.playerId

    const res2 = await request('POST', `${baseUrl}/rooms/${roomCode}/join`, { name: 'Bram' })
    p2Id = res2.body.playerId

    const res3 = await request('POST', `${baseUrl}/rooms/${roomCode}/join`, { name: 'Cleo' })
    p3Id = res3.body.playerId
  })

  await t.test('GET /rooms/:code returns sanitized room state', async () => {
    const res = await request('GET', `${baseUrl}/rooms/${roomCode}?playerId=${p1Id}`)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.phase, 'lobby')
    assert.equal(res.body.players.length, 3)
  })

  await t.test('WebSocket connections and start game', async () => {
    const sockets: WebSocket[] = []
    const connectWS = (playerId: string) => {
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?room=${roomCode}&playerId=${playerId}`)
        ws.on('open', () => resolve(ws))
        ws.on('error', reject)
        sockets.push(ws)
      })
    }

    const ws1 = await connectWS(p1Id)
    await connectWS(p2Id)
    await connectWS(p3Id)

    await new Promise((r) => setTimeout(r, 50))

    const res = await request('GET', `${baseUrl}/rooms/${roomCode}?playerId=${p1Id}`)
    assert.ok(res.body.players.every((p: any) => p.connected))

    const statePromise = new Promise<any>((resolve) => {
      ws1.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'state') resolve(msg.state)
      })
    })

    ws1.send(JSON.stringify({ type: 'start' }))
    const state = await statePromise
    assert.equal(state.phase, 'playing')
    assert.ok(state.players[0].hand.length > 0)
    assert.equal(state.players[1].hand, undefined)

    // Test Move via WebSocket
    const movePromise = new Promise<any>((resolve) => {
      ws1.once('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'state') resolve(msg.state)
      })
    })
    ws1.send(JSON.stringify({ type: 'move', payload: { targetId: 'target-core-db' } }))
    const stateAfterMove = await movePromise
    assert.equal(stateAfterMove.players[0].location, 'target-core-db')
    assert.equal(stateAfterMove.players[0].ap, 2)

    // Test End Turn via WebSocket
    const endTurnPromise = new Promise<any>((resolve) => {
      ws1.once('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'state') resolve(msg.state)
      })
    })
    ws1.send(JSON.stringify({ type: 'endTurn' }))
    const stateAfterEndTurn = await endTurnPromise
    assert.equal(stateAfterEndTurn.activePlayerIndex, 1) // Next player index

    for (const ws of sockets) {
      ws.close()
    }
  })

  await t.test('turn timeout automatically advances the turn', async () => {
    const originalTurnTimeout = timeouts.turn
    timeouts.turn = 50
    t.after(() => {
      timeouts.turn = originalTurnTimeout
      clearRoomTimers(roomCode)
    })

    const res = await request('POST', `${baseUrl}/rooms`, { seed: 'turn-timeout-seed' })
    const code = res.body.code

    const p1 = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Aida' })).body.playerId
    const p2 = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Bram' })).body.playerId
    const p3 = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Cleo' })).body.playerId

    const sockets: WebSocket[] = []
    const connectWS = (playerId: string) => {
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?room=${code}&playerId=${playerId}`)
        ws.on('open', () => resolve(ws))
        ws.on('error', reject)
        sockets.push(ws)
      })
    }

    const ws1 = await connectWS(p1)
    const ws2 = await connectWS(p2)
    const ws3 = await connectWS(p3)

    await new Promise((r) => setTimeout(r, 20))

    const turn1Promise = new Promise<any>((resolve) => {
      ws2.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'state' && msg.state.phase === 'playing') {
          if (msg.state.activePlayerIndex === 1) {
            resolve(msg.state)
          }
        }
      })
    })

    ws1.send(JSON.stringify({ type: 'start' }))

    const stateAfterTimeout = await turn1Promise
    assert.equal(stateAfterTimeout.activePlayerIndex, 1)

    for (const ws of sockets) {
      ws.close()
    }
  })

  await t.test('refutation timeout automatically refutes with first card', async () => {
    const originalRefuteTimeout = timeouts.refute
    timeouts.refute = 50
    t.after(() => {
      timeouts.refute = originalRefuteTimeout
      clearRoomTimers(roomCode)
    })

    const res = await request('POST', `${baseUrl}/rooms`, { seed: 'refute-timeout-seed' })
    const code = res.body.code

    const p1Id = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Aida' })).body.playerId
    const p2Id = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Bram' })).body.playerId
    const p3Id = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Cleo' })).body.playerId

    const sockets: WebSocket[] = []
    const connectWS = (playerId: string) => {
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?room=${code}&playerId=${playerId}`)
        ws.on('open', () => resolve(ws))
        ws.on('error', reject)
        sockets.push(ws)
      })
    }

    const ws1 = await connectWS(p1Id)
    const ws2 = await connectWS(p2Id)
    const ws3 = await connectWS(p3Id)

    await new Promise((r) => setTimeout(r, 20))

    ws1.send(JSON.stringify({ type: 'start' }))
    await new Promise((r) => setTimeout(r, 20))

    const room = rooms.get(code)!
    const state = room.gameState!
    state.players[0].location = 'target-core-db'
    state.players[1].hand = [
      { id: 'hacker-apex', name: 'Apex', category: 'hacker' },
      { id: 'vector-ransomware', name: 'Ransomware', category: 'vector' }
    ]

    const cardShownPromise = new Promise<any>((resolve) => {
      ws1.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'card-shown') {
          resolve(msg)
        }
      })
    })

    ws1.send(JSON.stringify({
      type: 'suggest',
      payload: {
        guess: {
          hacker: 'hacker-apex',
          vector: 'vector-ransomware',
          target: 'target-core-db'
        }
      }
    }))

    const cardShown = await cardShownPromise
    assert.equal(cardShown.shownCard.id, 'hacker-apex')
    assert.equal(cardShown.refutedBy, p2Id)

    for (const ws of sockets) {
      ws.close()
    }
  })
})
