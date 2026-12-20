import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { URL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import { createGame, GameState, submitSuggestion, submitRefutation, submitAccusation, endSuggestion, submitMove, submitEndTurn } from './engine'
import { Card, Guess, CARD_BY_ID } from './content'

interface Player {
  id: string
  name: string
  connected: boolean
}

interface Room {
  code: string
  seed: string
  phase: 'lobby' | 'playing' | 'over'
  players: Player[]
  gameState: GameState | null
  hostId?: string
  dev?: boolean
  devOwnerId?: string
  pendingResolution?: {
    askerId: string
    guess: Guess
    refutedById: string | null
    shownCard: Card | null
    acknowledged: string[]
  } | null
}

const rooms = new Map<string, Room>()
const activeConnections = new Map<string, WebSocket>()
const devTokens = new Set<string>()
const devViews = new Map<WebSocket, string>()

interface RoomTimers {
  turnTimer?: NodeJS.Timeout
  refuteTimer?: NodeJS.Timeout
}

const timeouts = {
  turn: 60000,
  refute: 30000,
}

const roomTimers = new Map<string, RoomTimers>()

function clearRoomTimers(code: string) {
  const timers = roomTimers.get(code)
  if (timers) {
    if (timers.turnTimer) clearTimeout(timers.turnTimer)
    if (timers.refuteTimer) clearTimeout(timers.refuteTimer)
    roomTimers.delete(code)
  }
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let code = ''
  do {
    code = ''
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)]
    }
  } while (rooms.has(code))
  return code
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {})
      } catch {
        reject(new Error('Invalid JSON'))
      }
    })
    req.on('error', reject)
  })
}

function sanitizeState(state: GameState, playerId: string): any {
  return {
    id: state.id,
    phase: state.phase,
    activePlayerIndex: state.activePlayerIndex,
    turnNumber: state.turnNumber,
    log: state.log,
    history: state.history,
    pendingRefutation: state.pendingRefutation
      ? {
          askerId: state.pendingRefutation.askerId,
          refuterId: state.pendingRefutation.refuterId,
          guess: state.pendingRefutation.guess,
          matchingCards:
            state.pendingRefutation.refuterId === playerId
              ? state.pendingRefutation.matchingCards
              : undefined,
        }
      : null,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      location: p.location,
      eliminated: p.eliminated,
      ap: p.ap,
      hand: p.id === playerId || state.phase === 'over' ? p.hand : undefined,
      handSize: p.hand.length,
    })),
    doors: state.doors,
    adjacency: state.adjacency,
    envelope: state.phase === 'over' ? state.envelope : undefined,
  }
}

function getRoomSnapshot(room: Room, playerId: string): any {
  if (room.phase === 'lobby') {
    return {
      code: room.code,
      phase: 'lobby',
      hostId: room.hostId,
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
      })),
    }
  }

  if (room.gameState) {
    const sanitized = sanitizeState(room.gameState, playerId)
    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      ...sanitized,
      pendingResolution: room.pendingResolution
        ? {
            askerId: room.pendingResolution.askerId,
            guess: room.pendingResolution.guess,
            refutedById: room.pendingResolution.refutedById,
            shownCard: room.pendingResolution.askerId === playerId ? room.pendingResolution.shownCard : null,
            acknowledged: room.pendingResolution.acknowledged,
          }
        : null,
      players: sanitized.players.map((p: any) => {
        const roomPlayer = room.players.find((rp) => rp.id === p.id)
        return {
          ...p,
          connected: roomPlayer ? roomPlayer.connected : false,
        }
      }),
    }
  }

  return { code: room.code, phase: room.phase, hostId: room.hostId }
}

function activeSocketForPlayer(room: Room, playerId: string): WebSocket | undefined {
  for (const [ws, viewId] of devViews) {
    if (viewId === playerId && ws.readyState === WebSocket.OPEN) return ws
  }
  return activeConnections.get(playerId)
}

function broadcastToRoom(room: Room, data: any) {
  const payload = JSON.stringify(data)
  for (const player of room.players) {
    const ws = activeConnections.get(player.id)
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(payload)
    }
  }
}

function broadcastState(room: Room) {
  for (const player of room.players) {
    const ws = activeConnections.get(player.id)
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'state',
          state: getRoomSnapshot(room, devViews.get(ws) || player.id),
        }),
      )
    }
  }
}

