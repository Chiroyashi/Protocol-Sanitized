import { useState, useEffect, useRef } from 'react'
import { HACKERS, VECTORS, TARGETS, CARDS_BY_CATEGORY, CARD_BY_ID, Category, Card } from '../../src/content'
import { TARGET_ADJACENCY } from '../../src/engine'

type LedgerStatus = 'none' | 'check' | 'cross' | 'question'

export default function App() {
  const [roomCode, setRoomCode] = useState('')
  const [playerName, setPlayerName] = useState('')
  const [playerId, setPlayerId] = useState<string | null>(null)
  const [gameState, setGameState] = useState<any>(null)
  const [ws, setWs] = useState<WebSocket | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [lastShownCard, setLastShownCard] = useState<{ card: Card; refutedBy: string } | null>(null)

  // Modals
  const [showSuggest, setShowSuggest] = useState(false)
  const [showAccuse, setShowAccuse] = useState(false)

  // Draft selections
  const [draftHacker, setDraftHacker] = useState('')
  const [draftVector, setDraftVector] = useState('')
  const [draftTarget, setDraftTarget] = useState('')

  // Ledger state persisted in localStorage
  const [ledger, setLedger] = useState<Record<string, LedgerStatus>>({})

  // Active mobile tab state
  const [activeTab, setActiveTab] = useState<'grid' | 'ledger' | 'mission'>('grid')

  // Load ledger on mount/room join
  useEffect(() => {
    if (roomCode && playerId) {
      const saved = localStorage.getItem(`ledger-${roomCode}-${playerId}`)
      setLedger(saved ? JSON.parse(saved) : {})
    }
  }, [roomCode, playerId])

  const toggleLedger = (cardId: string, status: LedgerStatus) => {
    setLedger((prev) => {
      const current = prev[cardId]
      const updated = { ...prev }
      if (current === status) {
        updated[cardId] = 'none'
      } else {
        updated[cardId] = status
      }
      localStorage.setItem(`ledger-${roomCode}-${playerId}`, JSON.stringify(updated))
      return updated
    })
  }

  // Connect to WebSocket
  const connect = (code: string, pId: string) => {
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = window.location.hostname === 'localhost' ? 'localhost:8080' : window.location.host
    const socket = new WebSocket(`${wsProtocol}//${host}?room=${code}&playerId=${pId}`)

    socket.onmessage = (event) => {
      const data = JSON.parse(event.data)
      if (data.type === 'state') {
        setGameState(data.state)
        setErrorMsg(null)
      } else if (data.type === 'card-shown') {
        setLastShownCard({ card: data.shownCard, refutedBy: data.refutedBy })
      } else if (data.type === 'error') {
        setErrorMsg(data.message)
      }
    }

    socket.onclose = () => {
      setWs(null)
      setGameState(null)
    }

    setWs(socket)
  }

  // Automatic Reconnection on Refresh
  useEffect(() => {
    const savedRoom = localStorage.getItem('active-room')
    const savedPlayerId = localStorage.getItem('active-player-id')
    const savedPlayerName = localStorage.getItem('active-player-name')

    if (savedRoom && savedPlayerId && savedPlayerName) {
      setRoomCode(savedRoom)
      setPlayerId(savedPlayerId)
      setPlayerName(savedPlayerName)
      connect(savedRoom, savedPlayerId)
    }
  }, [])

  const handleCreateRoom = async () => {
    if (!playerName.trim()) return setErrorMsg('Name is required')
    try {
      const res = await fetch('/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      const data = await res.json()
      if (data.error) return setErrorMsg(data.error)

      // Join
      const joinRes = await fetch(`/rooms/${data.code}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: playerName }),
      })
      const joinData = await joinRes.json()
      if (joinData.error) return setErrorMsg(joinData.error)

      setRoomCode(data.code)
      setPlayerId(joinData.playerId)

      localStorage.setItem('active-room', data.code)
      localStorage.setItem('active-player-id', joinData.playerId)
      localStorage.setItem('active-player-name', playerName)

      connect(data.code, joinData.playerId)
    } catch {
      setErrorMsg('Failed to connect to server')
    }
  }

  const handleJoinRoom = async (codeToJoin?: string) => {
    const targetCode = (codeToJoin || roomCode).trim().toUpperCase()
    if (!targetCode) return setErrorMsg('Room code is required')
    if (!playerName.trim()) return setErrorMsg('Name is required')

    try {
      const joinRes = await fetch(`/rooms/${targetCode}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: playerName }),
      })
      const joinData = await joinRes.json()
      if (joinData.error) return setErrorMsg(joinData.error)

      setRoomCode(targetCode)
      setPlayerId(joinData.playerId)

      localStorage.setItem('active-room', targetCode)
      localStorage.setItem('active-player-id', joinData.playerId)
      localStorage.setItem('active-player-name', playerName)

      connect(targetCode, joinData.playerId)
    } catch {
      setErrorMsg('Failed to join room')
    }
  }

  const handleStartGame = () => {
    ws?.send(JSON.stringify({ type: 'start' }))
  }

  const handleMove = (targetId: string) => {
    ws?.send(JSON.stringify({ type: 'move', payload: { targetId } }))
  }

  const handleSuggest = () => {
    const currentLoc = gameState.players.find((p: any) => p.id === playerId)?.location
    if (!currentLoc) return

    ws?.send(JSON.stringify({
      type: 'suggest',
      payload: {
        guess: {
          hacker: draftHacker,
          vector: draftVector,
          target: currentLoc,
        }
      }
    }))
    setShowSuggest(false)
  }

  const handleRefute = (cardId: string) => {
    ws?.send(JSON.stringify({
      type: 'refute',
      payload: { cardId }
    }))
  }

  const handleAccuse = () => {
    ws?.send(JSON.stringify({
      type: 'accuse',
      payload: {
        guess: {
          hacker: draftHacker,
          vector: draftVector,
          target: draftTarget,
        }
      }
    }))
    setShowAccuse(false)
  }

  const handleEndTurn = () => {
    ws?.send(JSON.stringify({ type: 'endTurn' }))
  }

  const handleExitRoom = () => {
    ws?.close()
    localStorage.removeItem('active-room')
    localStorage.removeItem('active-player-id')
    localStorage.removeItem('active-player-name')
    setRoomCode('')
    setPlayerId(null)
    setGameState(null)
    setWs(null)
    setErrorMsg(null)
    setLastShownCard(null)
  }

  // Scroll game log
  const logEndRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [gameState?.log])

  // Connection View
  if (!gameState) {
    return (
      <div className="min-h-screen bg-gray-950 flex flex-col items-center justify-center p-4">
        <div className="bg-gray-900 border border-cyan-800 rounded-lg p-8 max-w-md w-full shadow-2xl shadow-cyan-950/20">
          <div className="text-center mb-6">
            <h1 className="text-3xl font-extrabold text-cyan-400 tracking-wider">PROTOCOL</h1>
            <p className="text-xs text-cyan-600 font-mono mt-1">SANITIZED // OPERATIVE INTERFACE</p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-mono text-cyan-500 mb-1">OPERATIVE NAME</label>
              <input
                type="text"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="e.g. HAL"
                maxLength={12}
                className="w-full bg-gray-950 border border-gray-800 rounded px-3 py-2 text-gray-200 focus:outline-none focus:border-cyan-500 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-4 pt-2">
              <button
                onClick={handleCreateRoom}
                className="bg-cyan-950 hover:bg-cyan-900 border border-cyan-700 text-cyan-300 rounded font-semibold py-2 text-sm transition"
              >
                CREATE ROOM
              </button>

              <div className="flex flex-col">
                <input
                  type="text"
                  value={roomCode}
                  onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                  placeholder="CODE"
                  maxLength={4}
                  className="bg-gray-950 border border-gray-800 rounded px-3 py-1 text-center text-gray-200 focus:outline-none focus:border-cyan-500 text-sm uppercase tracking-wider h-[38px] mb-2"
                />
                <button
                  onClick={() => handleJoinRoom()}
                  className="bg-emerald-950 hover:bg-emerald-900 border border-emerald-700 text-emerald-300 rounded font-semibold py-1 text-xs transition h-[30px]"
                >
                  JOIN ROOM
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="bg-rose-950/40 border border-rose-800 text-rose-400 text-xs p-3 rounded font-mono">
                {errorMsg}
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Lobby View
  if (gameState.phase === 'lobby') {
    return (
      <div className="min-h-screen bg-gray-950 flex flex-col items-center justify-center p-4">
        <div className="bg-gray-900 border border-cyan-800 rounded-lg p-8 max-w-md w-full shadow-2xl">
          <div className="text-center mb-6">
            <h2 className="text-xl font-bold text-gray-300">SECURE LOBBY</h2>
            <div className="mt-2 inline-block bg-gray-950 border border-cyan-800/40 px-4 py-2 rounded">
              <span className="text-xs font-mono text-cyan-600 block">ROOM CODE</span>
              <span className="text-2xl font-extrabold text-cyan-400 tracking-widest">{gameState.code}</span>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <h3 className="text-xs font-mono text-cyan-500 mb-2">CONNECTED OPERATIVES ({gameState.players.length}/6)</h3>
              <div className="bg-gray-950 border border-gray-800 rounded p-4 space-y-2">
                {gameState.players.map((p: any) => (
                  <div key={p.id} className="flex items-center justify-between text-sm">
                    <span className="text-gray-300 font-semibold">{p.name} {p.id === playerId && '(You)'}</span>
                    <span className={`text-xs px-2 py-0.5 rounded font-mono ${p.connected ? 'bg-emerald-950 text-emerald-400' : 'bg-rose-950 text-rose-400'}`}>
                      {p.connected ? 'ONLINE' : 'OFFLINE'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-4 pt-2">
              <button
                onClick={handleExitRoom}
                className="flex-1 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded font-semibold py-2 text-sm transition"
              >
                LEAVE
              </button>

              <button
                onClick={handleStartGame}
                disabled={gameState.players.length < 3}
                className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-800 disabled:text-gray-600 disabled:cursor-not-allowed text-white rounded font-semibold py-2 text-sm transition"
              >
                START GAME
              </button>
            </div>

            {gameState.players.length < 3 && (
              <p className="text-center text-[10px] text-gray-500 font-mono">NEED AT LEAST 3 OPERATIVES TO START</p>
            )}

            {errorMsg && (
              <div className="bg-rose-950/40 border border-rose-800 text-rose-400 text-xs p-3 rounded font-mono">
                {errorMsg}
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Active Game View (Playing or Over)
  const self = gameState.players.find((p: any) => p.id === playerId)
  const activePlayer = gameState.players[gameState.activePlayerIndex]
  const isActiveTurn = activePlayer?.id === playerId
  const isPendingRefute = gameState.pendingRefutation
  const mustRefute = isPendingRefute && isPendingRefute.refuterId === playerId
  const isAwaitingRefute = isPendingRefute && isPendingRefute.askerId === playerId

  return (
    <div className="min-h-screen bg-gray-950 text-gray-200 p-4 pb-24 lg:pb-4 font-sans">
      {/* Evidence Banner */}
      {lastShownCard && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 bg-cyan-950 border-2 border-cyan-400 p-4 rounded-lg shadow-2xl z-50 max-w-sm w-full flex flex-col items-center">
          <h4 className="text-xs font-mono text-cyan-400 mb-1">EVIDENCE ACQUIRED</h4>
          <p className="text-sm text-gray-300 text-center mb-3">
            {gameState.players.find((p: any) => p.id === lastShownCard.refutedBy)?.name} showed you:
          </p>
          <div className="bg-cyan-900/40 border border-cyan-500 text-cyan-300 px-4 py-2 rounded text-lg font-bold mb-3 tracking-wide">
            {lastShownCard.card.name}
          </div>
          <button
            onClick={() => setLastShownCard(null)}
            className="bg-cyan-500 hover:bg-cyan-400 text-gray-950 text-xs font-bold px-4 py-1.5 rounded transition"
          >
            DISMISS
          </button>
        </div>
      )}

      {/* Refute Overlay */}
      {mustRefute && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-40">
          <div className="bg-gray-900 border border-rose-500 p-6 rounded-lg max-w-md w-full shadow-2xl animate-fade-in">
            <h3 className="text-lg font-bold text-rose-400 mb-2">REFUTATION REQUIRED</h3>
            <p className="text-sm text-gray-400 mb-4">
              {gameState.players.find((p: any) => p.id === isPendingRefute.askerId)?.name} suggested:{' '}
              <span className="text-gray-200 font-semibold">
                {CARD_BY_ID.get(isPendingRefute.guess.hacker)?.name}
              </span>{' '}
              via{' '}
              <span className="text-gray-200 font-semibold">
                {CARD_BY_ID.get(isPendingRefute.guess.vector)?.name}
              </span>{' '}
              at{' '}
              <span className="text-gray-200 font-semibold">
                {CARD_BY_ID.get(isPendingRefute.guess.target)?.name}
              </span>.
            </p>
            <p className="text-xs text-gray-450 mb-4">Select one card from your hand to show them:</p>

            <div className="grid grid-cols-2 gap-3">
              {isPendingRefute.matchingCards.map((card: Card) => (
                <button
                  key={card.id}
                  onClick={() => handleRefute(card.id)}
                  className="bg-rose-950/40 hover:bg-rose-900 border border-rose-800 text-rose-300 font-bold p-3 rounded text-sm transition"
                >
                  {card.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Top Header Panel */}
      <header className="bg-gray-900 border border-gray-800 rounded-lg p-4 mb-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-cyan-600">ROOM: {gameState.code}</span>
            <span className="text-xs text-gray-650">//</span>
            <span className="text-xs font-mono text-cyan-600">TURN {gameState.turnNumber}</span>
          </div>
          <h1 className="text-xl font-bold tracking-wide mt-1">
            {gameState.phase === 'over' ? (
              <span className="text-emerald-400">MISSION COMPLETED</span>
            ) : isActiveTurn ? (
              <span className="text-cyan-400 animate-pulse">YOUR TURN // OPERATIVE {self?.name.toUpperCase()}</span>
            ) : (
              <span className="text-gray-300">OPERATIVE {activePlayer?.name.toUpperCase()}&apos;S TURN</span>
            )}
          </h1>
        </div>

        {/* Turn Status / Actions */}
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
          {gameState.phase === 'playing' ? (
            <>
              {isAwaitingRefute && (
                <div className="text-xs bg-yellow-950 text-yellow-400 border border-yellow-800 px-3 py-2 rounded font-mono animate-pulse w-full md:w-auto text-center md:text-left">
                  Awaiting Refutation Choice from {gameState.players.find((p: any) => p.id === isPendingRefute.refuterId)?.name}...
                </div>
              )}

              {!isPendingRefute && isActiveTurn && !self?.eliminated && (
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <div className="bg-cyan-950 border border-cyan-800 px-3 py-1.5 rounded font-mono text-xs text-cyan-300">
                    {self.ap} AP
                  </div>

                  <button
                    onClick={() => {
                      setDraftHacker(HACKERS[0].id)
                      setDraftVector(VECTORS[0].id)
                      setShowSuggest(true)
                    }}
                    disabled={self.location === null}
                    className="flex-1 sm:flex-initial bg-cyan-600 hover:bg-cyan-500 disabled:bg-gray-800 disabled:text-gray-650 disabled:cursor-not-allowed text-gray-950 font-bold px-3 py-1.5 rounded text-xs transition"
                    title={self.location === null ? "Move to a server node first to suggest" : "Suggest"}
                  >
                    SUGGEST
                  </button>

                  <button
                    onClick={() => {
                      setDraftHacker(HACKERS[0].id)
                      setDraftVector(VECTORS[0].id)
                      setDraftTarget(TARGETS[0].id)
                      setShowAccuse(true)
                    }}
                    className="flex-1 sm:flex-initial bg-rose-600 hover:bg-rose-500 text-white font-bold px-3 py-1.5 rounded text-xs transition"
                  >
                    ACCUSE
                  </button>

                  <button
                    onClick={handleEndTurn}
                    className="flex-1 sm:flex-initial bg-gray-800 hover:bg-gray-700 text-gray-300 font-semibold px-3 py-1.5 rounded text-xs transition"
                  >
                    PASS
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="bg-emerald-950 border border-emerald-800 px-4 py-2 rounded text-emerald-300 text-sm font-semibold flex flex-col sm:flex-row items-center gap-4 w-full sm:w-auto text-center sm:text-left">
              <span>Sealed Envelope: {gameState.envelope && `${CARD_BY_ID.get(gameState.envelope.hacker)?.name} // ${CARD_BY_ID.get(gameState.envelope.vector)?.name} // ${CARD_BY_ID.get(gameState.envelope.target)?.name}`}</span>
              <button
                onClick={handleExitRoom}
                className="bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1 rounded transition w-full sm:w-auto"
              >
                LEAVE ROOM
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Dashboard Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">

        {/* Column 1: Board & Location details */}
        <div className={`space-y-4 ${activeTab === 'grid' ? 'block' : 'hidden lg:block'}`}>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4 flex flex-col items-center">
            <h2 className="text-sm font-bold text-cyan-400 mb-4 uppercase tracking-wider w-full">Network Grid</h2>

            {/* SVG Interactive Board */}
            <svg width="280" height="280" viewBox="0 0 300 300" className="bg-gray-950 rounded border border-gray-900">
              {/* Connection Lines */}
              {[[0,1], [1,2], [2,3], [3,4], [4,0]].map(([i, j]) => {
                const n1 = NODES[i]
                const n2 = NODES[j]
                return (
                  <line
                    key={`${i}-${j}`}
                    x1={n1.x}
                    y1={n1.y}
                    x2={n2.x}
                    y2={n2.y}
                    stroke="#1f2937"
                    strokeWidth="3"
                  />
                )
              })}

              {/* Node Groups */}
              {NODES.map((node) => {
                const playersAtNode = gameState.players.filter((p: any) => p.location === node.id)
                const isAdjacent = self?.location === null || (self?.location && TARGET_ADJACENCY[self.location]?.includes(node.id))
                const canMoveTo = !isPendingRefute && isActiveTurn && self && !self.eliminated && isAdjacent && self.ap > 0 && self.location !== node.id

                return (
                  <g
                    key={node.id}
                    onClick={() => canMoveTo && handleMove(node.id)}
                    className={`group ${canMoveTo ? 'cursor-pointer' : ''}`}
                  >
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r="26"
                      fill={self?.location === node.id ? '#1e293b' : '#030712'}
                      stroke={
                        self?.location === node.id
                          ? '#10b981' // Active operative green
                          : canMoveTo
                          ? '#06b6d4' // Move option cyan
                          : '#1f2937'
                      }
                      strokeWidth={self?.location === node.id || canMoveTo ? '3' : '2'}
                      className="transition-colors duration-200 group-hover:stroke-cyan-500"
                    />
                    <text
                      x={node.x}
                      y={node.y - 32}
                      textAnchor="middle"
                      fill="#9ca3af"
                      fontSize="9"
                      fontWeight="bold"
                      className="select-none"
                    >
                      {node.name}
                    </text>

                    {/* Render small player dots */}
                    {playersAtNode.map((p: any, idx: number) => {
                      const xOffset = (idx - (playersAtNode.length - 1) / 2) * 16
                      return (
                        <g key={p.id} transform={`translate(${node.x + xOffset}, ${node.y})`}>
                          <circle r="7" fill={p.id === playerId ? '#047857' : '#1e40af'} />
                          <text
                            textAnchor="middle"
                            y="2.5"
                            fill="#f3f4f6"
                            fontSize="8"
                            fontWeight="bold"
                            className="select-none"
                          >
                            {p.name[0].toUpperCase()}
                          </text>
                          <title>{p.name}</title>
                        </g>
                      )
                    })}
                  </g>
                )
              })}
            </svg>

            <div className="mt-4 text-xs font-mono text-gray-405 w-full space-y-1 bg-gray-950 p-3 border border-gray-800 rounded">
              <div>CURRENT NODE: <span className="text-cyan-400 font-bold">{self?.location ? CARD_BY_ID.get(self.location)?.name : 'OFF-GRID'}</span></div>
              {gameState.phase === 'playing' && (
                <div>STATUS: {self?.eliminated ? (
                  <span className="text-rose-500 font-bold">ELIMINATED</span>
                ) : isActiveTurn ? (
                  <span className="text-cyan-400 font-bold">ACTIVE ({self?.ap} AP)</span>
                ) : (
                  <span>STANDBY</span>
                )}</div>
              )}
            </div>
          </div>
        </div>

        {/* Column 2: Digital Deduction Ledger */}
        <div className={activeTab === 'ledger' ? 'block' : 'hidden lg:block'}>
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4 h-[440px] flex flex-col">
            <h2 className="text-sm font-bold text-cyan-400 mb-2 uppercase tracking-wider">Deduction Ledger</h2>
            <div className="flex-1 overflow-y-auto pr-1 space-y-3">
              {['hacker', 'vector', 'target'].map((cat) => (
                <div key={cat} className="space-y-1">
                  <h4 className="text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-800 pb-0.5 mt-2">
                    {cat}s
                  </h4>
                  {CARDS_BY_CATEGORY[cat as Category].map((card) => {
                    const status = ledger[card.id] || 'none'
                    const isHeld = self?.hand.some((c: Card) => c.id === card.id)
                    return (
                      <div key={card.id} className="flex items-center justify-between py-1 text-xs">
                        <span className={`font-medium ${isHeld ? 'text-emerald-400 font-bold' : status === 'cross' ? 'line-through text-gray-600' : 'text-gray-300'}`}>
                          {card.name} {isHeld && ' (Hand)'}
                        </span>

                        <div className="flex space-x-1">
                          <button
                            onClick={() => toggleLedger(card.id, 'check')}
                            disabled={isHeld}
                            className={`w-5 h-5 text-[10px] border rounded transition-colors ${
                              status === 'check'
                                ? 'bg-emerald-950 border-emerald-500 text-emerald-400 font-bold'
                                : 'border-gray-800 text-gray-500 hover:border-gray-700 disabled:opacity-30'
                            }`}
                            title="Mark as Envelope Answer"
                          >
                            ✓
                          </button>
                          <button
                            onClick={() => toggleLedger(card.id, 'cross')}
                            disabled={isHeld}
                            className={`w-5 h-5 text-[10px] border rounded transition-colors ${
                              status === 'cross'
                                ? 'bg-rose-950 border-rose-500 text-rose-400 font-bold'
                                : 'border-gray-800 text-gray-500 hover:border-gray-700 disabled:opacity-30'
                            }`}
                            title="Mark as Held (Not Answer)"
                          >
                            ✗
                          </button>
                          <button
                            onClick={() => toggleLedger(card.id, 'question')}
                            disabled={isHeld}
                            className={`w-5 h-5 text-[10px] border rounded transition-colors ${
                              status === 'question'
                                ? 'bg-sky-950 border-sky-500 text-sky-400 font-bold'
                                : 'border-gray-800 text-gray-500 hover:border-gray-700 disabled:opacity-30'
                            }`}
                            title="Mark as Suspicious"
                          >
                            ?
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Column 3: Hand, Players list & Logs */}
        <div className={`space-y-4 ${activeTab === 'mission' ? 'block' : 'hidden lg:block'}`}>
          {/* Card Hand */}
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <h2 className="text-sm font-bold text-cyan-400 mb-3 uppercase tracking-wider">Your Hand ({self?.hand.length})</h2>
            <div className="grid grid-cols-2 gap-2">
              {self?.hand.map((card: Card) => {
                let color = 'border-purple-500/20 text-purple-400 bg-purple-950/10'
                if (card.category === 'vector') color = 'border-blue-500/20 text-blue-400 bg-blue-950/10'
                if (card.category === 'target') color = 'border-emerald-500/20 text-emerald-400 bg-emerald-950/10'

                return (
                  <div key={card.id} className={`border rounded p-2 text-center text-xs font-semibold ${color}`}>
                    <div>{card.name}</div>
                    <div className="text-[8px] opacity-60 uppercase mt-0.5">{card.category}</div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Connected Operatives list */}
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <h2 className="text-sm font-bold text-cyan-400 mb-2 uppercase tracking-wider">Operatives</h2>
            <div className="space-y-2 max-h-32 overflow-y-auto pr-1">
              {gameState.players.map((p: any) => (
                <div key={p.id} className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className={`w-1.5 h-1.5 rounded-full ${p.connected ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                    <span className={`font-semibold ${p.id === playerId ? 'text-cyan-400' : 'text-gray-300'}`}>
                      {p.name} {p.id === playerId && '(You)'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[10px]">
                    {p.eliminated ? (
                      <span className="text-rose-500">ELIMINATED</span>
                    ) : (
                      <>
                        <span className="text-gray-500">{p.handSize} cards</span>
                        <span className="text-gray-650">//</span>
                        <span className="text-cyan-500">{p.ap} AP</span>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Game Log panel */}
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <h2 className="text-sm font-bold text-cyan-400 mb-2 uppercase tracking-wider">Activity Log</h2>
            <div className="bg-gray-950 border border-gray-800 rounded p-3 h-44 overflow-y-auto font-mono text-[10px] space-y-1.5">
              {gameState.log.map((logMsg: string, i: number) => (
                <div key={i} className="text-gray-300 leading-relaxed">
                  <span className="text-cyan-600">&gt; </span>
                  {logMsg}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        </div>
      </div>

      {/* Suggest Modal */}
      {showSuggest && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-40">
          <div className="bg-gray-900 border border-cyan-800 p-6 rounded-lg max-w-sm w-full shadow-2xl animate-fade-in">
            <h3 className="text-lg font-bold text-cyan-400 mb-1 uppercase tracking-wide">Submit Suggestion</h3>
            <p className="text-xs text-gray-500 mb-4">Suggest the current location node: {CARD_BY_ID.get(self?.location)?.name}</p>

            <div className="space-y-4 mb-6">
              <div>
                <label className="block text-xs font-mono text-cyan-500 mb-1">HACKER</label>
                <select
                  value={draftHacker}
                  onChange={(e) => setDraftHacker(e.target.value)}
                  className="w-full bg-gray-950 border border-gray-800 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-cyan-500"
                >
                  {HACKERS.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-xs font-mono text-cyan-500 mb-1">ATTACK VECTOR</label>
                <select
                  value={draftVector}
                  onChange={(e) => setDraftVector(e.target.value)}
                  className="w-full bg-gray-950 border border-gray-800 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-cyan-500"
                >
                  {VECTORS.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              </div>
            </div>

            <div className="flex gap-4">
              <button
                onClick={() => setShowSuggest(false)}
                className="flex-1 bg-gray-800 hover:bg-gray-700 text-gray-300 font-semibold py-2 rounded text-xs transition"
              >
                CANCEL
              </button>
              <button
                onClick={handleSuggest}
                className="flex-1 bg-cyan-600 hover:bg-cyan-500 text-gray-950 font-bold py-2 rounded text-xs transition"
              >
                SUBMIT
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Accuse Modal */}
      {showAccuse && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-40 animate-fade-in">
          <div className="bg-gray-900 border border-rose-800 p-6 rounded-lg max-w-sm w-full shadow-2xl">
            <h3 className="text-lg font-bold text-rose-500 mb-1 uppercase tracking-wide">Declare Accusation</h3>
            <p className="text-xs text-rose-450 mb-4 font-semibold uppercase tracking-wider">
              ⚠️ Warning: Incorrect accusation eliminates you!
            </p>

            <div className="space-y-4 mb-6">
              <div>
                <label className="block text-xs font-mono text-rose-400 mb-1">HACKER</label>
                <select
                  value={draftHacker}
                  onChange={(e) => setDraftHacker(e.target.value)}
                  className="w-full bg-gray-950 border border-gray-800 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-rose-500"
                >
                  {HACKERS.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-xs font-mono text-rose-400 mb-1">ATTACK VECTOR</label>
                <select
                  value={draftVector}
                  onChange={(e) => setDraftVector(e.target.value)}
                  className="w-full bg-gray-950 border border-gray-800 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-rose-500"
                >
                  {VECTORS.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-xs font-mono text-rose-400 mb-1">TARGET SERVER</label>
                <select
                  value={draftTarget}
                  onChange={(e) => setDraftTarget(e.target.value)}
                  className="w-full bg-gray-950 border border-gray-800 rounded px-2 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-rose-500"
                >
                  {TARGETS.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
            </div>

            <div className="flex gap-4">
              <button
                onClick={() => setShowAccuse(false)}
                className="flex-1 bg-gray-800 hover:bg-gray-700 text-gray-300 font-semibold py-2 rounded text-xs transition"
              >
                CANCEL
              </button>
              <button
                onClick={handleAccuse}
                className="flex-1 bg-rose-600 hover:bg-rose-500 text-white font-bold py-2 rounded text-xs transition"
              >
                ACCUSE
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Navigation for Mobile */}
      <div className="fixed bottom-0 left-0 right-0 bg-gray-900 border-t border-gray-800 lg:hidden z-30">
        <div className="grid grid-cols-3 h-16">
          <button
            onClick={() => setActiveTab('grid')}
            className={`flex flex-col items-center justify-center text-xs font-mono tracking-wider ${
              activeTab === 'grid' ? 'text-cyan-400 font-bold bg-cyan-950/20' : 'text-gray-400'
            }`}
          >
            <span className="text-lg mb-0.5">🌐</span>
            <span>GRID</span>
          </button>
          <button
            onClick={() => setActiveTab('ledger')}
            className={`flex flex-col items-center justify-center text-xs font-mono tracking-wider ${
              activeTab === 'ledger' ? 'text-cyan-400 font-bold bg-cyan-950/20' : 'text-gray-400'
            }`}
          >
            <span className="text-lg mb-0.5">📋</span>
            <span>LEDGER</span>
          </button>
          <button
            onClick={() => setActiveTab('mission')}
            className={`flex flex-col items-center justify-center text-xs font-mono tracking-wider ${
              activeTab === 'mission' ? 'text-cyan-400 font-bold bg-cyan-950/20' : 'text-gray-400'
            }`}
          >
            <span className="text-lg mb-0.5">🕵️</span>
            <span>MISSION</span>
          </button>
        </div>
      </div>
    </div>
  )
}

const NODES = [
  { id: 'target-core-db', name: 'Core DB', x: 150, y: 50 },
  { id: 'target-backup-vault', name: 'Backup Vault', x: 245, y: 120 },
  { id: 'target-cloud-node', name: 'Cloud Node', x: 210, y: 230 },
  { id: 'target-sec-terminal', name: 'Sec Terminal', x: 90, y: 230 },
  { id: 'target-gateway', name: 'Gateway', x: 55, y: 120 },
]
