import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { server, rooms, activeConnections, timeouts, clearRoomTimers } from './server'

const DEV_TEST_PASSWORD = 'test-dev-password'
process.env.DEV_PASSWORD = DEV_TEST_PASSWORD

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
    ws1.send(JSON.stringify({ type: 'move', payload: { targetId: 'room-study' } }))
    const stateAfterMove = await movePromise
    assert.equal(stateAfterMove.players[0].location, 'room-study')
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
    state.players[0].location = 'room-study'
    state.players[1].hand = [
      { id: 'suspect-scarlett', name: 'Miss Scarlett', category: 'suspect' },
      { id: 'weapon-candlestick', name: 'Candlestick', category: 'weapon' }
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
          suspect: 'suspect-scarlett',
          weapon: 'weapon-candlestick',
          room: 'room-study'
        }
      }
    }))

    const cardShown = await cardShownPromise
    assert.equal(cardShown.shownCard.id, 'suspect-scarlett')
    assert.equal(cardShown.refutedBy, p2Id)

    for (const ws of sockets) {
      ws.close()
    }
  })

  await t.test('Host room features (start restriction, dissolve)', async () => {
    const resRoom = await request('POST', `${baseUrl}/rooms`, { seed: 'host-test-seed' })
    const code = resRoom.body.code

    const p1 = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Aida' })).body.playerId
    const p2 = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Bram' })).body.playerId
    const p3 = (await request('POST', `${baseUrl}/rooms/${code}/join`, { name: 'Cleo' })).body.playerId

    const snapshot = (await request('GET', `${baseUrl}/rooms/${code}?playerId=${p1}`)).body
    assert.equal(snapshot.hostId, p1)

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

    const errorPromise = new Promise<any>((resolve) => {
      ws2.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'error') resolve(msg)
      })
    })

    ws2.send(JSON.stringify({ type: 'start' }))
    const errMsg = await errorPromise
    assert.match(errMsg.message, /only the host/i)

    const snapshotLobby = (await request('GET', `${baseUrl}/rooms/${code}?playerId=${p1}`)).body
    assert.equal(snapshotLobby.phase, 'lobby')

    const errorPromise2 = new Promise<any>((resolve) => {
      ws2.once('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'error') resolve(msg)
      })
    })

    ws2.send(JSON.stringify({ type: 'dissolve' }))
    const errMsg2 = await errorPromise2
    assert.match(errMsg2.message, /only the host/i)

    const dissolvedPromise1 = new Promise<any>((resolve) => {
      ws1.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'dissolved') resolve(msg)
      })
    })
    const dissolvedPromise2 = new Promise<any>((resolve) => {
      ws2.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        if (msg.type === 'dissolved') resolve(msg)
      })
    })

    ws1.send(JSON.stringify({ type: 'dissolve' }))
    await Promise.all([dissolvedPromise1, dissolvedPromise2])

    const snapshotDeleted = await request('GET', `${baseUrl}/rooms/${code}?playerId=${p1}`)
    assert.equal(snapshotDeleted.statusCode, 404)

    for (const ws of sockets) {
      ws.close()
    }
  })

  await t.test('developer tools unlock, diagnostic room, takeover and cleanup', async () => {
    const badUnlock = await request('POST', `${baseUrl}/dev/unlock`, { password: 'wrong' })
    assert.equal(badUnlock.statusCode, 401)

    const originalDevPassword = process.env.DEV_PASSWORD
    delete process.env.DEV_PASSWORD
    try {
      const defaultUnlock = await request('POST', `${baseUrl}/dev/unlock`, { password: '3NT0T' })
      assert.equal(defaultUnlock.statusCode, 200)
    } finally {
      process.env.DEV_PASSWORD = originalDevPassword
    }

    const unlock = await request('POST', `${baseUrl}/dev/unlock`, { password: DEV_TEST_PASSWORD })
    assert.equal(unlock.statusCode, 200)
    const token = unlock.body.token
    assert.ok(token)

    const created = await request('POST', `${baseUrl}/dev/room`, { name: 'DevHost', token })
    assert.equal(created.statusCode, 201)
    assert.equal(created.body.players.length, 6)
    assert.equal(created.body.players[0].id, created.body.playerId)
    const code = created.body.code
    const hostId = created.body.playerId
    const slot2 = created.body.players[1].id
    const slot3 = created.body.players[2].id
    assert.equal(rooms.get(code)?.dev, true)
    assert.equal(rooms.get(code)?.phase, 'playing')

    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(`${wsUrl}?room=${code}&playerId=${hostId}`)
      socket.on('open', () => resolve(socket))
      socket.on('error', reject)
    })

    const waitFor = (label: string, predicate: (msg: any) => boolean) => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.off('message', handler)
        reject(new Error(`Timed out waiting for ${label}`))
      }, 1000)
      const handler = (data: any) => {
        const msg = JSON.parse(data.toString())
        if (predicate(msg)) {
          clearTimeout(timer)
          ws.off('message', handler)
          resolve(msg)
        }
      }
      ws.on('message', handler)
    })

    await new Promise((r) => setTimeout(r, 20))

    ws.send(JSON.stringify({ type: 'dev', token, action: 'intel' }))
    const intelMsg = await waitFor('intel', (msg) => msg.type === 'dev-intel')
    assert.equal(intelMsg.intel.players.length, 6)
    assert.ok(intelMsg.intel.envelope.suspect)

    ws.send(JSON.stringify({ type: 'dev', token: 'bad', action: 'intel' }))
    const badTokenMsg = await waitFor('bad token', (msg) => msg.type === 'error' && /dev token/i.test(msg.message))
    assert.match(badTokenMsg.message, /dev token/i)

    ws.send(JSON.stringify({ type: 'dev', token, action: 'slot', payload: { playerId: slot2 } }))
    const slotState = await waitFor('slot state', (msg) => msg.type === 'state')
    assert.ok(slotState.state.players.find((p: any) => p.id === slot2).hand)

    ws.send(JSON.stringify({
      type: 'dev',
      token,
      action: 'control',
      payload: { control: 'set-turn', playerId: slot2 },
    }))
    const turnState = await waitFor('turn state', (msg) => msg.type === 'state' && msg.state.activePlayerIndex === 1)
    assert.equal(turnState.state.activePlayerIndex, 1)

    ws.send(JSON.stringify({
      type: 'dev',
      token,
      action: 'control',
      payload: { control: 'set-ap', playerId: slot2, value: 3 },
    }))
    const apState = await waitFor('ap state', (msg) => msg.type === 'state' && msg.state.players[1].ap === 3)
    assert.equal(apState.state.players[1].ap, 3)

    ws.send(JSON.stringify({ type: 'move', payload: { targetId: 'room-study' } }))
    const moveState = await waitFor('move state', (msg) => msg.type === 'state' && msg.state.players[1].location === 'room-study')
    assert.equal(moveState.state.players[1].location, 'room-study')

    const refuterHand = intelMsg.intel.players.find((p: any) => p.id === slot3).hand
    const suspect = refuterHand.find((c: any) => c.category === 'suspect')?.id || 'suspect-scarlett'
    const weapon = refuterHand.find((c: any) => c.category === 'weapon')?.id || 'weapon-candlestick'
    ws.send(JSON.stringify({
      type: 'suggest',
      payload: { guess: { suspect, weapon, room: 'room-study' } },
    }))
    await waitFor('pending state', (msg) => msg.type === 'state' && (
      !!msg.state.pendingRefutation || !!msg.state.pendingResolution
    ))

    ws.send(JSON.stringify({
      type: 'dev',
      token,
      action: 'control',
      payload: { control: 'resolve-refute' },
    }))
    const resolvedState = await waitFor('resolved state', (msg) => msg.type === 'state' && (
      !msg.state.pendingRefutation && !msg.state.pendingResolution
    ))
    assert.equal(resolvedState.state.pendingRefutation, null)
    assert.equal(resolvedState.state.pendingResolution, null)

    const dissolved = waitFor('dissolved', (msg) => msg.type === 'dissolved')
    ws.send(JSON.stringify({ type: 'dev', token, action: 'exit' }))
    await dissolved
    assert.equal(rooms.has(code), false)
    ws.close()
  })
})