function requireDevToken(token: unknown) {
  if (typeof token !== 'string' || !devTokens.has(token)) throw new Error('Invalid dev token')
}

function dissolveRoom(room: Room) {
  broadcastToRoom(room, { type: 'dissolved', message: 'Room was dissolved by the host.' })
  for (const p of room.players) {
    const ws = activeConnections.get(p.id)
    if (ws) devViews.delete(ws)
    ws?.close(4000, 'Room dissolved')
    activeConnections.delete(p.id)
  }
  clearRoomTimers(room.code)
  rooms.delete(room.code)
}

function autoResolveRefutation(room: Room): boolean {
  if (room.phase !== 'playing' || !room.gameState) return false
  const state = room.gameState
  const pending = state.pendingRefutation
  if (!pending || pending.matchingCards.length === 0) return false

  const refuter = room.players.find((p) => p.id === pending.refuterId)
  const res = submitRefutation(state, pending.refuterId, pending.matchingCards[0].id)
  if (!res.ok) return false

  broadcastToRoom(room, {
    type: 'log',
    message: `${refuter?.name || 'Someone'}'s refutation timed out. Auto-refuted.`,
  })
  const askerWs = activeSocketForPlayer(room, pending.askerId)
  if (askerWs && askerWs.readyState === WebSocket.OPEN) {
    askerWs.send(JSON.stringify({
      type: 'card-shown',
      shownCard: res.value.shownCard,
      refutedBy: pending.refuterId,
    }))
  }
  room.pendingResolution = {
    askerId: pending.askerId,
    guess: pending.guess,
    refutedById: pending.refuterId,
    shownCard: res.value.shownCard,
    acknowledged: [],
  }
  state.pendingRefutation = null
  broadcastState(room)
  updateRoomTimers(room)
  return true
}

function clearPendingResolution(room: Room): boolean {
  if (!room.gameState || !room.pendingResolution) return false

  for (const p of room.players) {
    if (!room.pendingResolution.acknowledged.includes(p.id)) {
      room.pendingResolution.acknowledged.push(p.id)
    }
  }
  room.pendingResolution = null
  endSuggestion(room.gameState)
  broadcastState(room)
  updateRoomTimers(room)
  return true
}

function forceResolvePending(room: Room): boolean {
  if (room.phase !== 'playing' || !room.gameState) return false
  if (room.gameState.pendingRefutation) {
    if (!autoResolveRefutation(room)) return false
    clearPendingResolution(room)
    return true
  }
  return clearPendingResolution(room)
}

function createDiagnosticRoom(name: string) {
  const code = generateRoomCode()
  const seed = randomBytes(6).toString('hex')
  const hostId = `player-${randomBytes(6).toString('hex')}`
  const players: Player[] = [
    { id: hostId, name, connected: false },
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `dev-${code}-${i + 1}`,
      name: `DEV-${i + 2}`,
      connected: false,
    })),
  ]
  const room: Room = {
    code,
    seed,
    phase: 'playing',
    players,
    gameState: null,
    hostId,
    dev: true,
    devOwnerId: hostId,
  }
  room.gameState = createGame({
    id: code,
    seed,
    players: players.map((p) => ({ id: p.id, name: p.name })),
  })
  rooms.set(code, room)
  updateRoomTimers(room)
  return { code, playerId: hostId, players }
}

