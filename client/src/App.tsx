import { useState, useEffect, useRef, Fragment, useMemo } from 'react'
import { SUSPECTS, WEAPONS, ROOMS, CARDS_BY_CATEGORY, CARD_BY_ID, CARDS, Category, Card } from '../../src/content'
import { DEFAULT_ROOM_ADJACENCY, DoorEdge } from '../../src/engine'

type LedgerStatus = 'none' | 'check' | 'cross' | 'question'
type CardStatus = 'none' | 'cross' | 'check'

export default function App() {
  const [roomCode, setRoomCode] = useState('')
  const [playerName, setPlayerName] = useState('')
  const [playerId, setPlayerId] = useState<string | null>(null)
  const [gameState, setGameState] = useState<any>(null)
  const [ws, setWs] = useState<WebSocket | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [shownCards, setShownCards] = useState<Record<string, string>>({})
  const [activeLedgerPage, setActiveLedgerPage] = useState(0)
  const ledgerScrollRef = useRef<HTMLDivElement>(null)

  // Modals & Map Focus
  const [isMapZoomed, setIsMapZoomed] = useState(false)
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null)
  const [focusedRoomId, setFocusedRoomId] = useState<string | null>(null)
  const [showAccuse, setShowAccuse] = useState(false)

  // Draft selections
  const [draftSuspect, setDraftSuspect] = useState('')
  const [draftWeapon, setDraftWeapon] = useState('')
  const [draftRoom, setDraftRoom] = useState('')

  // Ledger state persisted in localStorage
  const [ledger, setLedger] = useState<Record<string, LedgerStatus>>({})
  const [cardMarks, setCardMarks] = useState<Record<string, CardStatus>>({})

  // Active mobile tab state
  const [activeTab, setActiveTab] = useState<'grid' | 'ledger' | 'mission'>('grid')
  const tabs: Array<'grid' | 'ledger' | 'mission'> = ['grid', 'ledger', 'mission']

  // Developer mode
  const DEV_MODE_KEY = 'protocol-dev-mode'
  const DEV_TOKEN_KEY = 'protocol-dev-token'
  const [devMode, setDevMode] = useState(
    () => localStorage.getItem(DEV_MODE_KEY) === 'true' && !!localStorage.getItem(DEV_TOKEN_KEY),
  )
  const [devToken, setDevToken] = useState(() => localStorage.getItem(DEV_TOKEN_KEY) || '')
  const [devMenuOpen, setDevMenuOpen] = useState(false)
  const [devIntel, setDevIntel] = useState<any>(null)
  const [devActingAs, setDevActingAs] = useState<string | null>(null)
  const [devUnlockOpen, setDevUnlockOpen] = useState(false)
  const [devPassword, setDevPassword] = useState('')
  const titleClicks = useRef<number[]>([])
  const viewPlayerId = devActingAs || playerId

  const clearDevSession = () => {
    localStorage.removeItem(DEV_MODE_KEY)
    localStorage.removeItem(DEV_TOKEN_KEY)
    setDevMode(false)
    setDevToken('')
    setDevMenuOpen(false)
    setDevIntel(null)
    setDevActingAs(null)
  }

  const sendDev = (action: string, payload: Record<string, unknown> = {}) => {
    if (!ws || !devToken) {
      setErrorMsg('Buka room diagnostic dulu untuk memakai alat dev.')
      return
    }
    ws.send(JSON.stringify({ type: 'dev', token: devToken, action, payload }))
  }

  // Swipe gesture handling for mobile
  const touchStartX = useRef<number | null>(null)
  const touchStartY = useRef<number | null>(null)

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX
    touchStartY.current = e.touches[0].clientY
  }

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return
    const diffX = e.changedTouches[0].clientX - touchStartX.current
    const diffY = e.changedTouches[0].clientY - touchStartY.current

    // Detect significant horizontal swipe (> 50px) and ensure horizontal movement dominates vertical
    if (Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY) * 1.5) {
      const currentIndex = tabs.indexOf(activeTab)
      if (diffX < 0 && currentIndex < tabs.length - 1) {
        // Swiped left -> next tab
        setActiveTab(tabs[currentIndex + 1])
      } else if (diffX > 0 && currentIndex > 0) {
        // Swiped right -> prev tab
        setActiveTab(tabs[currentIndex - 1])
      }
    }
    touchStartX.current = null
    touchStartY.current = null
  }

  // Load ledger on mount/room join
  useEffect(() => {
    if (roomCode && viewPlayerId) {
      const saved = localStorage.getItem(`ledger-${roomCode}-${viewPlayerId}`)
      setLedger(saved ? JSON.parse(saved) : {})
      const savedCardMarks = localStorage.getItem(`card-marks-${roomCode}-${viewPlayerId}`)
      setCardMarks(savedCardMarks ? JSON.parse(savedCardMarks) : {})
    }
  }, [roomCode, viewPlayerId])

  // Auto-cross cards held in own hand when game starts/loads
  useEffect(() => {
    if (!gameState || gameState.phase === 'lobby' || !viewPlayerId || !roomCode) return
    const me = gameState.players?.find((p: any) => p.id === viewPlayerId)
    if (!me?.hand || me.hand.length === 0) return

    setCardMarks((prev) => {
      let changed = false
      const updated = { ...prev }
      for (const card of me.hand) {
        if (!updated[card.id]) {
          updated[card.id] = 'cross'
          changed = true
        }
      }
      if (changed) {
        localStorage.setItem(`card-marks-${roomCode}-${viewPlayerId}`, JSON.stringify(updated))
        return updated
      }
      return prev
    })
  }, [gameState?.phase, viewPlayerId, roomCode])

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
        setShownCards((prev) => {
          const updated = { ...prev, [data.shownCard.id]: data.refutedBy }
          localStorage.setItem(`shown-cards-${code}-${pId}`, JSON.stringify(updated))
          return updated
        })
      } else if (data.type === 'dev-intel') {
        setDevIntel(data.intel)
      } else if (data.type === 'dev-exited') {
        clearDevSession()
      } else if (data.type === 'error') {
        if (/dev token|dev room|dev tools/i.test(data.message)) clearDevSession()
        setErrorMsg(data.message)
      } else if (data.type === 'dissolved') {
        socket.close()
        localStorage.removeItem('active-room')
        localStorage.removeItem('active-player-id')
        localStorage.removeItem('active-player-name')
        if (code && pId) {
          localStorage.removeItem(`shown-cards-${code}-${pId}`)
          localStorage.removeItem(`ledger-${code}-${pId}`)
          localStorage.removeItem(`card-marks-${code}-${pId}`)
        }
        setRoomCode('')
        setPlayerId(null)
        setGameState(null)
        setWs(null)
        setShownCards({})
        setLedger({})
        setCardMarks({})
        setFocusedRoomId(null)
        clearDevSession()
        setErrorMsg(data.message || 'Room was dissolved by the host.')
      }
    }

    socket.onclose = () => {
      setWs(null)
      setGameState(null)
      setFocusedRoomId(null)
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
      if (devMode) setDevActingAs(savedPlayerId)
      connect(savedRoom, savedPlayerId)
    }
  }, [])

  const handleCreateRoom = async () => {
    if (!playerName.trim()) return setErrorMsg('Name is required')
    try {
      if (devMode) {
        const res = await fetch('/dev/room', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devToken}` },
          body: JSON.stringify({ name: playerName.trim() }),
        })
        const data = await res.json()
        if (res.status === 401) {
          clearDevSession()
          return setErrorMsg('Sesi dev berakhir. Buka lagi dengan password.')
        }
        if (data.error) return setErrorMsg(data.error)

        setRoomCode(data.code)
        setPlayerId(data.playerId)
        setDevActingAs(data.playerId)
        localStorage.setItem('active-room', data.code)
        localStorage.setItem('active-player-id', data.playerId)
        localStorage.setItem('active-player-name', playerName)
        connect(data.code, data.playerId)
        return
      }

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

  const handleTitleClick = () => {
    const now = Date.now()
    titleClicks.current = [...titleClicks.current.filter((t) => now - t < 600), now]
    if (titleClicks.current.length >= 3) {
      titleClicks.current = []
      setDevUnlockOpen(true)
    }
  }

  const handleDevUnlock = async () => {
    try {
      const res = await fetch('/dev/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: devPassword }),
      })
      const data = await res.json()
      if (!res.ok) return setErrorMsg(data.error || 'Gagal membuka mode dev')
      localStorage.setItem(DEV_TOKEN_KEY, data.token)
      localStorage.setItem(DEV_MODE_KEY, 'true')
      setDevToken(data.token)
      setDevMode(true)
      setDevUnlockOpen(false)
      setDevPassword('')
      setErrorMsg(null)
    } catch {
      setErrorMsg('Tidak bisa menghubungi server')
    }
  }

  const handleStartGame = () => {
    ws?.send(JSON.stringify({ type: 'start' }))
  }

  const handleMove = (targetId: string) => {
    ws?.send(JSON.stringify({ type: 'move', payload: { targetId } }))
  }

  const getInitials = (name?: string): string => {
    if (!name) return '?'
    const clean = name.trim().toUpperCase()
    if (clean.length === 0) return '?'
    if (clean.length === 1) return clean
    return clean.slice(0, 2)
  }

  const handleRoomClick = (roomId: string) => {
    if (!gameState || gameState.phase !== 'playing') return
    if (!isActiveTurn) {
      setErrorMsg("It's not your turn.")
      return
    }
    if (isPendingRefute) {
      setErrorMsg("Cannot suggest while refutation is pending.")
      return
    }
    if (self?.eliminated) {
      setErrorMsg("You have been eliminated.")
      return
    }

    const activeAdjacency = gameState?.adjacency || DEFAULT_ROOM_ADJACENCY
    const isAdjacent = self?.location === null || (self?.location && activeAdjacency[self.location]?.includes(roomId))
    if (!isAdjacent) {
      setErrorMsg("That room is not connected by a doorway from your current location.")
      return
    }

    // Two-tap mechanism:
    // Tap 1: Select and highlight this room while muting others
    if (selectedRoomId !== roomId) {
      setSelectedRoomId(roomId)
      setErrorMsg(null)
      return
    }

    // Tap 2: User tapped the already-selected room -> Confirm move + placement of token, then exit zoom
    if (self?.location !== roomId && self?.ap <= 0) {
      setErrorMsg("No action points (AP) remaining this turn to move.")
      return
    }

    setErrorMsg(null)
    if (self?.location !== roomId) {
      handleMove(roomId)
    }
    setDraftSuspect(SUSPECTS[0].id)
    setDraftWeapon(WEAPONS[0].id)
    setFocusedRoomId(roomId)
    setSelectedRoomId(null)
    setIsMapZoomed(false)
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
          suspect: draftSuspect,
          weapon: draftWeapon,
          room: draftRoom,
        }
      }
    }))
    setShowAccuse(false)
  }

  const handleDissolveRoom = () => {
    ws?.send(JSON.stringify({ type: 'dissolve' }))
  }

  const handleExitRoom = () => {
    clearDevSession()
    if (gameState && playerId === gameState.hostId) {
      ws?.send(JSON.stringify({ type: 'dissolve' }))
    }
    ws?.close()
    localStorage.removeItem('active-room')
    localStorage.removeItem('active-player-id')
    localStorage.removeItem('active-player-name')
    if (roomCode) {
      for (const id of new Set([playerId, viewPlayerId].filter(Boolean))) {
        localStorage.removeItem(`shown-cards-${roomCode}-${id}`)
        localStorage.removeItem(`ledger-${roomCode}-${id}`)
        localStorage.removeItem(`card-marks-${roomCode}-${id}`)
      }
    }
    setRoomCode('')
    setPlayerId(null)
    setGameState(null)
    setWs(null)
    setErrorMsg(null)
    setShownCards({})
    setLedger({})
    setCardMarks({})
    setFocusedRoomId(null)
  }

  // Scroll game log
  const logEndRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [gameState?.log])

  const otherPlayers = useMemo(() => {
    if (!gameState || !viewPlayerId) return []
    return gameState.players.filter((p: any) => p.id !== viewPlayerId)
  }, [gameState, viewPlayerId])

  const solvedHas: any = useMemo(() => {
    if (!gameState || !viewPlayerId || gameState.phase === 'lobby') return {}
    const self = gameState.players.find((p: any) => p.id === viewPlayerId)
    if (!self) return {}
    return solveLedger(gameState.players, gameState.history || [], viewPlayerId, self.hand || [], shownCards)
  }, [gameState, viewPlayerId, shownCards])

  const toggleCardMark = (cardId: string) => {
    // If the card is in player's own hand, it is permanently crossed out and locked
    const isHeldByMe = self?.hand?.some((c: Card) => c.id === cardId)
    if (isHeldByMe) return

    const nextMap: Record<CardStatus, CardStatus> = {
      none: 'cross',
      cross: 'check',
      check: 'none',
    }
    const current = cardMarks[cardId] || 'none'
    const next = nextMap[current]
    setCardMarks((prev) => {
      const updated = { ...prev, [cardId]: next }
      localStorage.setItem(`card-marks-${roomCode}-${viewPlayerId}`, JSON.stringify(updated))
      return updated
    })
  }

  const renderLedgerCell = (pId: string, cardId: string) => {
    const autoVal = solvedHas[pId]?.[cardId]
    const cellKey = `${pId}-${cardId}`
    const manualVal = ledger[cellKey] || 'none'

    const handleCellClick = () => {
      if (autoVal !== null) return

      const nextMap: Record<LedgerStatus, LedgerStatus> = {
        'none': 'cross',
        'cross': 'check',
        'check': 'question',
        'question': 'none'
      }
      const next = nextMap[manualVal]
      setLedger((prev) => {
        const updated = { ...prev, [cellKey]: next }
        localStorage.setItem(`ledger-${roomCode}-${viewPlayerId}`, JSON.stringify(updated))
        return updated
      })
    }

    if (autoVal === true) {
      return <div className="cell" data-s="auto-yes" title="Automated Deduction: Holds Card">✓</div>
    }

    if (autoVal === false) {
      return <div className="cell" data-s="auto-no" title="Automated Deduction: Does Not Hold">✗</div>
    }

    const dataS = manualVal === 'cross' ? 'cross' : manualVal === 'check' ? 'check' : manualVal === 'question' ? 'q' : ''
    const symbol = manualVal === 'cross' ? '✗' : manualVal === 'check' ? '✓' : manualVal === 'question' ? '?' : '·'

    return (
      <button type="button" className="cell" data-s={dataS} onClick={handleCellClick} title="Click to toggle: Normal -> Strike -> Check -> Question">
        {symbol}
      </button>
    )
  }

  const devCardName = (id?: string) => (id ? CARD_BY_ID.get(id)?.name || id : '—')
  const devUI = (
    <>
      {devUnlockOpen && (
        <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) setDevUnlockOpen(false) }}>
          <div className="modal dev-modal">
            <h3>Akses Developer</h3>
            <p>Masukkan password developer untuk membuka alat diagnostik.</p>
            <input
              className="in"
              type="password"
              value={devPassword}
              onChange={(e) => setDevPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleDevUnlock() }}
              aria-label="Password developer"
              autoFocus
            />
            <div className="theory-actions">
              <button className="btn-cancel" onClick={() => setDevUnlockOpen(false)}>Cancel</button>
              <button className="btn-submit" onClick={handleDevUnlock}>Unlock</button>
            </div>
          </div>
        </div>
      )}

      {devMode && (
        <>
          <button className="dev-badge" title="Developer mode" onClick={() => setDevMenuOpen((open) => !open)}>dev.</button>
          {devMenuOpen && (
            <div className="dev-menu">
              <div className="dev-menu-head">
                <b>Developer Console</b>
                <button onClick={() => setDevMenuOpen(false)}>✕</button>
              </div>
              {gameState ? (
                <>
                  <div className="dev-menu-title">SLOT / TAKEOVER · {gameState.players.find((p: any) => p.id === (devActingAs || playerId))?.name || '?'}</div>
                  <div className="dev-slots">
                    {gameState.players.map((p: any) => (
                      <button
                        key={p.id}
                        className={(devActingAs || playerId) === p.id ? "active" : ""}
                        onClick={() => {
                          setDevActingAs(p.id)
                          sendDev('slot', { playerId: p.id })
                        }}
                      >
                        {p.name.toUpperCase()}{p.id === gameState.hostId ? ' · HOST' : ''}
                      </button>
                    ))}
                  </div>
                  <div className="dev-menu-title">CONTROL</div>
                  <div className="dev-actions">
                    <button onClick={() => sendDev('intel')}>Reveal Intel</button>
                    <button onClick={() => sendDev('control', { control: 'set-turn', playerId: devActingAs || playerId })}>Set Turn</button>
                    <button onClick={() => sendDev('control', { control: 'set-ap', playerId: devActingAs || playerId, value: 3 })}>AP = 3</button>
                    <button onClick={() => sendDev('control', { control: 'resolve-refute' })}>Skip Pending</button>
                    <button className="out" onClick={() => { sendDev('exit'); clearDevSession() }}>Out</button>
                  </div>
                  {devIntel && (
                    <div className="dev-intel">
                      <div className="dev-menu-title">ENVELOPE</div>
                      <div className="dev-intel-line">
                        {devCardName(devIntel.envelope?.suspect)} / {devCardName(devIntel.envelope?.weapon)} / {devCardName(devIntel.envelope?.room)}
                      </div>
                      <div className="dev-menu-title">ALL HANDS</div>
                      {devIntel.players.map((p: any) => (
                        <div key={p.id} className="dev-intel-line"><b>{p.name.toUpperCase()}</b> · {p.hand.map((c: Card) => c.name).join(', ') || '—'}</div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="dev-menu-empty">Buka Room Diagnostic dari layar utama untuk mengisi 6 slot otomatis.</p>
              )}
            </div>
          )}
        </>
      )}
    </>
  )

  if (!gameState) {
    return (
      <div className="app-root">
        {devUI}
        <div className="screen-wrap">
          <div className="atelier-card">
            <div className="atelier-hero">
              <div>
                <div className="kicker">Private Deduction Atelier</div>
                <h2 className="dev-trigger" onClick={handleTitleClick}>Protocol</h2>
                <p>Berkas investigasi bergaya espresso-brass dengan tipografi editorial, kartu gading, dan alur deduksi presisi.</p>
              </div>
              <div className="metrics">
                <div className="metric"><b>09</b><span>Rooms</span></div>
                <div className="metric"><b>3 AP</b><span>Per Turn</span></div>
                <div className="metric"><b>06</b><span>Operatives</span></div>
              </div>
            </div>
            <div className="atelier-form">
              <div className="medallion"><i>PRT</i></div>
              <div className="field">
                <label>Operative Name</label>
                <input className="in" type="text" value={playerName} onChange={(e) => setPlayerName(e.target.value)} placeholder="HAL" maxLength={12} />
              </div>
              <button className="btn-lux" onClick={handleCreateRoom}><span>{devMode ? 'Buka Room Diagnostic · 6 Operatif' : 'Create Private Room'}</span><span>→</span></button>
              <div className="join-row">
                <div className="code-wrap">
                  <input
                    className="code-in"
                    type="text"
                    value={roomCode}
                    onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                    placeholder="CODE"
                    maxLength={4}
                  />
                  <button
                    className="paste-btn"
                    onClick={async () => {
                      try {
                        const text = await navigator.clipboard.readText()
                        setRoomCode(text.toUpperCase().slice(0, 4))
                      } catch {
                        setErrorMsg("Failed to paste clipboard content")
                      }
                    }}
                  >
                    PASTE
                  </button>
                </div>
                <button className="btn-brass" onClick={() => handleJoinRoom()}>Join</button>
              </div>
              {errorMsg && <div className="err">{errorMsg}</div>}
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (gameState.phase === 'lobby') {
    return (
      <div className="app-root">
        {devUI}
        <div className="screen-wrap">
          <div className="atelier-card">
            <div className="atelier-hero">
              <div>
                <div className="kicker">Classified Briefing</div>
                <h2>Dossier {gameState.code}</h2>
                <p>Seluruh operatif berkumpul sebelum segel arsip dibuka. Host dapat memulai sesi kapan saja.</p>
              </div>
              <div className="code-plate">
                <div><div className="kicker">Room Code</div><strong>{gameState.code}</strong></div>
                <button className="chip" onClick={() => navigator.clipboard.writeText(gameState.code)}>Copy</button>
              </div>
            </div>
            <div className="atelier-form">
              <div className="medallion"><i>{gameState.code}</i></div>
              <div className="field"><label>Connected Operatives ({gameState.players.length}/6)</label></div>
              <div className="roster">
                {gameState.players.map((p: any) => (
                  <div key={p.id} className="roster-row">
                    <span>{p.name}{p.id === viewPlayerId ? " (You)" : ""}{p.id === gameState.hostId ? " (Host)" : ""}</span>
                    <span className={`pill-s ${p.connected ? "on" : "off"}`}>{p.connected ? "ONLINE" : "OFFLINE"}</span>
                  </div>
                ))}
              </div>
              {playerId === gameState.hostId ? (
                <>
                  <button className="btn-lux" onClick={handleStartGame} disabled={gameState.players.length < 3}><span>Begin Investigation</span><span>→</span></button>
                  <button className="btn-danger-outline" onClick={handleDissolveRoom}>Dissolve Room</button>
                  {gameState.players.length < 3 && <div className="wait">Need at least 3 operatives to deploy</div>}
                </>
              ) : (
                <>
                  <button className="btn-lux" onClick={handleExitRoom}><span>Leave Dossier</span><span>→</span></button>
                  <div className="wait">Waiting for directive</div>
                </>
              )}
              {errorMsg && <div className="err">{errorMsg}</div>}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const self = gameState.players.find((p: any) => p.id === viewPlayerId)
  const activePlayer = gameState.players[gameState.activePlayerIndex]
  const isActiveTurn = activePlayer?.id === viewPlayerId
  const isPendingRefute = gameState.pendingRefutation
  const mustRefute = isPendingRefute && isPendingRefute.refuterId === viewPlayerId
  const isAwaitingRefute = isPendingRefute && isPendingRefute.askerId === viewPlayerId

  const renderMap = () => (
    <div className="map-grid">
      {NODES.map((node) => {
        const playersAtNode = gameState.players.filter((p: any) => p.location === node.id)
        const activeAdjacency = gameState.adjacency || DEFAULT_ROOM_ADJACENCY
        const isAdjacent = self?.location === null || (self?.location && activeAdjacency[self.location]?.includes(node.id))
        const canMoveTo = !isPendingRefute && isActiveTurn && self && !self.eliminated && isAdjacent && self.ap > 0 && self.location !== node.id
        const roomConfig = ROOM_CONFIGS[node.id] || { className: "r-study", label: node.name, defaultDoors: ["top"] as Array<"top" | "bottom" | "left" | "right"> }
        let activeDoors: Array<"top" | "bottom" | "left" | "right"> = []
        if (gameState.doors && Array.isArray(gameState.doors)) {
          for (const d of gameState.doors as DoorEdge[]) {
            if (d.from === node.id) activeDoors.push(d.wallFrom)
            if (d.to === node.id) activeDoors.push(d.wallTo)
          }
        } else {
          activeDoors = roomConfig.defaultDoors
        }
        const isSelected = selectedRoomId === node.id
        const isMuted = selectedRoomId !== null && !isSelected
        return (
          <div
            key={node.id}
            className={`room ${roomConfig.className} ${isSelected ? "selected" : ""} ${isMuted ? "muted" : ""} ${canMoveTo && !selectedRoomId ? "cursor-pointer" : ""}`}
            onClick={() => handleRoomClick(node.id)}
            title={node.name}
          >
            <span className="room-name">{roomConfig.label}</span>
            {activeDoors.map((doorPos) => <span key={doorPos} className={`door door-${doorPos}`} />)}
            {playersAtNode.length > 0 && (
              <div className="toks">
                {playersAtNode.map((p: any) => (
                  <span key={p.id} className={p.id === viewPlayerId ? "me" : ""}>{getInitials(p.name)}</span>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )

  const renderLedgerTable = (players: any[]) => (
    <table>
      <thead>
        <tr>
          <th>Card</th>
          {players.map((p: any) => <th key={p.id} title={p.name}>{p.name.slice(0, 3).toUpperCase()}</th>)}
        </tr>
      </thead>
      <tbody>
        {(["suspect", "weapon", "room"] as Category[]).map((cat) => (
          <Fragment key={cat}>
            <tr className="cat"><td colSpan={players.length + 1}>{cat === "suspect" ? "Suspects" : cat === "weapon" ? "Weapons" : "Rooms"}</td></tr>
            {CARDS_BY_CATEGORY[cat].map((card) => {
              const isHeldByMe = self?.hand?.some((c: Card) => c.id === card.id)
              const isCrossed = isHeldByMe || cardMarks[card.id] === "cross"
              const isChecked = !isHeldByMe && cardMarks[card.id] === "check"
              return (
                <tr key={card.id}>
                  <td
                    className={`cname ${isHeldByMe ? "held" : isChecked ? "checked" : ""}`}
                    onClick={() => toggleCardMark(card.id)}
                    title={isHeldByMe ? "Card in your hand" : "Click to toggle mark"}
                  >
                    {card.name}{isHeldByMe ? " ★" : isChecked ? " ✓" : isCrossed ? " ✗" : ""}
                  </td>
                  {players.map((p: any) => <td key={p.id}>{renderLedgerCell(p.id, card.id)}</td>)}
                </tr>
              )
            })}
          </Fragment>
        ))}
      </tbody>
    </table>
  )

  return (
    <div className="app-root">
      {devUI}
      <div className="game-wrap">
        <div className="hud">
          <div className="hud-left">
            <div className="crest">P</div>
            <div>
              <div className="hud-title">
                {gameState.phase === "over" ? "CASE CLOSED" : isActiveTurn ? "YOUR MOVE" : `TURN ${gameState.turnNumber}`}
              </div>
              <div className="hud-sub">CASE {gameState.code} • OPERATIVE {self?.name.toUpperCase()}</div>
            </div>
          </div>
          <div className="hud-actions">
            {gameState.phase === "playing" && !self?.eliminated && (
              <button className="chip" onClick={() => setShowAccuse(true)}>Accuse</button>
            )}
            {playerId === gameState.hostId && <button className="chip" onClick={handleDissolveRoom}>Dissolve</button>}
            {gameState.phase === "over" && <button className="chip" onClick={handleExitRoom}>Leave Room</button>}
          </div>
        </div>

        <header className="case-hdr">
          <div>
            <h2>Operative {self?.name}</h2>
            <p>{gameState.phase === "over" ? "Sealed envelope revealed below." : isActiveTurn ? "Klik ruangan pada Floor Plan untuk fokus & menyusun teori" : `Menunggu giliran ${activePlayer?.name}`}</p>
            {gameState.phase === "over" && gameState.envelope && (
              <p className="envelope">
                Envelope: {CARD_BY_ID.get(gameState.envelope.suspect)?.name} / {CARD_BY_ID.get(gameState.envelope.weapon)?.name} / {CARD_BY_ID.get(gameState.envelope.room)?.name}
              </p>
            )}
          </div>
          <div className="kpis">
            <span>ROOM {gameState.code}</span>
            <span>TURN {gameState.turnNumber}</span>
            <span>{self?.ap} AP</span>
            {isAwaitingRefute && <span className="hint-line">Awaiting {gameState.players.find((p: any) => p.id === isPendingRefute.refuterId)?.name}</span>}
          </div>
          {self?.eliminated && <span className="pill-s off">ELIMINATED</span>}
        </header>

        <div
          className={`dashboard ${gameState.pendingResolution ? "report-on" : ""}`}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <div className={`col col-map mobile-col ${activeTab === "grid" ? "is-active" : ""}`}>
            <div className="lux-card map-card">
              <div className="card-head">
                <h3>Mansion Floor Plan</h3>
                <button className="zoom-btn" onClick={() => setIsMapZoomed(true)}>ZOOM</button>
              </div>
              {renderMap()}
              <div className="theory-box">
                <div className="theory-top">
                  <span>CURRENT: {self?.location ? CARD_BY_ID.get(self.location)?.name.toUpperCase() : "OFF-MAP"}</span>
                  <span style={{ color: self?.eliminated ? "var(--crimson)" : "var(--emerald)" }}>
                    {self?.eliminated ? "ELIMINATED" : isActiveTurn ? "ACTIVE" : "STANDBY"}
                  </span>
                </div>
                {isActiveTurn && self?.location === null && !self.eliminated && (
                  <p className="hint-line">Pilih ruangan untuk masuk dan mulai menyusun teori.</p>
                )}
                {focusedRoomId && (
                  <>
                    <div className="theory-top" style={{ marginTop: 10 }}>SUGGESTION FOR {CARD_BY_ID.get(focusedRoomId)?.name.toUpperCase()}</div>
                    <div className="theory-grid">
                      <select value={draftSuspect} onChange={(e) => setDraftSuspect(e.target.value)}>
                        {SUSPECTS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                      <select value={draftWeapon} onChange={(e) => setDraftWeapon(e.target.value)}>
                        {WEAPONS.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                      </select>
                    </div>
                    <div className="theory-actions">
                      <button className="btn-cancel" onClick={() => setFocusedRoomId(null)}>Cancel</button>
                      <button
                        className="btn-submit"
                        onClick={() => {
                          if (self?.location !== focusedRoomId) handleMove(focusedRoomId)
                          ws?.send(JSON.stringify({
                            type: "suggest",
                            payload: { guess: { suspect: draftSuspect, weapon: draftWeapon, room: focusedRoomId } }
                          }))
                          setFocusedRoomId(null)
                        }}
                      >
                        Submit Theory
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="lux-card report-card">
              <div className="card-head">
                <h3>Investigation Report</h3>
                <span>UPDATE</span>
              </div>
              <div className="rep-block"><b>Suggestion:</b> {gameState.players.find((p: any) => p.id === gameState.pendingResolution?.askerId)?.name} → {CARD_BY_ID.get(gameState.pendingResolution?.guess.suspect)?.name} / {CARD_BY_ID.get(gameState.pendingResolution?.guess.weapon)?.name} / {CARD_BY_ID.get(gameState.pendingResolution?.guess.room)?.name}</div>
              <div className="rep-block">
                <b>Result:</b> {gameState.pendingResolution?.refutedById
                  ? <>Refuted by {gameState.players.find((p: any) => p.id === gameState.pendingResolution.refutedById)?.name}{gameState.pendingResolution.shownCard ? <> · Evidence: <b>[{gameState.pendingResolution.shownCard.name.toUpperCase()}]</b></> : null}</>
                  : "Nobody could refute this theory."}
              </div>
              <div className="rep-block">
                <b>Confirmations:</b> {gameState.players.filter((p: any) => p.connected).map((p: any) => (
                  <span key={p.id}> {p.name.toUpperCase()} {gameState.pendingResolution?.acknowledged.includes(p.id) ? "✓" : "..."} ·</span>
                ))}
              </div>
              {gameState.pendingResolution?.acknowledged.includes(viewPlayerId) ? (
                <div className="wait">Awaiting other operatives...</div>
              ) : (
                <button
                  className="btn-lux"
                  onClick={() => {
                    if (gameState.pendingResolution?.askerId === viewPlayerId && gameState.pendingResolution.shownCard) {
                      const card = gameState.pendingResolution.shownCard
                      setShownCards((prev) => {
                        const updated = { ...prev, [card.id]: gameState.pendingResolution.refutedById }
                        localStorage.setItem(`shown-cards-${roomCode}-${viewPlayerId}`, JSON.stringify(updated))
                        return updated
                      })
                    }
                    ws?.send(JSON.stringify({ type: "continue" }))
                  }}
                ><span>Continue Investigation</span><span>→</span></button>
              )}
            </div>
          </div>

          <div className={`col col-ledger mobile-col ${activeTab === "ledger" ? "is-active" : ""}`}>
            <div className="lux-card">
              <div className="card-head"><h3>Deduction Ledger</h3><span>FILE #04</span></div>
              {otherPlayers.length > 3 && (
                <div className="page-tabs">
                  <span className={activeLedgerPage === 0 ? "active" : ""}>PAGE 1</span>
                  <span>•</span>
                  <span className={activeLedgerPage === 1 ? "active" : ""}>PAGE 2</span>
                </div>
              )}
              <div
                ref={ledgerScrollRef}
                onTouchStart={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
                onScroll={(e) => {
                  const target = e.currentTarget
                  const page = Math.round(target.scrollLeft / target.clientWidth)
                  if (page !== activeLedgerPage) setActiveLedgerPage(page)
                }}
                className="ledger-wrap ledger-pages no-scrollbar"
              >
                <div className="ledger-page">{renderLedgerTable(otherPlayers.slice(0, 3))}</div>
                {otherPlayers.length > 3 && <div className="ledger-page">{renderLedgerTable(otherPlayers.slice(3))}</div>}
              </div>
            </div>
          </div>

          <div className={`col col-side mobile-col ${activeTab === "mission" ? "is-active" : ""}`}>
            <div className="lux-card">
              <div className="card-head"><h3>Your Hand ({self?.hand.length})</h3></div>
              <div className="hand-grid">
                {self?.hand.map((card: Card) => (
                  <div key={card.id} className="hcard"><small>{card.category}</small><b>{card.name}</b></div>
                ))}
              </div>
            </div>
            <div className="lux-card">
              <div className="card-head"><h3>Operatives</h3></div>
              {gameState.players.map((p: any) => (
                <div key={p.id} className={`op-row ${p.eliminated ? "dead" : ""}`}>
                  <span>{p.connected ? "[O]" : "[X]"} {p.name.toUpperCase()}{p.id === viewPlayerId ? " (YOU)" : ""}{p.id === gameState.hostId ? " (HOST)" : ""}</span>
                  <span>{p.eliminated ? "ELIMINATED" : `${p.handSize} CRDS · ${p.ap} AP`}</span>
                </div>
              ))}
            </div>
            <div className="lux-card">
              <div className="card-head"><h3>Field Log</h3></div>
              <div className="log-box" ref={logEndRef as any}>
                {gameState.log.map((logMsg: string, i: number) => (
                  <div key={i}><b>&gt;</b> {logMsg}</div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="m-nav">
          <button className={activeTab === "grid" ? "active" : ""} onClick={() => setActiveTab("grid")}>Floor Plan</button>
          <button className={activeTab === "ledger" ? "active" : ""} onClick={() => setActiveTab("ledger")}>Ledger</button>
          <button className={activeTab === "mission" ? "active" : ""} onClick={() => setActiveTab("mission")}>Hand &amp; Log</button>
        </div>

        {mustRefute && (
          <div className="overlay">
            <div className="modal">
              <h3>Refutation Required</h3>
              <p>{gameState.players.find((p: any) => p.id === isPendingRefute.askerId)?.name} suggested <b>{CARD_BY_ID.get(isPendingRefute.guess.suspect)?.name}</b> · <b>{CARD_BY_ID.get(isPendingRefute.guess.weapon)?.name}</b> · <b>{CARD_BY_ID.get(isPendingRefute.guess.room)?.name}</b>. Pilih satu kartu bukti:</p>
              <div className="opts">
                {isPendingRefute.matchingCards.map((card: Card) => (
                  <button key={card.id} onClick={() => handleRefute(card.id)}>{card.name}</button>
                ))}
              </div>
            </div>
          </div>
        )}

        {!mustRefute && isMapZoomed && (
          <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) { setIsMapZoomed(false); setSelectedRoomId(null) } }}>
            <div className="zoom-box">
              <div className="card-head">
                <h3>Mansion Floor Plan</h3>
                <button className="zoom-btn" onClick={() => { setIsMapZoomed(false); setSelectedRoomId(null) }}>✕</button>
              </div>
              {renderMap()}
            </div>
          </div>
        )}

        {!mustRefute && !isMapZoomed && showAccuse && (
          <div className="overlay" onClick={(e) => { if (e.target === e.currentTarget) setShowAccuse(false) }}>
            <div className="modal">
              <h3>Declare Accusation</h3>
              <p style={{ color: "var(--crimson)" }}>Tuduhan salah akan mengeliminasi operatif.</p>
              <div className="modal-fields">
                <select value={draftSuspect} onChange={(e) => setDraftSuspect(e.target.value)}>
                  {SUSPECTS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <select value={draftWeapon} onChange={(e) => setDraftWeapon(e.target.value)}>
                  {WEAPONS.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
                <select value={draftRoom} onChange={(e) => setDraftRoom(e.target.value)}>
                  {ROOMS.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
              <div className="theory-actions">
                <button className="btn-cancel" onClick={() => setShowAccuse(false)}>Cancel</button>
                <button className="btn-submit" onClick={handleAccuse}>Accuse</button>
              </div>
            </div>
          </div>
        )}

        {errorMsg && <div className="toast">{errorMsg}</div>}
      </div>
    </div>
  )
}
const ROOM_CONFIGS: Record<string, { className: string; label: string; defaultDoors: Array<'top' | 'bottom' | 'left' | 'right'> }> = {
  'room-study': {
    className: 'r-study',
    label: 'Study',
    defaultDoors: ['right'],
  },
  'room-hall': {
    className: 'r-hall',
    label: 'Hall',
    defaultDoors: ['top', 'bottom'],
  },
  'room-lounge': {
    className: 'r-lounge',
    label: 'Lounge',
    defaultDoors: ['left'],
  },
  'room-library': {
    className: 'r-library',
    label: 'Library',
    defaultDoors: ['right', 'bottom'],
  },
  'room-billiard-room': {
    className: 'r-billiard',
    label: 'Billiard',
    defaultDoors: ['left', 'right', 'bottom'],
  },
  'room-dining-room': {
    className: 'r-dining',
    label: 'Dining',
    defaultDoors: ['left', 'bottom'],
  },
  'room-conservatory': {
    className: 'r-garden',
    label: 'Garden',
    defaultDoors: ['right'],
  },
  'room-ballroom': {
    className: 'r-ballroom',
    label: 'Ballroom',
    defaultDoors: ['left', 'right'],
  },
  'room-kitchen': {
    className: 'r-kitchen',
    label: 'Kitchen',
    defaultDoors: ['bottom'],
  },
}

const NODES = [
  { id: 'room-study', name: 'Study', x: 50, y: 50 },
  { id: 'room-hall', name: 'Hall', x: 150, y: 50 },
  { id: 'room-lounge', name: 'Lounge', x: 250, y: 50 },
  { id: 'room-library', name: 'Library', x: 50, y: 150 },
  { id: 'room-billiard-room', name: 'Billiard', x: 150, y: 150 },
  { id: 'room-dining-room', name: 'Dining', x: 250, y: 150 },
  { id: 'room-conservatory', name: 'Garden', x: 50, y: 250 },
  { id: 'room-ballroom', name: 'Ballroom', x: 150, y: 250 },
  { id: 'room-kitchen', name: 'Kitchen', x: 250, y: 250 },
]

interface RefuteConstraint {
  refuterId: string
  cards: string[]
}

function solveLedger(
  players: any[],
  history: any[],
  myPlayerId: string,
  myHand: Card[],
  shownCards: Record<string, string>
) {
  const playerIds = players.map((p) => p.id)
  const allEntities = ['envelope', ...playerIds]
  const has: Record<string, Record<string, boolean | null>> = {}

  for (const entity of allEntities) {
    has[entity] = {}
    for (const card of CARDS) {
      has[entity][card.id] = null
    }
  }

  let changed = false
  const setHas = (entityId: string, cardId: string, val: boolean) => {
    if (has[entityId][cardId] === val) return
    has[entityId][cardId] = val
    changed = true

    if (val === true) {
      // If someone has the card, no one else can have it
      for (const ent of allEntities) {
        if (ent !== entityId) {
          has[ent][cardId] = false
        }
      }
    }
  }

  // Own hand initial facts
  for (const card of myHand) {
    setHas(myPlayerId, card.id, true)
  }

  // Shown cards initial facts
  for (const [cardId, refuterId] of Object.entries(shownCards)) {
    if (playerIds.includes(refuterId)) {
      setHas(refuterId, cardId, true)
    }
  }

  // Process history passes and build refute constraints
  let constraints: RefuteConstraint[] = []

  for (const entry of history) {
    const A = entry.askerId
    const R = entry.refutedById
    const guess = entry.guess
    if (!guess) continue

    const H = guess.suspect
    const V = guess.weapon
    const T = guess.room

    const idxA = players.findIndex((p) => p.id === A)
    if (idxA === -1) continue

    if (R) {
      const idxR = players.findIndex((p) => p.id === R)
      if (idxR !== -1) {
        const N = players.length
        // All players between A and R clockwise did not refute (passed)
        for (let i = 1; i < (idxR - idxA + N) % N; i++) {
          const idx = (idxA + i) % N
          const p = players[idx]
          if (!p.eliminated) {
            setHas(p.id, H, false)
            setHas(p.id, V, false)
            setHas(p.id, T, false)
          }
        }
        constraints.push({ refuterId: R, cards: [H, V, T] })
      }
    } else {
      // No one refuted: all other players passed
      for (const p of players) {
        if (p.id !== A && !p.eliminated) {
          setHas(p.id, H, false)
          setHas(p.id, V, false)
          setHas(p.id, T, false)
        }
      }
    }
  }

  // Iterate to resolve constraints and propagate knowledge
  let iterations = 0
  changed = true
  while (changed && iterations < 100) {
    changed = false
    iterations++

    // Card Uniqueness & Owner Identification
    for (const card of CARDS) {
      let ownerId: string | null = null
      const possibleOwners: string[] = []
      for (const pId of playerIds) {
        if (has[pId][card.id] === true) ownerId = pId
        if (has[pId][card.id] !== false) possibleOwners.push(pId)
      }

      if (ownerId !== null) {
        for (const pId of playerIds) {
          if (pId !== ownerId) setHas(pId, card.id, false)
        }
        setHas('envelope', card.id, false)
      } else {
        // If envelope has it
        if (has['envelope'][card.id] === true) {
          for (const pId of playerIds) {
            setHas(pId, card.id, false)
          }
        } else {
          // If no one can have it, it must be in the envelope
          const possibleEnv = has['envelope'][card.id] !== false
          if (possibleOwners.length === 0 && possibleEnv) {
            setHas('envelope', card.id, true)
          } else if (possibleOwners.length === 1 && !possibleEnv) {
            setHas(possibleOwners[0], card.id, true)
          }
        }
      }
    }

    // Player Hand Capacity Limits
    for (const p of players) {
      const H_p = p.handSize
      if (typeof H_p !== 'number') continue
      const knownHolds: string[] = []
      const possibleHolds: string[] = []

      for (const card of CARDS) {
        if (has[p.id][card.id] === true) knownHolds.push(card.id)
        if (has[p.id][card.id] !== false) possibleHolds.push(card.id)
      }

      if (knownHolds.length === H_p) {
        for (const card of CARDS) {
          if (has[p.id][card.id] === null) setHas(p.id, card.id, false)
        }
      } else if (possibleHolds.length === H_p) {
        for (const cardId of possibleHolds) {
          setHas(p.id, cardId, true)
        }
      }
    }

    // Envelope Category Constraints (exactly 1 card per category)
    for (const cat of ['suspect', 'weapon', 'room'] as Category[]) {
      const catCards = CARDS_BY_CATEGORY[cat]
      const knownInEnv = catCards.filter((c) => has['envelope'][c.id] === true)
      const possibleInEnv = catCards.filter((c) => has['envelope'][c.id] !== false)

      if (knownInEnv.length === 1) {
        for (const c of catCards) {
          if (c.id !== knownInEnv[0].id) {
            setHas('envelope', c.id, false)
          }
        }
      } else if (possibleInEnv.length === 1) {
        setHas('envelope', possibleInEnv[0].id, true)
      }
    }

    // Constraint Simplification
    const nextConstraints: RefuteConstraint[] = []
    for (const constraint of constraints) {
      const possibleCards = constraint.cards.filter((cId) => has[constraint.refuterId][cId] !== false)
      const isSatisfied = possibleCards.some((cId) => has[constraint.refuterId][cId] === true)

      if (isSatisfied) continue
      if (possibleCards.length === 1) {
        setHas(constraint.refuterId, possibleCards[0], true)
        continue
      }
      if (possibleCards.length === 0) {
        // Inconsistency detected or empty, skip
        continue
      }
      nextConstraints.push({ refuterId: constraint.refuterId, cards: possibleCards })
    }
    constraints = nextConstraints
  }

  return has
}
