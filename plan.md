# Plan — Protocol: Sanitized

Deduction game engine (Cluedo-style mechanics, cyber-heist theme). Dokumen ini adalah peta pengembangan dari kondisi repo saat ini (Fase 1 selesai & terverifikasi) menuju versi mainable.

---

## 1. Posisi sekarang (Fase 1 — DONE ✅)

Semua diverifikasi hijau: `npm test` 12/12, `npm run typecheck`, `npm run build`.

| Modul | Isi | Catatan |
|---|---|---|
| `src/content.ts` | Tema & daftar kartu (hacker 6 / vector 6 / target 5) | **Satu-satunya lapisan IP.** Ganti ini = re-skin gim. |
| `src/random.ts` | PRNG mulberry32 + FNV-1a + Fisher-Yates | Deterministik per seed → reconnect bisa membangun ulang state. |
| `src/engine.ts` | State machine: deal round-robin, amplop rahasia, validasi giliran/kategori/turn, siklus suggest→refute (bantahan privat), accuse→menang/eliminasi, skip pemain mati, last-alive-win | Server-side, anti-cheat. Tanpa network/papan. |
| `src/engine.test.ts` | 12 test node:test | Pull-request harus hijau. |
| `src/sim.ts` | Simulator headless (human-driven) | Sanity-check end-to-end. |

Gap: **belum ada jaringan, papan/node, UI, ledger.** Baseline arsitektur sudah siap untuk itu (state server-owned, id player + room code = seed).

---

## 2. Batas hukum & IP (keputusan desain, sudah berlaku)

Pisahkan, jangan dicampur:

- **Mekanik** (deal, amplop, giliran, suggest/refute/accuse) → *tidak bisa dipatenkan*, tidak perlu diganti.
- **Ekspresi** (nama hacker, vektor, target, narasi, judul "Protocol: Sanitized") → *dilindungi*, ganti total bila mau tema baru.

Kontrak: theme harus menyediakan **3 kategori**, masing-masing ≥ 5 kartu, id `{cat}-slug`. Tema alternatif (kapal selam, museum antariksa) tiggal nulis `content.ts` baru — tidak menyentuh engine.

---

## 3. Keputusan mekanik (dari arah desain, dicicil bertahap)

1. **Bergerak tanpa dadu** → papan sebagai *graph node* + **Action Points (AP)**. Pemain pakai AP untuk pindah node; kartu target tersebar di node. `location` di `PlayerState` sudah ada, tinggal diisi.
2. **Ledger deduksi digital** → UI dengan status per-kartu: ✅ pasti dipunya / ❌ sudah terbantah / ? belum tahu. Server mengirim *hanya* fakta yang wajib diketahui pemain.
3. **Asymmetric action cards** — opsional, fase balancing. Hindari di fase 2/3.
4. **Automated truth-verification** — server sudah melakukannya: bantahan dipilih server→terkirim privat ke penanya. Tambahan fase 2: pemegang kartu boleh *memilih* kartu yang ditunjukkan (mengganti heuristik `held[last]` di `submitSuggestion`).

---

## 4. Roadmap

### Fase 2 — Realtime lobby & alur data
Prioritas: dari "headless single room" → "bisa dimainkan 3 orang di jaringan".

1. **`server.ts`** (Express/Fastify kecil + `ws`):
   - REST: `POST /rooms` (buat room, balas room code), `POST /rooms/:code/join`, snapshot `GET /rooms/:code`.
   - WebSocket per room: aksi masuk → validasi di `engine.ts` → broadcast diff (depan `log` / state ringkas) → privat event `card-shown` ke penanya.
2. **Room store**: `Map<code, GameState>` in-memory. Tidak perlu Redis dulu.
3. **Refuter memilih kartu**: `submitSuggestion` diberi varian yang mengembalikan kandidat kartu ke refuter → server menerima pilihan → kirim privat.
4. **Disconnect** = tidak eliminasi pemain; gilirannya diproses tetap (akan ditunda di Fase 4 dengan timeout).

Deliverable: 3 client terminal (`join code`) bisa play penuh via ws.

### Fase 3 — Frontend & Interactive Digital Ledger
1. **Board** graph node: render posisi pemain + target di node, klik = saran jika di lokasi yang valid (kunci validasi `location === guess.target` sudah ada di engine).
2. **Tangan kartu** & **modal interogasi** (pilih hacker/vector/target) → kirim.
3. **Ledger**: daftar semua kartu per kategori dengan status ✅/❌/?; bantahan masuk otomatis menandai kartu ❌ (bukan saran — 8 info? YAGNI, hanya fakta server yang terjamin).
4. Layar menang/kalah.

Stack: Vue 3 + Tailwind (konsisten, satu format) atau React. Satu pilihan saat mulai.

### Fase 4 — Testing & Balancing
1. Uji skenario sudut: disconnect di tengah giliran, timeout bantahan (default: pilih otomatis), tuduhan akhir saat tinggal 1 hidup, 6 pemain.
2. Balancing: jumlah AP/node, jumlah kartu bantahan awal, aturan eliminasi.
3. *Optional*: action cards asimetris, tema alternatif sebagai `content-alt.ts` + toggle.

---

## 5. Stack (final, sesuaikan dengan repo — TS sudah ada)

| Lapisan | Rekomendasi | Perubahan dibanding arah awal |
|---|---|---|
| Frontend | Vue 3 / React + Tailwind | — |
| Realtime | `ws` (vsock ringan) | **Socket.io tidak wajib**; hanya perlu 1 broadcast channel + 1 privat |
| Backend | Node Fastify/Express di repo yang sama | Satu repoT — larangan monorepo tambahan |
| Session store | In-memory `Map` | Redis **belum** — state deterministik per seed, tinggal migrasi kalau perlu multi-instance |

Keputusan anti-over-engineer: semua state sudah tersimpan di `GameState`; jangan duplikasi ke Redis sebelum ada bukti butuh scaling.

---

## 6. Risiko & mitigasi

| Risiko | Mitigasi |
|---|---|
| Privasi bantahan bocor lewat broadcast | Event `card-shown` hanya ke socket penanya; tidak masuk `log` publik. |
| Cheat (envelope/brapa kartu lawan) | Hand & envelope hanya di server; client terima fakta minima. |
| Pemain hang saat diminta refute | Timeout → pilih kartu acak (Fase 4). |
| Room code collision | id room = seed; generator code cukup panjang + cek `Map`. |
| Plagiasi tema | Kontrak 3-kategori terpisah (`content.ts`); judul/nama tetap milik pengembang. |

---

## 7. Cara jalan

```
npm run typecheck && npm test && npm run build   # gate sebelum tiap fase
npm run sim                                      # cek manual
```

Urutan prasyarat per fase: Fase 2 mandiri; Fase 3 butuh Fase 2 (data via ws); Fase 4 butuh 2 & 3 untuk E2E.