async function handleDevMessage(room: Room, ws: WebSocket, player: Player, message: any) {
  requireDevToken(message.token)
  if (!room.dev) throw new Error('Dev tools only work in a dev room')

  if (message.action === 'slot') {
    const targetId = message.payload?.playerId
    if (!room.players.some((p) => p.id === targetId)) throw new Error('Unknown dev slot')
    devViews.set(ws, targetId)
    broadcastState(room)
    return
  }

  if (message.action === 'intel') {
    const state = room.gameState
    if (!state) throw new Error('Game not active')
    ws.send(JSON.stringify({
      type: 'dev-intel',
      intel: {
        envelope: state.envelope,
        players: state.players.map((p) => ({ id: p.id, name: p.name, hand: p.hand })),
      },
    }))
    return
  }

  if (message.action === 'control') {
    if (room.phase !== 'playing' || !room.gameState) throw new Error('Game not active')
    const control = message.payload?.control

    if (control === 'resolve-refute') {
      if (!forceResolvePending(room)) throw new Error('No pending step to resolve')
      return
    }

    const targetId = message.payload?.playerId
    const target = room.gameState.players.find((p) => p.id === targetId)
    if (!target) throw new Error('Unknown dev slot')

    if (control === 'set-turn') {
      if (room.gameState.pendingRefutation || room.pendingResolution) {
        throw new Error('Resolve pending step first')
      }
      room.gameState.activePlayerIndex = room.gameState.players.findIndex((p) => p.id === targetId)
      broadcastState(room)
      updateRoomTimers(room)
      return
    }

    if (control === 'set-ap') {
      const amount = Number(message.payload?.value)
      if (!Number.isFinite(amount)) throw new Error('Invalid AP value')
      target.ap = Math.max(0, Math.min(9, Math.floor(amount)))
      broadcastState(room)
      updateRoomTimers(room)
      return
    }

    throw new Error('Unknown dev control')
  }

  if (message.action === 'exit') {
    if (room.devOwnerId === player.id) {
      dissolveRoom(room)
    } else {
      devViews.delete(ws)
      ws.send(JSON.stringify({ type: 'dev-exited' }))
    }
    return
  }

  throw new Error('Unknown dev action')
}

export function updateRoomTimers(room: Room) {
  clearRoomTimers(room.code)

  if (room.phase !== 'playing' || !room.gameState) {
    return
  }

  if (room.pendingResolution) {
    return
  }

  const timers: RoomTimers = {}

  if (room.gameState.pendingRefutation) {
    timers.refuteTimer = setTimeout(() => autoResolveRefutation(room), timeouts.refute)
  } else {
    const activePlayer = room.gameState.players[room.gameState.activePlayerIndex]
    timers.turnTimer = setTimeout(() => {
      if (room.phase !== 'playing' || !room.gameState) return
      const res = submitEndTurn(room.gameState!, activePlayer.id)
      if (res.ok) {
        broadcastToRoom(room, {
          type: 'log',
          message: `${activePlayer.name}'s turn timed out.`,
        })
        broadcastState(room)
        updateRoomTimers(room)
      }
    }, timeouts.turn)
  }

  roomTimers.set(room.code, timers)
}

