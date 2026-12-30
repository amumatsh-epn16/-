(() => {
  'use strict';

  // ==================== CONSTANTS & STORAGE ====================
  const STORAGE_KEY = 'yubimatch_v2';
  const MAX_REPETITION = 3;

  const SKINS = [
    { id: 'natural', label: 'ナチュラル' },
    { id: 'pop', label: 'ポップ' },
    { id: 'cyber', label: 'サイバー' },
    { id: 'cat', label: 'ねこ手' },
  ];

  const DEFAULT_PERSISTED = {
    mode: 'cpu',          // 'cpu' | 'pvp'
    difficulty: 'normal', // 'easy' | 'normal' | 'hard'
    faceToFace: false,
    soundEnabled: true,
    skin: 'natural',      // 'natural' | 'pop' | 'cyber' | 'cat'
    rules: {
      overflowMode: 'cutoff', // 'cutoff' (>=5 out) | 'rollover' (==5 out, >5 mod 5)
      allowSplit: true,
      allowMerge: true,
    },
    stats: {
      cpuWins: 0,
      cpuLosses: 0,
      cpuDraws: 0,
      streak: 0,
      bestStreak: 0,
      p1Wins: 0,
      p2Wins: 0,
    },
  };

  // ==================== PURE GAME RULES ====================
  function applyAttack(attackerVal, targetVal, overflowMode) {
    const raw = attackerVal + targetVal;
    if (overflowMode === 'rollover') {
      if (raw === 5) {
        return { next: 0, burst: true, raw };
      }
      return { next: raw % 5, burst: false, raw };
    }
    if (raw >= 5) {
      return { next: 0, burst: true, raw };
    }
    return { next: raw, burst: false, raw };
  }

  function getSplitOptions(left, right) {
    const total = left + right;
    if (total < 2) return [];
    const options = [];
    const minVal = Math.max(1, total - 4);
    const maxVal = Math.min(4, total - 1);
    for (let a = minVal; a <= maxVal; a++) {
      const b = total - a;
      if (a === left && b === right) continue;
      if (a === right && b === left) continue;
      options.push([a, b]);
    }
    return options;
  }

  function getMergeOptions(left, right) {
    if (left <= 0 || right <= 0) return [];
    const total = left + right;
    if (total > 4) return [];
    return [
      [total, 0],
      [0, total],
    ];
  }

  function getRedistributeOptions(left, right, rules) {
    const out = [];
    const isRevive = left === 0 || right === 0;
    if (rules.allowSplit) {
      for (const pair of getSplitOptions(left, right)) {
        out.push({ next: pair, kind: isRevive ? 'revive' : 'split' });
      }
    }
    if (rules.allowMerge) {
      for (const pair of getMergeOptions(left, right)) {
        out.push({ next: pair, kind: 'merge' });
      }
    }
    return out;
  }

  function isAlive(hands) {
    return hands[0] > 0 || hands[1] > 0;
  }

  function getLegalMoves(hands, turn, rules) {
    const my = hands[turn];
    const opp = hands[1 - turn];
    const moves = [];

    for (let from = 0; from < 2; from++) {
      if (my[from] === 0) continue;
      for (let to = 0; to < 2; to++) {
        if (opp[to] === 0) continue;
        moves.push({ type: 'attack', from, to });
      }
    }

    const redist = getRedistributeOptions(my[0], my[1], rules);
    for (const opt of redist) {
      moves.push({ type: opt.kind === 'merge' ? 'merge' : 'split', next: opt.next, kind: opt.kind });
    }
    return moves;
  }

  function applyMoveToHands(hands, turn, move, rules) {
    const next = [
      [hands[0][0], hands[0][1]],
      [hands[1][0], hands[1][1]],
    ];
    if (move.type === 'attack') {
      const res = applyAttack(next[turn][move.from], next[1 - turn][move.to], rules.overflowMode);
      next[1 - turn][move.to] = res.next;
      return { hands: next, attackResult: res };
    }
    next[turn][0] = move.next[0];
    next[turn][1] = move.next[1];
    return { hands: next, attackResult: null };
  }

  function canonicalPositionKey(hands, turn) {
    const p0 = hands[0][0] <= hands[0][1] ? `${hands[0][0]}${hands[0][1]}` : `${hands[0][1]}${hands[0][0]}`;
    const p1 = hands[1][0] <= hands[1][1] ? `${hands[1][0]}${hands[1][1]}` : `${hands[1][1]}${hands[1][0]}`;
    return `${turn}:${p0}-${p1}`;
  }

  // ==================== EXACT RETROGRADE SOLVER (225 STATES) ====================
  const PAIRS = [];
  const PAIR_INDEX = Array.from({ length: 5 }, () => Array(5).fill(-1));
  for (let a = 0; a <= 4; a++) {
    for (let b = a; b <= 4; b++) {
      const idx = PAIRS.length;
      PAIRS.push([a, b]);
      PAIR_INDEX[a][b] = idx;
      PAIR_INDEX[b][a] = idx;
    }
  }
  const NUM_PAIRS = PAIRS.length; // 15
  const NUM_STATES = NUM_PAIRS * NUM_PAIRS; // 225

  const solverCache = new Map();

  function encodeState(myHands, oppHands) {
    return PAIR_INDEX[myHands[0]][myHands[1]] * NUM_PAIRS + PAIR_INDEX[oppHands[0]][oppHands[1]];
  }

  function getSolver(rules) {
    const key = `${rules.overflowMode}|${rules.allowSplit ? 1 : 0}|${rules.allowMerge ? 1 : 0}`;
    if (solverCache.has(key)) return solverCache.get(key);

    const transitions = Array.from({ length: NUM_STATES }, () => []);
    for (let i = 0; i < NUM_PAIRS; i++) {
      const my = PAIRS[i];
      for (let j = 0; j < NUM_PAIRS; j++) {
        const opp = PAIRS[j];
        const s = i * NUM_PAIRS + j;
        if ((my[0] === 0 && my[1] === 0) || (opp[0] === 0 && opp[1] === 0)) continue;

        const seenNext = new Set();
        // Attacks
        for (let f = 0; f < 2; f++) {
          if (my[f] === 0) continue;
          for (let t = 0; t < 2; t++) {
            if (opp[t] === 0) continue;
            const res = applyAttack(my[f], opp[t], rules.overflowMode);
            const nextOpp = t === 0 ? [res.next, opp[1]] : [opp[0], res.next];
            const ns = encodeState(nextOpp, my);
            if (!seenNext.has(ns)) {
              seenNext.add(ns);
              transitions[s].push(ns);
            }
          }
        }
        // Splits & Merges
        const redist = getRedistributeOptions(my[0], my[1], rules);
        for (const opt of redist) {
          const ns = encodeState(opp, opt.next);
          if (!seenNext.has(ns)) {
            seenNext.add(ns);
            transitions[s].push(ns);
          }
        }
      }
    }

    const outcome = new Int8Array(NUM_STATES);
    const dist = new Int16Array(NUM_STATES);

    for (let i = 0; i < NUM_PAIRS; i++) {
      for (let j = 0; j < NUM_PAIRS; j++) {
        const s = i * NUM_PAIRS + j;
        if (i === 0 && j > 0) {
          outcome[s] = -1;
          dist[s] = 0;
        } else if (j === 0 && i > 0) {
          outcome[s] = 1;
          dist[s] = 0;
        }
      }
    }

    let changed = true;
    while (changed) {
      changed = false;
      for (let s = 0; s < NUM_STATES; s++) {
        if (outcome[s] !== 0) continue;
        const nexts = transitions[s];
        if (nexts.length === 0) continue;

        let minLossChild = Infinity;
        let allWinChildren = true;
        let maxWinChild = -1;

        for (let k = 0; k < nexts.length; k++) {
          const ns = nexts[k];
          if (outcome[ns] === -1) {
            if (dist[ns] + 1 < minLossChild) minLossChild = dist[ns] + 1;
          }
          if (outcome[ns] !== 1) {
            allWinChildren = false;
          } else if (dist[ns] + 1 > maxWinChild) {
            maxWinChild = dist[ns] + 1;
          }
        }

        if (minLossChild < Infinity) {
          outcome[s] = 1;
          dist[s] = minLossChild;
          changed = true;
        } else if (allWinChildren) {
          outcome[s] = -1;
          dist[s] = maxWinChild;
          changed = true;
        }
      }
    }

    const result = { outcome, dist };
    solverCache.set(key, result);
    return result;
  }

  function evaluateMove(hands, turn, move, rules, positionCounts) {
    const solver = getSolver(rules);
    const { hands: nextHands, attackResult } = applyMoveToHands(hands, turn, move, rules);
    const nextTurn = 1 - turn;
    const ns = encodeState(nextHands[nextTurn], nextHands[turn]);
    const oppOutcome = solver.outcome[ns];
    const oppDist = solver.dist[ns];

    const myOutcome = -oppOutcome;
    const key = canonicalPositionKey(nextHands, nextTurn);
    const seenBefore = (positionCounts && positionCounts[key]) || 0;

    const killsHand = attackResult && attackResult.burst ? 1 : 0;
    const revivesHand =
      move.type === 'split' && (hands[turn][0] === 0 || hands[turn][1] === 0) ? 1 : 0;

    return {
      move,
      myOutcome,
      dist: oppDist + 1,
      seenBefore,
      killsHand,
      revivesHand,
    };
  }

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function chooseCpuMove(hands, turn, rules, difficulty, positionCounts) {
    const legal = getLegalMoves(hands, turn, rules);
    if (legal.length === 0) return null;
    if (legal.length === 1) return legal[0];

    const scored = legal.map((m) => evaluateMove(hands, turn, m, rules, positionCounts));
    const immediateWins = scored.filter((s) => s.myOutcome === 1 && s.dist === 1);

    if (difficulty === 'easy') {
      if (immediateWins.length > 0 && Math.random() < 0.8) {
        return pickRandom(immediateWins).move;
      }
      const nonRepeat = scored.filter((s) => s.seenBefore === 0);
      const pool = nonRepeat.length > 0 ? nonRepeat : scored;
      return pickRandom(pool).move;
    }

    if (difficulty === 'normal') {
      if (immediateWins.length > 0) {
        return pickRandom(immediateWins).move;
      }
      if (Math.random() > 0.65) {
        const nonLosing = scored.filter((s) => s.myOutcome >= 0 && s.seenBefore < 2);
        const pool = nonLosing.length > 0 ? nonLosing : scored;
        const killer = pool.filter((s) => s.killsHand || s.revivesHand);
        if (killer.length > 0 && Math.random() < 0.7) {
          return pickRandom(killer).move;
        }
        return pickRandom(pool).move;
      }
    }

    const wins = scored.filter((s) => s.myOutcome === 1);
    if (wins.length > 0) {
      const minD = Math.min(...wins.map((w) => w.dist));
      const best = wins.filter((w) => w.dist === minD);
      const fresh = best.filter((w) => w.seenBefore === 0);
      return pickRandom(fresh.length > 0 ? fresh : best).move;
    }

    const draws = scored.filter((s) => s.myOutcome === 0);
    if (draws.length > 0) {
      const fresh = draws.filter((d) => d.seenBefore === 0);
      const pool = fresh.length > 0 ? fresh : draws;
      const active = pool.filter((d) => d.killsHand || d.revivesHand);
      if (active.length > 0) return pickRandom(active).move;
      const attacks = pool.filter((d) => d.move.type === 'attack');
      return pickRandom(attacks.length > 0 ? attacks : pool).move;
    }

    const maxD = Math.max(...scored.map((s) => s.dist));
    const bestDelay = scored.filter((s) => s.dist === maxD);
    return pickRandom(bestDelay).move;
  }

  // Export core engine for Node.js verification if loaded via require()
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      applyAttack,
      getSplitOptions,
      getMergeOptions,
      getRedistributeOptions,
      getLegalMoves,
      applyMoveToHands,
      getSolver,
      chooseCpuMove,
      encodeState,
    };
  }

  if (typeof document === 'undefined') {
    return;
  }

  // ==================== HAND SVG RENDERER (4 SKINS) ====================
  function getHandTransform(player, handIndex) {
    if (player === 0 && handIndex === 1) return 'translate(120 0) scale(-1 1)';
    if (player === 1 && handIndex === 0) return 'translate(0 120) scale(1 -1)';
    if (player === 1 && handIndex === 1) return 'translate(120 120) scale(-1 -1)';
    return '';
  }

  function renderBurstSparks() {
    return `
      <g stroke="#ef4444" stroke-width="3" stroke-linecap="round" opacity="0.9">
        <line x1="60" y1="2" x2="60" y2="9" />
        <line x1="22" y1="10" x2="27" y2="16" />
        <line x1="98" y1="12" x2="92" y2="18" />
        <line x1="8" y1="42" x2="15" y2="45" />
        <line x1="112" y1="46" x2="105" y2="49" />
      </g>
    `;
  }

  /**
   * Natural / Pop illustrated hand with organic tapered fingers, knuckle shading,
   * curved thumb, and player-colored wristband.
   */
  function renderHumanHand(count, player, handIndex, isBursting, style) {
    const isP1 = player === 0;
    const isPop = style === 'pop';
    const uid = `h-${style}-${player}-${handIndex}-${count}`;

    const skinTop = isBursting ? '#fecaca' : isPop ? '#fde68a' : '#ffead5';
    const skinBot = isBursting ? '#fca5a5' : isPop ? '#facc15' : '#f4c6a4';
    const shade = isBursting ? '#ef4444' : isPop ? '#d97706' : '#d69974';
    const stroke = isBursting ? '#b91c1c' : isPop ? '#451a03' : '#573623';
    const nail = isBursting ? '#fee2e2' : isPop ? '#fef9c3' : '#fff5ec';
    const cuffFill = isBursting ? '#dc2626' : isP1 ? '#0f766e' : '#ea580c';
    const cuffHi = isBursting ? '#f87171' : isP1 ? '#2dd4bf' : '#fdba74';
    const sw = isPop ? 3.4 : 2.6;

    const upIndex = count >= 1;
    const upMiddle = count >= 2;
    const upRing = count >= 3;
    const upPinky = count >= 4;
    const upThumb = count >= 5;

    // Tapered organic finger path
    const fingerUp = (cx, topY, baseY, w, tilt = 0) => {
      const hw = w / 2;
      const tipW = hw * 0.78;
      const midY = topY + (baseY - topY) * 0.48;
      return `
        <g transform="${tilt ? `rotate(${tilt} ${cx} ${baseY})` : ''}">
          <path d="M ${cx - hw} ${baseY}
                   L ${cx - tipW} ${topY + 6}
                   Q ${cx - tipW} ${topY}, ${cx} ${topY}
                   Q ${cx + tipW} ${topY}, ${cx + tipW} ${topY + 6}
                   L ${cx + hw} ${baseY} Z"
            fill="url(#${uid})" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
          <!-- Fingernail highlight -->
          <path d="M ${cx - tipW * 0.56} ${topY + 4}
                   Q ${cx} ${topY + 1.5}, ${cx + tipW * 0.56} ${topY + 4}
                   L ${cx + tipW * 0.5} ${topY + 10}
                   Q ${cx} ${topY + 12}, ${cx - tipW * 0.5} ${topY + 10} Z"
            fill="${nail}" opacity="0.82" />
          <!-- Joint crease -->
          <path d="M ${cx - hw * 0.48} ${midY} Q ${cx} ${midY + 2} ${cx + hw * 0.48} ${midY}"
            fill="none" stroke="${shade}" stroke-width="1.6" stroke-linecap="round" opacity="0.55" />
        </g>
      `;
    };

    const fingerCurled = (cx, y, w) => {
      const hw = w / 2;
      return `
        <path d="M ${cx - hw} ${y + 5}
                 Q ${cx - hw} ${y - 2}, ${cx} ${y - 2}
                 Q ${cx + hw} ${y - 2}, ${cx + hw} ${y + 5}
                 L ${cx + hw * 0.92} ${y + 15}
                 Q ${cx} ${y + 20}, ${cx - hw * 0.92} ${y + 15} Z"
          fill="url(#${uid})" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
        <path d="M ${cx - hw * 0.5} ${y + 11} Q ${cx} ${y + 14.5} ${cx + hw * 0.5} ${y + 11}"
          fill="none" stroke="${shade}" stroke-width="1.7" stroke-linecap="round" opacity="0.55" />
      `;
    };

    const thumbUp = `
      <g transform="rotate(34 83 74)">
        <path d="M 76 78 L 77 42 Q 77 34, 84 34 Q 91 34, 91 42 L 92 78 Z"
          fill="url(#${uid})" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
        <path d="M 80 39 Q 84 36.5, 88 39 L 87.5 45 Q 84 47, 80.5 45 Z"
          fill="${nail}" opacity="0.82" />
      </g>
    `;

    const thumbCurled = `
      <path d="M 84 67
               C 97 67, 98 81, 86 87
               C 75 92, 62 88, 59 81
               C 57 74, 65 69, 77 69 Z"
        fill="url(#${uid})" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />
      <path d="M 65 78 Q 74 75 82 77" fill="none" stroke="${shade}" stroke-width="1.6" stroke-linecap="round" opacity="0.5" />
    `;

    return `
      <svg class="hand-svg" viewBox="0 0 120 120" aria-hidden="true">
        <defs>
          <linearGradient id="${uid}" x1="0%" y1="0%" x2="15%" y2="100%">
            <stop offset="0%" stop-color="${skinTop}" />
            <stop offset="100%" stop-color="${skinBot}" />
          </linearGradient>
        </defs>
        <g transform="${getHandTransform(player, handIndex)}">
          ${isBursting ? renderBurstSparks() : ''}
          <!-- Raised fingers -->
          ${upThumb ? thumbUp : ''}
          ${upPinky ? fingerUp(29, 28, 66, 12.2, -5) : ''}
          ${upRing ? fingerUp(43, 17, 63, 13, -1.5) : ''}
          ${upMiddle ? fingerUp(57.5, 11, 62, 13.6, 0) : ''}
          ${upIndex ? fingerUp(72.5, 15, 64, 13.4, 2.5) : ''}

          <!-- Palm -->
          <path d="M 24 64
                   C 22 83, 30 98, 43 102
                   L 70 102
                   C 84 98, 91 84, 88 67
                   C 86 58, 78 55, 68 55
                   L 36 55
                   C 28 55, 24 58, 24 64 Z"
            fill="url(#${uid})" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" />

          <!-- Subtle palm shading & crease -->
          <path d="M 35 76 Q 55 71 73 79" fill="none" stroke="${shade}" stroke-width="2" stroke-linecap="round" opacity="0.45" />
          <path d="M 67 84 C 73 86, 76 92, 72 97" fill="none" stroke="${shade}" stroke-width="2" stroke-linecap="round" opacity="0.38" />

          <!-- Curled fingers -->
          ${!upPinky ? fingerCurled(29.5, 56, 13.2) : ''}
          ${!upRing ? fingerCurled(43.5, 53.5, 13.8) : ''}
          ${!upMiddle ? fingerCurled(57.8, 52.5, 14.2) : ''}
          ${!upIndex ? fingerCurled(72.5, 54.5, 14) : ''}
          ${!upThumb ? thumbCurled : ''}

          <!-- Player-colored wristband / cuff -->
          <rect x="37" y="99" width="38" height="13" rx="6" fill="${cuffFill}" stroke="${stroke}" stroke-width="${sw}" />
          <line x1="45" y1="105.5" x2="67" y2="105.5" stroke="${cuffHi}" stroke-width="2.4" stroke-linecap="round" />
        </g>
      </svg>
    `;
  }

  /**
   * Cyber / Mecha Hand with dark metallic plates and glowing LED joints.
   */
  function renderCyberHand(count, player, handIndex, isBursting) {
    const isP1 = player === 0;
    const plate = isBursting ? '#450a0a' : '#27272a';
    const plateHi = isBursting ? '#7f1d1d' : '#3f3f46';
    const glow = isBursting ? '#f87171' : isP1 ? '#2dd4bf' : '#fb923c';
    const stroke = isBursting ? '#ef4444' : '#18181b';

    const upIndex = count >= 1;
    const upMiddle = count >= 2;
    const upRing = count >= 3;
    const upPinky = count >= 4;
    const upThumb = count >= 5;

    const mechFinger = (x, y, w, h) => `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${plate}" stroke="${stroke}" stroke-width="2.4" />
      <rect x="${x + 2.5}" y="${y + 3}" width="${w - 5}" height="5" rx="2" fill="${glow}" />
      <line x1="${x + 2}" y1="${y + h * 0.48}" x2="${x + w - 2}" y2="${y + h * 0.48}" stroke="${glow}" stroke-width="1.8" opacity="0.8" />
    `;

    const mechCurled = (x, y, w) => `
      <rect x="${x}" y="${y}" width="${w}" height="17" rx="4" fill="${plateHi}" stroke="${stroke}" stroke-width="2.4" />
      <line x1="${x + 3}" y1="${y + 8.5}" x2="${x + w - 3}" y2="${y + 8.5}" stroke="${glow}" stroke-width="1.6" opacity="0.55" />
    `;

    const thumbUp = `
      <g transform="rotate(34 85 75)">
        <rect x="78" y="36" width="13.5" height="42" rx="4" fill="${plate}" stroke="${stroke}" stroke-width="2.4" />
        <rect x="80.5" y="39" width="8.5" height="5" rx="2" fill="${glow}" />
      </g>
    `;

    const thumbCurled = `
      <rect x="61" y="69" width="28" height="14" rx="5" fill="${plateHi}" stroke="${stroke}" stroke-width="2.4" />
      <circle cx="82" cy="76" r="2.6" fill="${glow}" />
    `;

    return `
      <svg class="hand-svg" viewBox="0 0 120 120" aria-hidden="true">
        <g transform="${getHandTransform(player, handIndex)}">
          ${isBursting ? renderBurstSparks() : ''}
          ${upThumb ? thumbUp : ''}
          ${upPinky ? mechFinger(23, 28, 11.5, 38) : ''}
          ${upRing ? mechFinger(37, 17, 12, 48) : ''}
          ${upMiddle ? mechFinger(51.5, 11, 12.5, 53) : ''}
          ${upIndex ? mechFinger(66.5, 15, 12.5, 50) : ''}

          <!-- Armored palm -->
          <polygon points="24,62 34,55 76,55 88,65 84,96 71,103 42,103 28,95"
            fill="${plate}" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round" />
          <!-- Core reactor -->
          <polygon points="56,70 66,80 56,90 46,80" fill="${plateHi}" stroke="${glow}" stroke-width="2.2" />
          <circle cx="56" cy="80" r="3.5" fill="${glow}" />

          ${!upPinky ? mechCurled(23, 55, 12) : ''}
          ${!upRing ? mechCurled(37, 53, 12.5) : ''}
          ${!upMiddle ? mechCurled(51.5, 52, 13) : ''}
          ${!upIndex ? mechCurled(66.5, 54, 13) : ''}
          ${!upThumb ? thumbCurled : ''}

          <rect x="38" y="101" width="36" height="10" rx="3" fill="${plateHi}" stroke="${stroke}" stroke-width="2.2" />
          <line x1="44" y1="106" x2="68" y2="106" stroke="${glow}" stroke-width="2.5" stroke-linecap="round" />
        </g>
      </svg>
    `;
  }

  /**
   * Cute Cat Paw Hand (White cat for P1, Tabby orange cat for P2) with toe beans!
   */
  function renderCatHand(count, player, handIndex, isBursting) {
    const isP1 = player === 0;
    const fur = isBursting ? '#fee2e2' : isP1 ? '#ffffff' : '#fed7aa';
    const stripe = isBursting ? '#fca5a5' : isP1 ? '#cbd5e1' : '#ea580c';
    const pad = isBursting ? '#ef4444' : isP1 ? '#f472b6' : '#fb7185';
    const stroke = isBursting ? '#b91c1c' : isP1 ? '#0f766e' : '#9a3412';

    const upIndex = count >= 1;
    const upMiddle = count >= 2;
    const upRing = count >= 3;
    const upPinky = count >= 4;
    const upThumb = count >= 5;

    const pawToe = (cx, topY, baseY, w, tilt = 0) => `
      <g transform="${tilt ? `rotate(${tilt} ${cx} ${baseY})` : ''}">
        <rect x="${cx - w / 2}" y="${topY}" width="${w}" height="${baseY - topY}" rx="${w / 2}"
          fill="${fur}" stroke="${stroke}" stroke-width="2.8" />
        <ellipse cx="${cx}" cy="${topY + 9}" rx="${w * 0.3}" ry="5" fill="${pad}" />
      </g>
    `;

    const curledToe = (cx, y, w) => `
      <ellipse cx="${cx}" cy="${y + 8}" rx="${w / 2}" ry="9" fill="${fur}" stroke="${stroke}" stroke-width="2.8" />
      <circle cx="${cx}" cy="${y + 9}" r="3.4" fill="${pad}" opacity="0.75" />
    `;

    const thumbUp = `
      <g transform="rotate(34 85 75)">
        <rect x="78" y="38" width="14.5" height="40" rx="7.2" fill="${fur}" stroke="${stroke}" stroke-width="2.8" />
        <ellipse cx="85.2" cy="47" rx="4.2" ry="5" fill="${pad}" />
      </g>
    `;

    const thumbCurled = `
      <ellipse cx="82" cy="76" rx="11" ry="8" transform="rotate(-14 82 76)" fill="${fur}" stroke="${stroke}" stroke-width="2.8" />
    `;

    return `
      <svg class="hand-svg" viewBox="0 0 120 120" aria-hidden="true">
        <g transform="${getHandTransform(player, handIndex)}">
          ${isBursting ? renderBurstSparks() : ''}
          ${upThumb ? thumbUp : ''}
          ${upPinky ? pawToe(28.5, 29, 67, 13.5, -7) : ''}
          ${upRing ? pawToe(42.5, 18, 64, 14, -2) : ''}
          ${upMiddle ? pawToe(57.5, 13, 63, 14.5, 0) : ''}
          ${upIndex ? pawToe(72.5, 17, 65, 14.5, 3) : ''}

          <!-- Fluffy paw palm -->
          <path d="M 22 68
                   C 19 88, 30 105, 55 106
                   C 80 105, 92 89, 89 69
                   C 87 58, 76 54, 56 54
                   C 36 54, 24 58, 22 68 Z"
            fill="${fur}" stroke="${stroke}" stroke-width="2.8" stroke-linejoin="round" />

          <!-- Subtle fur markings -->
          <path d="M 27 84 Q 32 82 35 85 M 84 82 Q 79 80 76 83" fill="none" stroke="${stripe}" stroke-width="2.6" stroke-linecap="round" opacity="0.7" />

          <!-- Big central paw pad -->
          <path d="M 43 85
                   C 40 78, 48 73, 55.5 76
                   C 63 73, 71 78, 68 85
                   C 66 92, 60 95, 55.5 94
                   C 51 95, 45 92, 43 85 Z"
            fill="${pad}" />

          ${!upPinky ? curledToe(29, 55, 14) : ''}
          ${!upRing ? curledToe(43, 53, 14.5) : ''}
          ${!upMiddle ? curledToe(57.5, 52, 15) : ''}
          ${!upIndex ? curledToe(72, 54, 14.5) : ''}
          ${!upThumb ? thumbCurled : ''}
        </g>
      </svg>
    `;
  }

  function createHandSvg(count, player, handIndex, isBursting, skinOverride = null) {
    const skin = skinOverride || persisted.skin || 'natural';
    if (skin === 'pop') return renderHumanHand(count, player, handIndex, isBursting, 'pop');
    if (skin === 'cyber') return renderCyberHand(count, player, handIndex, isBursting);
    if (skin === 'cat') return renderCatHand(count, player, handIndex, isBursting);
    return renderHumanHand(count, player, handIndex, isBursting, 'natural');
  }

  // ==================== WEB AUDIO SOUND ENGINE ====================
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.enabled = true;
    }

    ensure() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    tone(freq, dur, type = 'sine', gain = 0.08, delay = 0, endFreq = null) {
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
      }
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(gain, now + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    select() {
      this.tone(520, 0.07, 'triangle', 0.06, 0, 660);
    }

    hit() {
      this.tone(240, 0.11, 'triangle', 0.12, 0, 120);
      this.tone(580, 0.08, 'sine', 0.06, 0.02, 740);
    }

    burst() {
      this.tone(420, 0.16, 'sawtooth', 0.09, 0, 110);
      this.tone(260, 0.24, 'triangle', 0.12, 0.06, 75);
    }

    split() {
      this.tone(440, 0.09, 'sine', 0.07, 0);
      this.tone(587, 0.11, 'sine', 0.07, 0.065);
    }

    merge() {
      this.tone(587, 0.09, 'triangle', 0.07, 0, 440);
      this.tone(392, 0.14, 'triangle', 0.09, 0.06, 523);
    }

    win() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => this.tone(n, 0.2, 'triangle', 0.09, i * 0.08));
    }

    lose() {
      const notes = [392, 349.23, 311.13, 261.63];
      notes.forEach((n, i) => this.tone(n, 0.22, 'sine', 0.08, i * 0.1));
    }
  }

  // ==================== CONFETTI ====================
  function launchConfetti() {
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = ['#0f766e', '#14b8a6', '#ea580c', '#fb923c', '#18181b', '#facc15'];
    const particles = Array.from({ length: 72 }, () => ({
      x: window.innerWidth * (0.2 + Math.random() * 0.6),
      y: window.innerHeight * 0.32,
      vx: (Math.random() - 0.5) * 11,
      vy: -5 - Math.random() * 8,
      size: 6 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.24,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 1,
    }));

    let frameId = 0;
    function tick() {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      let alive = false;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.34;
        p.vx *= 0.985;
        p.rot += p.vrot;
        p.life -= 0.013;
        if (p.life > 0) {
          alive = true;
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.65);
          ctx.restore();
        }
      }
      if (alive) {
        frameId = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        cancelAnimationFrame(frameId);
      }
    }
    tick();
  }

  // ==================== APP STATE ====================
  function loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('yubimatch_v1');
      if (!raw) return structuredClone(DEFAULT_PERSISTED);
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_PERSISTED,
        ...parsed,
        rules: { ...DEFAULT_PERSISTED.rules, ...(parsed.rules || {}) },
        stats: { ...DEFAULT_PERSISTED.stats, ...(parsed.stats || {}) },
      };
    } catch {
      return structuredClone(DEFAULT_PERSISTED);
    }
  }

  const persisted = loadPersisted();
  const sound = new SoundEngine();
  sound.enabled = persisted.soundEnabled;

  function savePersisted() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
    } catch {
      // Ignore storage quota errors
    }
  }

  const game = {
    hands: [[1, 1], [1, 1]],
    turn: 0,
    turnCount: 1,
    selectedHand: null,
    splitOpen: false,
    animating: false,
    gameOver: false,
    winner: null,
    history: [],
    positionCounts: {},
    cpuTimer: null,
    statusText: '',
  };

  let pendingSkin = persisted.skin;

  // ==================== DOM REFERENCES ====================
  const el = {
    soundToggle: document.getElementById('sound-toggle'),
    soundOn: document.getElementById('sound-svg-on'),
    soundOff: document.getElementById('sound-svg-off'),
    rulesBtn: document.getElementById('rules-btn'),
    settingsBtn: document.getElementById('settings-btn'),

    modeCpuBtn: document.getElementById('mode-cpu-btn'),
    modePvpBtn: document.getElementById('mode-pvp-btn'),
    cpuDiffWrap: document.getElementById('cpu-diff-wrap'),
    diffBtns: Array.from(document.querySelectorAll('.diff-btn')),
    pvpFaceWrap: document.getElementById('pvp-face-wrap'),
    faceToggleBtn: document.getElementById('face-toggle-btn'),

    rulePillOverflow: document.getElementById('rule-pill-overflow'),
    rulePillSplit: document.getElementById('rule-pill-split'),
    rulePillMerge: document.getElementById('rule-pill-merge'),
    skinPillBtn: document.getElementById('skin-pill-btn'),
    scorePill: document.getElementById('score-pill'),

    zoneTop: document.getElementById('zone-top'),
    zoneBottom: document.getElementById('zone-bottom'),
    nameTop: document.getElementById('name-top'),
    nameBottom: document.getElementById('name-bottom'),
    pillTop: document.getElementById('pill-top'),
    pillBottom: document.getElementById('pill-bottom'),

    handCards: [
      [document.getElementById('hand-bottom-0'), document.getElementById('hand-bottom-1')],
      [document.getElementById('hand-top-0'), document.getElementById('hand-top-1')],
    ],
    counts: [
      [document.getElementById('count-0-0'), document.getElementById('count-0-1')],
      [document.getElementById('count-1-0'), document.getElementById('count-1-1')],
    ],
    visuals: [
      [document.getElementById('visual-0-0'), document.getElementById('visual-0-1')],
      [document.getElementById('visual-1-0'), document.getElementById('visual-1-1')],
    ],
    dots: [
      [document.getElementById('dots-0-0'), document.getElementById('dots-0-1')],
      [document.getElementById('dots-1-0'), document.getElementById('dots-1-1')],
    ],

    statusTurnTag: document.getElementById('status-turn-tag'),
    statusText: document.getElementById('status-text'),

    splitBackdrop: document.getElementById('split-backdrop'),
    splitPanel: document.getElementById('split-panel'),
    splitTitle: document.getElementById('split-title'),
    splitDesc: document.getElementById('split-desc'),
    splitOptions: document.getElementById('split-options'),
    splitCloseBtn: document.getElementById('split-close-btn'),

    splitBtn: document.getElementById('split-btn'),
    splitBtnLabel: document.getElementById('split-btn-label'),
    undoBtn: document.getElementById('undo-btn'),
    restartBtn: document.getElementById('restart-btn'),

    resultModal: document.getElementById('result-modal'),
    resultEmblem: document.getElementById('result-emblem'),
    resultTitle: document.getElementById('result-title'),
    resultSubtitle: document.getElementById('result-subtitle'),
    resultStats: document.getElementById('result-stats'),
    resultRematchBtn: document.getElementById('result-rematch-btn'),
    resultCloseBtn: document.getElementById('result-close-btn'),

    rulesModal: document.getElementById('rules-modal'),
    rulesCloseBtn: document.getElementById('rules-close-btn'),
    rulesOkBtn: document.getElementById('rules-ok-btn'),

    settingsModal: document.getElementById('settings-modal'),
    settingsCloseBtn: document.getElementById('settings-close-btn'),
    settingsApplyBtn: document.getElementById('settings-apply-btn'),
    settingAllowSplit: document.getElementById('setting-allow-split'),
    settingAllowMerge: document.getElementById('setting-allow-merge'),
    skinCards: Array.from(document.querySelectorAll('.skin-card')),
    resetStatsBtn: document.getElementById('reset-stats-btn'),

    fxLayer: document.getElementById('fx-layer'),
  };

  // ==================== HELPERS ====================
  function diffLabel(diff) {
    if (diff === 'easy') return 'よわい';
    if (diff === 'hard') return '最強';
    return 'ふつう';
  }

  function skinLabel(skinId) {
    const found = SKINS.find((s) => s.id === skinId);
    return found ? found.label : 'ナチュラル';
  }

  function playerLabel(p) {
    if (persisted.mode === 'cpu') {
      return p === 0 ? 'あなた' : `CPU (${diffLabel(persisted.difficulty)})`;
    }
    return p === 0 ? 'プレイヤー1' : 'プレイヤー2';
  }

  function handSideLabel(player, handIndex) {
    if (player === 0) return handIndex === 0 ? '左手' : '右手';
    return handIndex === 0 ? '右手' : '左手';
  }

  function isHumanTurn() {
    return persisted.mode === 'pvp' || game.turn === 0;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function recordPosition() {
    const key = canonicalPositionKey(game.hands, game.turn);
    game.positionCounts[key] = (game.positionCounts[key] || 0) + 1;
    return game.positionCounts[key];
  }

  function autoSelectSingleHand() {
    if (game.gameOver || !isHumanTurn()) {
      game.selectedHand = null;
      return;
    }
    const my = game.hands[game.turn];
    if (my[0] > 0 && my[1] === 0) {
      game.selectedHand = 0;
    } else if (my[1] > 0 && my[0] === 0) {
      game.selectedHand = 1;
    } else {
      game.selectedHand = null;
    }
  }

  function spawnFxPop(targetEl, text, className) {
    const rect = targetEl.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = `fx-pop ${className}`;
    pop.textContent = text;
    pop.style.left = `${rect.left + rect.width / 2}px`;
    pop.style.top = `${rect.top + rect.height / 2}px`;
    el.fxLayer.appendChild(pop);
    setTimeout(() => pop.remove(), 760);
  }

  function spawnFxRing(targetEl, isOut) {
    const rect = targetEl.getBoundingClientRect();
    const ring = document.createElement('div');
    ring.className = `fx-ring${isOut ? ' is-out' : ''}`;
    ring.style.left = `${rect.left + rect.width / 2}px`;
    ring.style.top = `${rect.top + rect.height / 2}px`;
    el.fxLayer.appendChild(ring);
    setTimeout(() => ring.remove(), 520);
  }

  function getCurrentRedistributeOptions() {
    const my = game.hands[game.turn];
    return getRedistributeOptions(my[0], my[1], persisted.rules);
  }

  // ==================== RENDERING ====================
  function renderDots(container, count) {
    let html = '';
    for (let i = 1; i <= 5; i++) {
      html += `<span class="f-dot${i <= count ? ' on' : ''}"></span>`;
    }
    container.innerHTML = html;
  }

  function renderSkinPreviews() {
    el.skinCards.forEach((card) => {
      const skinId = card.dataset.skin;
      const preview = card.querySelector('.skin-preview');
      if (preview) {
        preview.innerHTML = createHandSvg(2, 0, 0, false, skinId);
      }
      card.classList.toggle('active', skinId === pendingSkin);
    });
  }

  function renderHeaderControls() {
    el.soundOn.classList.toggle('hidden', !persisted.soundEnabled);
    el.soundOff.classList.toggle('hidden', persisted.soundEnabled);

    el.modeCpuBtn.classList.toggle('active', persisted.mode === 'cpu');
    el.modeCpuBtn.setAttribute('aria-selected', String(persisted.mode === 'cpu'));
    el.modePvpBtn.classList.toggle('active', persisted.mode === 'pvp');
    el.modePvpBtn.setAttribute('aria-selected', String(persisted.mode === 'pvp'));

    el.cpuDiffWrap.classList.toggle('hidden', persisted.mode !== 'cpu');
    el.pvpFaceWrap.classList.toggle('hidden', persisted.mode !== 'pvp');

    el.diffBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.diff === persisted.difficulty);
    });

    el.faceToggleBtn.setAttribute('aria-pressed', String(persisted.faceToFace));
    el.zoneTop.classList.toggle('face-to-face', persisted.mode === 'pvp' && persisted.faceToFace);

    el.rulePillOverflow.textContent =
      persisted.rules.overflowMode === 'cutoff' ? '5以上でアウト' : 'ぴったり5でアウト';
    el.rulePillSplit.textContent = persisted.rules.allowSplit ? 'わける: あり' : 'わける: なし';
    el.rulePillMerge.textContent = persisted.rules.allowMerge ? '合体: あり' : '合体: なし';
    el.skinPillBtn.textContent = `手: ${skinLabel(persisted.skin)}`;

    if (persisted.mode === 'cpu') {
      const { cpuWins, cpuLosses, streak } = persisted.stats;
      const streakStr = streak >= 2 ? ` · ${streak}連勝` : '';
      el.scorePill.textContent = `${cpuWins}勝 ${cpuLosses}敗${streakStr}`;
    } else {
      el.scorePill.textContent = `P1 ${persisted.stats.p1Wins} - ${persisted.stats.p2Wins} P2`;
    }
  }

  function renderSplitPanel() {
    if (!game.splitOpen || game.gameOver || game.animating || !isHumanTurn()) {
      el.splitPanel.classList.add('hidden');
      el.splitBackdrop.classList.add('hidden');
      el.splitBtn.classList.remove('is-open');
      return;
    }

    const my = game.hands[game.turn];
    const options = getCurrentRedistributeOptions();
    if (options.length === 0) {
      game.splitOpen = false;
      el.splitPanel.classList.add('hidden');
      el.splitBackdrop.classList.add('hidden');
      el.splitBtn.classList.remove('is-open');
      return;
    }

    const total = my[0] + my[1];
    const hasSplit = options.some((o) => o.kind === 'split' || o.kind === 'revive');
    const hasMerge = options.some((o) => o.kind === 'merge');
    const leftLabel = game.turn === 0 ? '左' : '右';
    const rightLabel = game.turn === 0 ? '右' : '左';

    if (hasSplit && hasMerge) {
      el.splitTitle.textContent = 'わける・合体する';
      el.splitDesc.textContent = `合計 ${total} 本を左右に振り分けるか、片手に合体できます`;
    } else if (hasMerge) {
      el.splitTitle.textContent = '両手を合体する';
      el.splitDesc.textContent = `合計 ${total} 本をどちらか片手にまとめます`;
    } else if (my[0] === 0 || my[1] === 0) {
      el.splitTitle.textContent = '指をわけて復活';
      el.splitDesc.textContent = `合計 ${total} 本を左右にわけて片手を復活させます`;
    } else {
      el.splitTitle.textContent = '指の本数をわける';
      el.splitDesc.textContent = `合計 ${total} 本の新しい振り分けを選んでください`;
    }

    el.splitOptions.innerHTML = '';
    options.forEach((opt) => {
      const [a, b] = opt.next;
      const isMerge = opt.kind === 'merge';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `split-choice-btn${isMerge ? ' is-merge' : ''}`;

      const tagText = isMerge
        ? '片手に合体'
        : opt.kind === 'revive'
          ? '片手を復活'
          : '本数を組み替え';

      btn.innerHTML = `
        <span class="split-nums">${leftLabel}${a} / ${rightLabel}${b}</span>
        <span class="split-tag">${tagText}</span>
      `;
      btn.addEventListener('click', () => {
        executeMove({ type: isMerge ? 'merge' : 'split', next: [a, b], kind: opt.kind });
      });
      el.splitOptions.appendChild(btn);
    });

    el.splitBackdrop.classList.remove('hidden');
    el.splitPanel.classList.remove('hidden');
    el.splitBtn.classList.add('is-open');
  }

  function renderArena(burstTarget = null) {
    renderHeaderControls();

    el.nameBottom.textContent = playerLabel(0);
    el.nameTop.textContent = playerLabel(1);

    const activeBottom = !game.gameOver && game.turn === 0;
    const activeTop = !game.gameOver && game.turn === 1;
    el.zoneBottom.classList.toggle('is-active', activeBottom);
    el.zoneTop.classList.toggle('is-active', activeTop);

    if (game.gameOver) {
      el.pillBottom.textContent = game.winner === 0 ? '勝利' : game.winner === 'draw' ? '引き分け' : '敗北';
      el.pillTop.textContent = game.winner === 1 ? '勝利' : game.winner === 'draw' ? '引き分け' : '敗北';
    } else {
      el.pillBottom.textContent = activeBottom ? '攻撃の番' : '待機中';
      el.pillTop.textContent = activeTop
        ? persisted.mode === 'cpu'
          ? '思考中...'
          : '攻撃の番'
        : '待機中';
    }

    const canInteract = !game.gameOver && !game.animating && isHumanTurn();
    const redistOptions = canInteract ? getCurrentRedistributeOptions() : [];
    const canRedist = redistOptions.length > 0;

    for (let p = 0; p < 2; p++) {
      for (let h = 0; h < 2; h++) {
        const card = el.handCards[p][h];
        const count = game.hands[p][h];
        const isBursting = burstTarget && burstTarget.player === p && burstTarget.hand === h;
        const displayCount = isBursting ? 5 : count;

        el.counts[p][h].textContent = isBursting ? '5!' : String(count);
        el.visuals[p][h].innerHTML = createHandSvg(displayCount, p, h, isBursting);
        renderDots(el.dots[p][h], displayCount);

        const isOut = !isBursting && count === 0;
        const isSelected = canInteract && p === game.turn && game.selectedHand === h && count > 0;
        const isTarget =
          canInteract &&
          p === 1 - game.turn &&
          game.selectedHand !== null &&
          count > 0;
        const isClickableOwn = canInteract && p === game.turn && (count > 0 || canRedist);

        card.classList.toggle('is-out', isOut);
        card.classList.toggle('is-bursting', Boolean(isBursting));
        card.classList.toggle('is-danger', !isOut && count === 4);
        card.classList.toggle('is-selected', isSelected);
        card.classList.toggle('is-target', isTarget);
        card.classList.toggle('clickable', isTarget || isClickableOwn);
      }
    }

    el.statusTurnTag.textContent = `TURN ${game.turnCount}`;
    el.statusText.textContent = game.statusText || getDefaultPrompt();

    // Dynamic button label for Split / Merge
    if (!canRedist) {
      el.splitBtnLabel.textContent = persisted.rules.allowMerge ? 'わける・合体' : 'わける';
    } else {
      const hasSplit = redistOptions.some((o) => o.kind === 'split');
      const hasRevive = redistOptions.some((o) => o.kind === 'revive');
      const hasMerge = redistOptions.some((o) => o.kind === 'merge');
      if (hasRevive) el.splitBtnLabel.textContent = '復活させる';
      else if (hasSplit && hasMerge) el.splitBtnLabel.textContent = 'わける・合体';
      else if (hasMerge) el.splitBtnLabel.textContent = '合体する';
      else el.splitBtnLabel.textContent = 'わける';
    }

    el.splitBtn.disabled = !canRedist;
    el.undoBtn.disabled = game.animating || game.history.length === 0;

    renderSplitPanel();
  }

  function getDefaultPrompt() {
    if (game.gameOver) {
      if (game.winner === 'draw') return '同一盤面が3回続いたため、千日手で引き分けです。';
      return `${playerLabel(game.winner)}の勝利です！`;
    }
    if (!isHumanTurn()) {
      return `${playerLabel(1)}が次の一手を考えています…`;
    }
    const actor = persisted.mode === 'cpu' ? 'あなた' : playerLabel(game.turn);
    if (game.selectedHand !== null) {
      const side = handSideLabel(game.turn, game.selectedHand);
      const val = game.hands[game.turn][game.selectedHand];
      return `${actor}の${side}（${val}本）を選択中 — 攻撃する相手の手をタップ！`;
    }
    return `${actor}の番：攻撃する自分の手をタップ、または下で「わける・合体」`;
  }

  // ==================== GAME FLOW & ANIMATIONS ====================
  function clearCpuTimer() {
    if (game.cpuTimer !== null) {
      clearTimeout(game.cpuTimer);
      game.cpuTimer = null;
    }
  }

  function startNewGame() {
    clearCpuTimer();
    game.hands = [[1, 1], [1, 1]];
    game.turn = 0;
    game.turnCount = 1;
    game.selectedHand = null;
    game.splitOpen = false;
    game.animating = false;
    game.gameOver = false;
    game.winner = null;
    game.history = [];
    game.positionCounts = {};
    game.statusText = '両手1本ずつからスタート！自分の手を選んで攻撃しよう';

    getSolver(persisted.rules);
    recordPosition();
    el.resultModal.classList.add('hidden');
    renderArena();
  }

  function pushSnapshot() {
    game.history.push({
      hands: [
        [game.hands[0][0], game.hands[0][1]],
        [game.hands[1][0], game.hands[1][1]],
      ],
      turn: game.turn,
      turnCount: game.turnCount,
      positionCounts: { ...game.positionCounts },
    });
    if (game.history.length > 60) {
      game.history.shift();
    }
  }

  function undoMove() {
    if (game.animating || game.history.length === 0) return;
    clearCpuTimer();

    let snap = game.history.pop();
    if (persisted.mode === 'cpu' && snap.turn === 1 && game.history.length > 0) {
      snap = game.history.pop();
    }

    game.hands = snap.hands;
    game.turn = snap.turn;
    game.turnCount = snap.turnCount;
    game.positionCounts = snap.positionCounts;
    game.gameOver = false;
    game.winner = null;
    game.splitOpen = false;
    game.statusText = '1手前に戻しました。';
    el.resultModal.classList.add('hidden');
    autoSelectSingleHand();
    sound.select();
    renderArena();
  }

  async function animateAttackLunge(attackerPlayer, attackerHand, targetPlayer, targetHand) {
    const srcEl = el.handCards[attackerPlayer][attackerHand];
    const dstEl = el.handCards[targetPlayer][targetHand];
    const srcRect = srcEl.getBoundingClientRect();
    const dstRect = dstEl.getBoundingClientRect();

    let dx = (dstRect.left + dstRect.width / 2 - (srcRect.left + srcRect.width / 2)) * 0.6;
    let dy = (dstRect.top + dstRect.height / 2 - (srcRect.top + srcRect.height / 2)) * 0.6;

    if (attackerPlayer === 1 && persisted.mode === 'pvp' && persisted.faceToFace) {
      dx = -dx;
      dy = -dy;
    }

    srcEl.style.zIndex = '25';
    srcEl.style.transition = 'transform 165ms cubic-bezier(0.2, 0.9, 0.3, 1.15)';
    srcEl.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
    await wait(165);
  }

  async function resetAttackLunge(attackerPlayer, attackerHand) {
    const srcEl = el.handCards[attackerPlayer][attackerHand];
    srcEl.style.transition = 'transform 180ms ease-out';
    srcEl.style.transform = '';
    await wait(180);
    srcEl.style.zIndex = '';
    srcEl.style.transition = '';
  }

  async function executeMove(move) {
    if (game.animating || game.gameOver) return;
    clearCpuTimer();

    const actor = game.turn;
    const opp = 1 - actor;

    pushSnapshot();
    game.animating = true;
    game.splitOpen = false;
    game.selectedHand = null;
    renderArena();

    if (move.type === 'attack') {
      const atkVal = game.hands[actor][move.from];
      const tgtVal = game.hands[opp][move.to];
      const res = applyAttack(atkVal, tgtVal, persisted.rules.overflowMode);
      const targetCard = el.handCards[opp][move.to];

      await animateAttackLunge(actor, move.from, opp, move.to);

      spawnFxRing(targetCard, res.burst);
      if (res.burst) {
        sound.burst();
        spawnFxPop(targetCard, '5本 OUT!', 'is-out');
        game.statusText = `${playerLabel(actor)}の攻撃（+${atkVal}）→ ${playerLabel(opp)}の${handSideLabel(opp, move.to)}が5本でOUT！`;
        renderArena({ player: opp, hand: move.to });
        await resetAttackLunge(actor, move.from);
        await wait(340);
        game.hands[opp][move.to] = 0;
      } else {
        sound.hit();
        const rolled = res.raw > 5;
        spawnFxPop(targetCard, rolled ? `+${atkVal} → ${res.next}` : `+${atkVal}`, actor === 0 ? 'is-p1' : 'is-p2');
        game.hands[opp][move.to] = res.next;
        targetCard.classList.add('is-hit');
        setTimeout(() => targetCard.classList.remove('is-hit'), 380);
        game.statusText = rolled
          ? `${playerLabel(actor)}の攻撃（+${atkVal}）→ 5を超えて ${res.next}本 に変化`
          : `${playerLabel(actor)}の攻撃（+${atkVal}）→ ${playerLabel(opp)}の${handSideLabel(opp, move.to)}が ${res.next}本 に！`;
        renderArena();
        await resetAttackLunge(actor, move.from);
      }
    } else if (move.type === 'merge') {
      const targetHand = move.next[0] > 0 ? 0 : 1;
      const mergedVal = move.next[targetHand];
      game.hands[actor][0] = move.next[0];
      game.hands[actor][1] = move.next[1];
      sound.merge();

      const targetCard = el.handCards[actor][targetHand];
      spawnFxRing(targetCard, false);
      spawnFxPop(targetCard, `合体 ${mergedVal}!`, actor === 0 ? 'is-p1' : 'is-p2');
      game.statusText = `${playerLabel(actor)}が両手を${handSideLabel(actor, targetHand)}へ合体！（${mergedVal}本）`;

      renderArena();
      targetCard.classList.add('is-revived');
      setTimeout(() => targetCard.classList.remove('is-revived'), 560);
      await wait(300);
    } else {
      const wasZero0 = game.hands[actor][0] === 0;
      const wasZero1 = game.hands[actor][1] === 0;
      game.hands[actor][0] = move.next[0];
      game.hands[actor][1] = move.next[1];
      sound.split();

      const revived = wasZero0 || wasZero1;
      game.statusText = revived
        ? `${playerLabel(actor)}が指をわけて片手を復活！（${move.next[0]} / ${move.next[1]}）`
        : `${playerLabel(actor)}が指をわけました（${move.next[0]} / ${move.next[1]}）`;

      renderArena();
      [0, 1].forEach((h) => {
        const card = el.handCards[actor][h];
        card.classList.add('is-revived');
        setTimeout(() => card.classList.remove('is-revived'), 560);
      });
      await wait(280);
    }

    if (!isAlive(game.hands[opp])) {
      finishGame(actor);
      return;
    }

    game.turn = opp;
    game.turnCount += 1;
    const seen = recordPosition();

    if (seen >= MAX_REPETITION) {
      finishGame('draw');
      return;
    }

    game.animating = false;
    autoSelectSingleHand();
    renderArena();

    if (persisted.mode === 'cpu' && game.turn === 1 && !game.gameOver) {
      scheduleCpuTurn();
    }
  }

  function scheduleCpuTurn() {
    clearCpuTimer();
    const delay = persisted.difficulty === 'hard' ? 540 : 460;
    game.cpuTimer = setTimeout(() => {
      game.cpuTimer = null;
      if (game.gameOver || game.turn !== 1 || persisted.mode !== 'cpu') return;
      const move = chooseCpuMove(
        game.hands,
        1,
        persisted.rules,
        persisted.difficulty,
        game.positionCounts
      );
      if (move) {
        executeMove(move);
      }
    }, delay);
  }

  function finishGame(winner) {
    game.animating = false;
    game.gameOver = true;
    game.winner = winner;
    game.selectedHand = null;
    game.splitOpen = false;

    if (persisted.mode === 'cpu') {
      if (winner === 0) {
        persisted.stats.cpuWins += 1;
        persisted.stats.streak += 1;
        if (persisted.stats.streak > persisted.stats.bestStreak) {
          persisted.stats.bestStreak = persisted.stats.streak;
        }
      } else if (winner === 1) {
        persisted.stats.cpuLosses += 1;
        persisted.stats.streak = 0;
      } else {
        persisted.stats.cpuDraws += 1;
      }
    } else {
      if (winner === 0) persisted.stats.p1Wins += 1;
      else if (winner === 1) persisted.stats.p2Wins += 1;
    }
    savePersisted();

    if (winner === 'draw') {
      game.statusText = '同じ盤面が3回現れたため、引き分け（千日手）です。';
    } else {
      game.statusText = `${playerLabel(winner)}の勝利！両手をOUTにしました。`;
    }
    renderArena();

    el.resultEmblem.classList.remove('is-lose', 'is-draw');
    if (winner === 'draw') {
      el.resultEmblem.textContent = 'DRAW';
      el.resultEmblem.classList.add('is-draw');
      el.resultTitle.textContent = '引き分け（千日手）';
      el.resultSubtitle.textContent = `${game.turnCount}ターン目で同じ盤面が3回続きました。`;
    } else if (persisted.mode === 'cpu') {
      if (winner === 0) {
        el.resultEmblem.textContent = 'YOU WIN';
        el.resultTitle.textContent = 'あなたの勝利！';
        el.resultSubtitle.textContent = `${game.turnCount}ターンで ${playerLabel(1)} に勝ちました。`;
        sound.win();
        launchConfetti();
      } else {
        el.resultEmblem.textContent = 'YOU LOSE';
        el.resultEmblem.classList.add('is-lose');
        el.resultTitle.textContent = 'CPUの勝利…';
        el.resultSubtitle.textContent = `${game.turnCount}ターンで両手がOUTになりました。`;
        sound.lose();
      }
    } else {
      el.resultEmblem.textContent = winner === 0 ? 'P1 WIN' : 'P2 WIN';
      el.resultTitle.textContent = `${playerLabel(winner)}の勝利！`;
      el.resultSubtitle.textContent = `${game.turnCount}ターンで決着がつきました。`;
      sound.win();
      launchConfetti();
    }

    if (persisted.mode === 'cpu') {
      el.resultStats.innerHTML = `
        <div class="stat-box"><strong>${persisted.stats.cpuWins}</strong><span>勝利</span></div>
        <div class="stat-box"><strong>${persisted.stats.cpuLosses}</strong><span>敗北</span></div>
        <div class="stat-box"><strong>${persisted.stats.bestStreak}</strong><span>最高連勝</span></div>
      `;
    } else {
      el.resultStats.innerHTML = `
        <div class="stat-box"><strong>${persisted.stats.p1Wins}</strong><span>P1 勝利</span></div>
        <div class="stat-box"><strong>${persisted.stats.p2Wins}</strong><span>P2 勝利</span></div>
        <div class="stat-box"><strong>${game.turnCount}</strong><span>総ターン</span></div>
      `;
    }

    setTimeout(() => {
      if (game.gameOver) {
        el.resultModal.classList.remove('hidden');
      }
    }, 340);
  }

  // ==================== USER INTERACTION ====================
  function handleHandClick(player, handIndex) {
    if (game.animating || game.gameOver || !isHumanTurn()) return;

    const count = game.hands[player][handIndex];

    if (player === game.turn) {
      if (count === 0) {
        if (getCurrentRedistributeOptions().length > 0) {
          game.splitOpen = !game.splitOpen;
          sound.select();
          renderArena();
        }
        return;
      }

      game.splitOpen = false;
      if (game.selectedHand === handIndex) {
        if (game.hands[player][1 - handIndex] > 0) {
          game.selectedHand = null;
        }
      } else {
        game.selectedHand = handIndex;
        sound.select();
      }
      game.statusText = '';
      renderArena();
      return;
    }

    if (player === 1 - game.turn) {
      if (count === 0) return;
      if (game.selectedHand === null) {
        const my = game.hands[game.turn];
        if (my[0] > 0 && my[1] === 0) {
          executeMove({ type: 'attack', from: 0, to: handIndex });
        } else if (my[1] > 0 && my[0] === 0) {
          executeMove({ type: 'attack', from: 1, to: handIndex });
        } else {
          game.statusText = '先に攻撃に使う「自分の手」をタップして選んでね！';
          renderArena();
        }
        return;
      }
      executeMove({ type: 'attack', from: game.selectedHand, to: handIndex });
    }
  }

  function cycleSkin() {
    const idx = SKINS.findIndex((s) => s.id === persisted.skin);
    const next = SKINS[(idx + 1) % SKINS.length];
    persisted.skin = next.id;
    pendingSkin = next.id;
    savePersisted();
    sound.select();
    renderArena();
  }

  function openSettingsModal() {
    pendingSkin = persisted.skin;
    renderSkinPreviews();
    const radio = document.querySelector(
      `input[name="overflow-mode"][value="${persisted.rules.overflowMode}"]`
    );
    if (radio) radio.checked = true;
    el.settingAllowSplit.checked = persisted.rules.allowSplit;
    el.settingAllowMerge.checked = persisted.rules.allowMerge;
    el.settingsModal.classList.remove('hidden');
  }

  function bindEvents() {
    for (let p = 0; p < 2; p++) {
      for (let h = 0; h < 2; h++) {
        el.handCards[p][h].addEventListener('click', () => handleHandClick(p, h));
      }
    }

    el.soundToggle.addEventListener('click', () => {
      persisted.soundEnabled = !persisted.soundEnabled;
      sound.enabled = persisted.soundEnabled;
      savePersisted();
      if (persisted.soundEnabled) sound.select();
      renderHeaderControls();
    });

    el.modeCpuBtn.addEventListener('click', () => {
      if (persisted.mode === 'cpu') return;
      persisted.mode = 'cpu';
      savePersisted();
      startNewGame();
    });

    el.modePvpBtn.addEventListener('click', () => {
      if (persisted.mode === 'pvp') return;
      persisted.mode = 'pvp';
      savePersisted();
      startNewGame();
    });

    el.diffBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextDiff = btn.dataset.diff;
        if (persisted.difficulty === nextDiff) return;
        persisted.difficulty = nextDiff;
        savePersisted();
        startNewGame();
      });
    });

    el.faceToggleBtn.addEventListener('click', () => {
      persisted.faceToFace = !persisted.faceToFace;
      savePersisted();
      renderHeaderControls();
    });

    el.rulePillOverflow.addEventListener('click', openSettingsModal);
    el.rulePillSplit.addEventListener('click', openSettingsModal);
    el.rulePillMerge.addEventListener('click', openSettingsModal);
    el.skinPillBtn.addEventListener('click', cycleSkin);

    el.splitBtn.addEventListener('click', () => {
      if (game.animating || game.gameOver || !isHumanTurn() || getCurrentRedistributeOptions().length === 0) return;
      game.splitOpen = !game.splitOpen;
      sound.select();
      renderArena();
    });

    el.splitCloseBtn.addEventListener('click', () => {
      game.splitOpen = false;
      renderArena();
    });

    el.splitBackdrop.addEventListener('click', () => {
      game.splitOpen = false;
      renderArena();
    });

    el.undoBtn.addEventListener('click', undoMove);
    el.restartBtn.addEventListener('click', () => {
      sound.select();
      startNewGame();
    });

    el.resultRematchBtn.addEventListener('click', () => {
      sound.select();
      startNewGame();
    });
    el.resultCloseBtn.addEventListener('click', () => {
      el.resultModal.classList.add('hidden');
    });

    el.rulesBtn.addEventListener('click', () => el.rulesModal.classList.remove('hidden'));
    el.rulesCloseBtn.addEventListener('click', () => el.rulesModal.classList.add('hidden'));
    el.rulesOkBtn.addEventListener('click', () => el.rulesModal.classList.add('hidden'));
    el.rulesModal.addEventListener('click', (e) => {
      if (e.target === el.rulesModal) el.rulesModal.classList.add('hidden');
    });

    el.settingsBtn.addEventListener('click', openSettingsModal);
    el.settingsCloseBtn.addEventListener('click', () => el.settingsModal.classList.add('hidden'));
    el.settingsModal.addEventListener('click', (e) => {
      if (e.target === el.settingsModal) el.settingsModal.classList.add('hidden');
    });

    el.skinCards.forEach((card) => {
      card.addEventListener('click', () => {
        pendingSkin = card.dataset.skin;
        // Apply skin immediately so user sees live change without restarting match
        persisted.skin = pendingSkin;
        savePersisted();
        sound.select();
        renderSkinPreviews();
        renderArena();
      });
    });

    el.settingsApplyBtn.addEventListener('click', () => {
      const selectedRadio = document.querySelector('input[name="overflow-mode"]:checked');
      const nextOverflow = selectedRadio ? selectedRadio.value : 'cutoff';
      const nextSplit = el.settingAllowSplit.checked;
      const nextMerge = el.settingAllowMerge.checked;
      const rulesChanged =
        nextOverflow !== persisted.rules.overflowMode ||
        nextSplit !== persisted.rules.allowSplit ||
        nextMerge !== persisted.rules.allowMerge;

      persisted.rules.overflowMode = nextOverflow;
      persisted.rules.allowSplit = nextSplit;
      persisted.rules.allowMerge = nextMerge;
      persisted.skin = pendingSkin;
      savePersisted();
      el.settingsModal.classList.add('hidden');
      sound.select();

      if (rulesChanged) {
        startNewGame();
      } else {
        renderArena();
      }
    });

    el.resetStatsBtn.addEventListener('click', () => {
      persisted.stats = structuredClone(DEFAULT_PERSISTED.stats);
      savePersisted();
      sound.select();
      renderHeaderControls();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        el.rulesModal.classList.add('hidden');
        el.settingsModal.classList.add('hidden');
        el.resultModal.classList.add('hidden');
        if (game.splitOpen) {
          game.splitOpen = false;
          renderArena();
        }
      }
    });
  }

  // ==================== INIT ====================
  bindEvents();
  startNewGame();

  // Register Service Worker for offline play & iPhone PWA support
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();