async function handlePlayerMessage(room: Room, player: Player, message: any) {
  const type = message.type

  if (type === 'start') {
    if (player.id !== room.hostId) throw new Error('Only the host can start the game')
    if (room.phase !== 'lobby') throw new Error('Game already started')
    if (room.players.length < 3) throw new Error('Need at least 3 players')

    room.gameState = createGame({
      id: room.code,
      seed: room.seed,
      players: room.players.map((p) => ({ id: p.id, name: p.name })),
    })
    room.phase = 'playing'

    broadcastToRoom(room, { type: 'log', message: 'Game started!' })
    broadcastState(room)
    return
  }

  if (type === 'dissolve') {
    if (player.id !== room.hostId) throw new Error('Only the host can dissolve the room')
    dissolveRoom(room)
    return
  }

  if (!room.gameState || room.phase !== 'playing') {
    throw new Error('Game not active')
  }

  if (type === 'move') {
    const targetId = message.payload?.targetId
    if (!targetId) throw new Error('Missing targetId')
    const res = submitMove(room.gameState, player.id, targetId)
    if (!res.ok) throw new Error(res.error)
    broadcastState(room)
    return
  }

  if (type === 'endTurn') {
    const res = submitEndTurn(room.gameState, player.id)
    if (!res.ok) throw new Error(res.error)
    broadcastState(room)
    return
  }

  if (type === 'suggest') {
    const guess: Guess = message.payload?.guess
    if (!guess) throw new Error('Missing guess payload')

    const res = submitSuggestion(room.gameState, player.id, guess)
    if (!res.ok) throw new Error(res.error)

    if (res.value.status === 'pending_refutation') {
      const refName = room.players.find((p) => p.id === res.value.refuterId)?.name
      broadcastToRoom(room, {
        type: 'log',
        message: `${player.name} suggested. Waiting for refutation choice from ${refName}.`,
      })
      broadcastState(room)
    } else {
      if (res.value.refutedBy) {
        const refuter = room.players.find((p) => p.id === res.value.refutedBy)
        broadcastToRoom(room, {
          type: 'log',
          message: `${refuter?.name || 'Someone'} refuted ${player.name}'s suggestion.`,
        })

        const askerWs = activeSocketForPlayer(room, player.id)
        if (askerWs && askerWs.readyState === WebSocket.OPEN) {
          askerWs.send(
            JSON.stringify({
              type: 'card-shown',
              shownCard: res.value.shownCard,
              refutedBy: res.value.refutedBy,
            }),
          )
        }
      } else {
        broadcastToRoom(room, {
          type: 'log',
          message: `Nobody could refute ${player.name}'s suggestion.`,
        })
      }
      room.pendingResolution = {
        askerId: player.id,
        guess,
        refutedById: res.value.refutedBy,
        shownCard: res.value.shownCard,
        acknowledged: []
      }
      broadcastState(room)
    }
    return
  }

  if (type === 'refute') {
    const cardId = message.payload?.cardId
    if (!cardId) throw new Error('Missing cardId payload')

    const res = submitRefutation(room.gameState, player.id, cardId)
    if (!res.ok) throw new Error(res.error)

    const asker = room.gameState.players[room.gameState.activePlayerIndex]
    broadcastToRoom(room, {
      type: 'log',
      message: `${player.name} refuted ${asker.name}'s suggestion.`,
    })

    const askerWs = activeSocketForPlayer(room, asker.id)
    if (askerWs && askerWs.readyState === WebSocket.OPEN) {
      askerWs.send(
        JSON.stringify({
          type: 'card-shown',
          shownCard: res.value.shownCard,
          refutedBy: player.id,
        }),
      )
    }

    room.pendingResolution = {
      askerId: asker.id,
      guess: room.gameState.pendingRefutation!.guess,
      refutedById: player.id,
      shownCard: res.value.shownCard,
      acknowledged: []
    }
    room.gameState.pendingRefutation = null
    broadcastState(room)
    return
  }

  if (type === 'continue') {
    if (!room.pendingResolution) {
      throw new Error('No pending suggestion resolution')
    }
    if (!room.pendingResolution.acknowledged.includes(player.id)) {
      room.pendingResolution.acknowledged.push(player.id)
    }

    const activeConnectedPlayerIds = room.players.filter((p) => p.connected).map((p) => p.id)
    const allDone = activeConnectedPlayerIds.every((id) =>
      room.pendingResolution!.acknowledged.includes(id)
    )

    if (allDone) {
      room.pendingResolution = null
      endSuggestion(room.gameState)
      updateRoomTimers(room)
    }
    broadcastState(room)
    return
  }

  if (type === 'accuse') {
    const guess: Guess = message.payload?.guess
    if (!guess) throw new Error('Missing guess payload')

    const res = submitAccusation(room.gameState, player.id, guess)
    if (!res.ok) throw new Error(res.error)

    if (res.value.correct) {
      room.phase = 'over'
      broadcastToRoom(room, {
        type: 'log',
        message: `${player.name} accused correctly and won!`,
      })
    } else {
      const winner = res.value.winnerId ? room.players.find((p) => p.id === res.value.winnerId) : null
      if (winner) {
        room.phase = 'over'
        broadcastToRoom(room, {
          type: 'log',
          message: `${player.name} accused incorrectly. ${winner.name} is the last operative standing and wins!`,
        })
      } else {
        broadcastToRoom(room, {
          type: 'log',
          message: `${player.name} accused incorrectly and is eliminated.`,
        })
      }
    }
    broadcastState(room)
    return
  }

  throw new Error(`Unknown message: ${type}`)
}

function serveFile(filePath: string, res: http.ServerResponse) {
  const ext = path.extname(filePath).toLowerCase()
  const mimeTypes: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
  }
  res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' })
  fs.createReadStream(filePath).pipe(res)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '', `http://${req.headers.host}`)
  const pathName = url.pathname
  const method = req.method

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  try {
    if (method === 'POST' && pathName === '/dev/unlock') {
      const devPassword = process.env.DEV_PASSWORD || '3NT0T'
      const body = await readJsonBody(req)
      if (body.password !== devPassword) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Wrong password' }))
        return
      }
      const token = randomBytes(24).toString('hex')
      devTokens.add(token)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ token }))
      return
    }

    if (method === 'POST' && pathName === '/dev/room') {
      const body = await readJsonBody(req)
      const auth = req.headers.authorization
      const token = typeof auth === 'string' && auth.startsWith('Bearer ')
        ? auth.slice(7)
        : body.token
      if (typeof token !== 'string' || !devTokens.has(token)) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Invalid dev token' }))
        return
      }
      const name = (body.name || '').trim()
      if (!name) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Name is required' }))
        return
      }
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(createDiagnosticRoom(name)))
      return
    }

    if (method === 'POST' && pathName === '/rooms') {
      const body = await readJsonBody(req)
      const seed = body.seed || Math.random().toString(36).substring(2, 9)
      const code = generateRoomCode()

      rooms.set(code, {
        code,
        seed,
        phase: 'lobby',
        players: [],
        gameState: null,
        hostId: '',
      })
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code }))
      return
    }

    const joinMatch = pathName.match(/^\/rooms\/([A-Z0-9]+)\/join$/)
    if (method === 'POST' && joinMatch) {
      const code = joinMatch[1]
      const room = rooms.get(code)
      if (!room) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Room not found' }))
        return
      }

      if (room.phase !== 'lobby') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Game already started' }))
        return
      }

      const body = await readJsonBody(req)
      const name = (body.name || '').trim()
      if (!name) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Name is required' }))
        return
      }

      if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Name already taken' }))
        return
      }

      if (room.players.length >= 6) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Room is full' }))
        return
      }

      const playerId = `player-${Math.random().toString(36).substring(2, 9)}`
      const isFirstPlayer = room.players.length === 0
      room.players.push({ id: playerId, name, connected: false })
      if (isFirstPlayer) {
        room.hostId = playerId
      }

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ playerId, name }))
      return
    }

    const roomMatch = pathName.match(/^\/rooms\/([A-Z0-9]+)$/)
    if (method === 'GET' && roomMatch) {
      const code = roomMatch[1]
      const room = rooms.get(code)
      if (!room) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Room not found' }))
        return
      }

      const playerId = url.searchParams.get('playerId') || ''
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(getRoomSnapshot(room, playerId)))
      return
    }

    // Serve static files from dist/client/
    let filePath = path.join(process.cwd(), 'dist', 'client', pathName === '/' ? 'index.html' : pathName)
    const relative = path.relative(path.join(process.cwd(), 'dist', 'client'), filePath)
    if (relative.startsWith('..')) {
      res.writeHead(403)
      res.end('Forbidden')
      return
    }

    fs.stat(filePath, (err, stats) => {
      if (err || !stats.isFile()) {
        filePath = path.join(process.cwd(), 'dist', 'client', 'index.html')
        fs.stat(filePath, (err2, stats2) => {
          if (err2 || !stats2.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain' })
            res.end('Not Found')
            return
          }
          serveFile(filePath, res)
        })
        return
      }
      serveFile(filePath, res)
    })
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: err.message || 'Internal server error' }))
  }
})

const wss = new WebSocketServer({ server })

wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
  const url = new URL(req.url || '', `http://${req.headers.host}`)
  const code = url.searchParams.get('room') || ''
  const playerId = url.searchParams.get('playerId') || ''

  const room = rooms.get(code)
  if (!room) {
    ws.close(4001, 'Room not found')
    return
  }

  const player = room.players.find((p) => p.id === playerId)
  if (!player) {
    ws.close(4002, 'Player not found')
    return
  }

  player.connected = true
  activeConnections.set(playerId, ws)

  broadcastToRoom(room, { type: 'log', message: `${player.name} connected.` })
  broadcastState(room)

  ws.on('message', async (data) => {
    try {
      const message = JSON.parse(data.toString())
      if (message.type === 'dev') {
        await handleDevMessage(room, ws, player, message)
        return
      }
      const viewedId = devViews.get(ws)
      const actingPlayer = viewedId
        ? room.players.find((p) => p.id === viewedId) || player
        : player
      await handlePlayerMessage(room, actingPlayer, message)
      updateRoomTimers(room)
    } catch (err: any) {
      ws.send(JSON.stringify({ type: 'error', message: err.message || 'Error' }))
    }
  })

  ws.on('close', () => {
    player.connected = false
    devViews.delete(ws)
    activeConnections.delete(playerId)
    if (rooms.get(code) !== room) return
    broadcastToRoom(room, { type: 'log', message: `${player.name} disconnected.` })
    broadcastState(room)
    // Update timers (if they disconnected on their turn, or during refutation, this could update state if they disconnect,
    // though connection status change doesn't alter turn or refutation, it ensures correct timer tracking)
    updateRoomTimers(room)
  })
})

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8080
if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`)
  })
}

export { server, rooms, activeConnections, timeouts, roomTimers, clearRoomTimers }
