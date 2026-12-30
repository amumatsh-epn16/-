(() => {
  'use strict';

  const STORAGE_KEY = 'domino_gate_state_v1';

  const TEMPLATES = {
    'morning-study': {
      name: '朝の韓国語 → 筋トレ',
      ifTrigger: '朝起きたら（スマホを触ったら）',
      enemy: 'SNS・動画を見る',
      steps: [
        { title: '韓国語単語帳を開く', minutes: 3, hint: '1ページだけでも開けば勝ち！' },
        { title: 'そのまま筋トレする', minutes: 3, hint: 'まず腕立て・スクワット1回でOK' },
      ],
    },
    'return-home': {
      name: '帰宅の着替え → 片付け',
      ifTrigger: '家に帰って玄関のドアを閉めたら',
      enemy: 'ソファでスマホをダラダラ見る',
      steps: [
        { title: 'そのまま部屋着に着替える', minutes: 2, hint: '座る前に一気に済ませる' },
        { title: '机の上を5分だけ片付ける', minutes: 5, hint: 'ゴミを1個捨てるだけでもOK' },
      ],
    },
    'night-stretch': {
      name: '夜の歯磨き → ストレッチ',
      ifTrigger: '夜の歯磨きが終わったら',
      enemy: 'ベッドに入って動画を見続ける',
      steps: [
        { title: '床に座って深呼吸＆前屈', minutes: 2, hint: '布団に入る前にマットへ直行' },
        { title: '明日の単語帳を枕元に置く', minutes: 1, hint: '明朝のハードルをゼロにする' },
      ],
    },
    'work-start': {
      name: 'PC作業のロケットスタート',
      ifTrigger: 'PCを開いてロック解除したら',
      enemy: 'ニュースやSNSを巡回する',
      steps: [
        { title: '一番大事なタスクのファイルを開く', minutes: 2, hint: 'まずは画面に出すだけ' },
        { title: 'タイマー5分で手を動かす', minutes: 5, hint: '5分やれば勝手にエンジンがかかる' },
      ],
    },
  };

  const DEBUG_PRESCRIPTIONS = {
    autopilot: {
      label: '無意識にSNSを開いて気づいたら時間が経ってた',
      fix: 'ロック画面タブで「警告壁紙」を作って設定しよう！さらにiPhone連携タブの「作戦A（アラーム停止で自動起動）」を1回だけ設定すれば、無意識の割り込みを強制ブロックできるよ。',
    },
    friction: {
      label: '単語帳や道具が手元になくて面倒だった',
      fix: '今夜寝る前に、スマホのすぐ隣（または充電器の上）に韓国語単語帳を置こう！物理距離を0cmにするだけで成功率が跳ね上がるよ。',
    },
    toobig: {
      label: '眠い・だるくて「今日は無理」と感じた',
      fix: 'Step 1のハードルを「単語を1個だけ読む」、Step 2を「スクワット1回だけ」まで極限まで下げよう！編集タブで合言葉を書き換えてみて。',
    },
    brokenchain: {
      label: 'Step 1はやったのに、Step 2を忘れた',
      fix: 'Step 1を始める前にこのアプリの「ドミノ開始」を押す癖をつけよう。Step 1完了と同時に8秒カウントでStep 2へ強制接続するから、忘れる隙がなくなるよ！',
    },
  };

  function getTodayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getDateKeyOffset(daysAgo) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function makeId() {
    return 'c_' + Math.random().toString(36).slice(2, 9);
  }

  function createDefaultState() {
    const firstId = makeId();
    return {
      soundOn: true,
      activeChainId: firstId,
      wallpaperStyle: 'paper',
      wallpaperHeadline: '',
      chains: [
        {
          id: firstId,
          ...structuredClone(TEMPLATES['morning-study']),
        },
      ],
      completions: {}, // { [chainId]: { [YYYY-MM-DD]: count } }
      debugLogs: [],   // [{ date, chainId, cause, fix }]
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      const parsed = JSON.parse(raw);
      if (!parsed.chains || parsed.chains.length === 0) return createDefaultState();
      return parsed;
    } catch {
      return createDefaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }

  let state = loadState();
  let runState = {
    mode: 'standby', // standby | running | transition | cleared
    stepIndex: 0,
    remainingSec: 180,
    paused: false,
    timerId: null,
    autoNextId: null,
    autoNextSec: 8,
  };
  let selectedDebugCause = null;

  // ==================== AUDIO SYNTH ====================
  let audioCtx = null;
  function playTone(freqs, duration = 0.12, type = 'triangle', gainPeak = 0.14) {
    if (!state.soundOn) return;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!audioCtx) audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      const now = audioCtx.currentTime;
      freqs.forEach((f, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(f, now + idx * 0.08);
        gain.gain.setValueAtTime(0.001, now + idx * 0.08);
        gain.gain.exponentialRampToValueAtTime(gainPeak, now + idx * 0.08 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + duration);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.08);
        osc.stop(now + idx * 0.08 + duration + 0.02);
      });
    } catch {
      // Ignore audio errors
    }
  }

  function soundStart() { playTone([440, 587], 0.13); }
  function soundStepDone() { playTone([523, 659, 784], 0.14); }
  function soundAllClear() { playTone([523, 659, 784, 1046], 0.24, 'sine', 0.18); }

  // ==================== CONFETTI ====================
  function launchConfetti() {
    const canvas = document.getElementById('confetti-canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const colors = ['#ff4d2e', '#ff2e63', '#22c55e', '#facc15', '#38bdf8', '#ffffff'];
    const particles = Array.from({ length: 90 }, () => ({
      x: canvas.width * (0.2 + Math.random() * 0.6),
      y: canvas.height * 0.25,
      vx: (Math.random() - 0.5) * 10,
      vy: -Math.random() * 11 - 4,
      size: Math.random() * 7 + 4,
      color: colors[Math.floor(Math.random() * colors.length)],
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      alpha: 1,
    }));

    let frame = 0;
    function tick() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = false;
      particles.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.32;
        p.rot += p.vrot;
        if (frame > 55) p.alpha -= 0.025;
        if (p.alpha > 0 && p.y < canvas.height + 30) {
          alive = true;
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.alpha);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
          ctx.restore();
        }
      });
      frame++;
      if (alive && frame < 140) {
        requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    requestAnimationFrame(tick);
  }

  // ==================== HELPERS ====================
  function getActiveChain() {
    let found = state.chains.find((c) => c.id === state.activeChainId);
    if (!found) {
      found = state.chains[0];
      state.activeChainId = found.id;
    }
    return found;
  }

  function getChainCompletions(chainId) {
    return state.completions[chainId] || {};
  }

  function isDoneToday(chainId) {
    const map = getChainCompletions(chainId);
    return (map[getTodayKey()] || 0) > 0;
  }

  function getStreak(chainId) {
    const map = getChainCompletions(chainId);
    let streak = 0;
    let offset = map[getTodayKey()] ? 0 : 1;
    while (map[getDateKeyOffset(offset)]) {
      streak++;
      offset++;
    }
    return streak;
  }

  function getTotalWins(chainId) {
    const map = getChainCompletions(chainId);
    return Object.values(map).reduce((sum, n) => sum + (Number(n) || 0), 0);
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = String(Math.floor(s / 60)).padStart(2, '0');
    const r = String(s % 60).padStart(2, '0');
    return `${m}:${r}`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function clearAllTimers() {
    if (runState.timerId) {
      clearInterval(runState.timerId);
      runState.timerId = null;
    }
    if (runState.autoNextId) {
      clearInterval(runState.autoNextId);
      runState.autoNextId = null;
    }
  }

  // ==================== RENDER: GATE & STATS ====================
  function renderHeader() {
    const chain = getActiveChain();
    document.getElementById('header-streak').textContent = getStreak(chain.id);
    const onEl = document.getElementById('sound-svg-on');
    const offEl = document.getElementById('sound-svg-off');
    if (onEl && offEl) {
      onEl.classList.toggle('hidden', !state.soundOn);
      offEl.classList.toggle('hidden', state.soundOn);
    }
  }

  function renderChainSelector() {
    const select = document.getElementById('chain-select');
    select.innerHTML = '';
    state.chains.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      if (c.id === state.activeChainId) opt.selected = true;
      select.appendChild(opt);
    });
  }

  function renderGateViews() {
    const chain = getActiveChain();
    const standbyEl = document.getElementById('gate-standby');
    const runningEl = document.getElementById('gate-running');
    const transitionEl = document.getElementById('gate-transition');
    const clearedEl = document.getElementById('gate-cleared');

    standbyEl.classList.add('hidden');
    runningEl.classList.add('hidden');
    transitionEl.classList.add('hidden');
    clearedEl.classList.add('hidden');

    if (runState.mode === 'standby') {
      standbyEl.classList.remove('hidden');
      document.getElementById('gate-enemy-text').textContent = chain.enemy || 'スマホをダラダラ見る';
      document.getElementById('gate-if-text').textContent = chain.ifTrigger;

      const listEl = document.getElementById('gate-steps-preview');
      listEl.innerHTML = '';
      chain.steps.forEach((step, idx) => {
        const div = document.createElement('div');
        div.className = 'domino-item' + (idx === 0 ? ' first-domino' : '');
        div.innerHTML = `
          <div class="domino-num">0${idx + 1}</div>
          <div class="domino-info">
            <span class="domino-title">${escapeHtml(step.title)}</span>
            <span class="domino-meta">${step.minutes}分${step.hint ? ' / ' + escapeHtml(step.hint) : ''}</span>
          </div>
        `;
        listEl.appendChild(div);
      });

      const firstTitle = chain.steps[0]?.title || 'Step 1';
      document.getElementById('start-domino-label').textContent = `「${firstTitle}」を始める`;
    } else if (runState.mode === 'running') {
      runningEl.classList.remove('hidden');
      const total = chain.steps.length;
      const step = chain.steps[runState.stepIndex];
      document.getElementById('running-step-badge').textContent = `STEP ${runState.stepIndex + 1} / ${total}`;
      document.getElementById('running-progress-fill').style.width = `${((runState.stepIndex + 1) / total) * 100}%`;
      document.getElementById('running-step-title').textContent = step.title;
      document.getElementById('running-step-hint').textContent = step.hint || 'まずは1分だけでも手を動かせば勝ち！';
      document.getElementById('timer-display').textContent = formatMMSS(runState.remainingSec);
      document.getElementById('timer-pause-btn').textContent = runState.paused ? '再開' : '一時停止';

      const nextStep = chain.steps[runState.stepIndex + 1];
      const teaserEl = document.getElementById('next-domino-teaser');
      if (nextStep) {
        teaserEl.classList.remove('hidden');
        document.getElementById('next-teaser-title').textContent = `${nextStep.title}`;
        document.getElementById('complete-step-label').textContent = '完了して次へ進む';
      } else {
        teaserEl.classList.add('hidden');
        document.getElementById('complete-step-label').textContent = 'すべてのステップを完了';
      }
    } else if (runState.mode === 'transition') {
      transitionEl.classList.remove('hidden');
      const prevNum = runState.stepIndex;
      const nextStep = chain.steps[runState.stepIndex];
      document.getElementById('transition-done-msg').textContent = `Step ${prevNum} 突破！その勢いのまま！`;
      document.getElementById('transition-next-badge').textContent = `STEP ${runState.stepIndex + 1} / ${chain.steps.length}`;
      document.getElementById('transition-next-title').textContent = nextStep.title;
      document.getElementById('transition-next-hint').textContent = nextStep.hint || '最初の1秒だけ動こう！';
      document.getElementById('go-next-step-label').textContent = `今すぐ「${nextStep.title}」を開始`;
      document.getElementById('auto-next-seconds').textContent = runState.autoNextSec;
    } else if (runState.mode === 'cleared') {
      clearedEl.classList.remove('hidden');
      document.getElementById('cleared-streak').textContent = `${getStreak(chain.id)}日`;
      document.getElementById('cleared-total').textContent = `${getTotalWins(chain.id)}回`;
    }
  }

  function renderHistory() {
    const chain = getActiveChain();
    const map = getChainCompletions(chain.id);
    const strip = document.getElementById('week-strip');
    strip.innerHTML = '';

    const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
    for (let i = 6; i >= 0; i--) {
      const key = getDateKeyOffset(i);
      const d = new Date();
      d.setDate(d.getDate() - i);
      const done = Boolean(map[key]);
      const cell = document.createElement('div');
      cell.className = 'day-cell' + (i === 0 ? ' today' : '') + (done ? ' done' : '');
      cell.innerHTML = `
        <span>${weekdays[d.getDay()]}</span>
        <span class="day-dot"></span>
        <span>${d.getDate()}</span>
      `;
      strip.appendChild(cell);
    }

    document.getElementById('total-wins-label').textContent = `通算 ${getTotalWins(chain.id)} 回制覇`;

    const lastDebug = [...state.debugLogs].reverse().find((l) => l.chainId === chain.id);
    const debugBox = document.getElementById('last-debug-box');
    if (lastDebug) {
      debugBox.classList.remove('hidden');
      document.getElementById('last-debug-date').textContent = lastDebug.date;
      document.getElementById('last-debug-cause').textContent = `敗因：${lastDebug.cause}`;
      document.getElementById('last-debug-fix').textContent = `対策：${lastDebug.fix}`;
    } else {
      debugBox.classList.add('hidden');
    }
  }

  // ==================== DOMINO EXECUTION LOGIC ====================
  function startStep(index) {
    clearAllTimers();
    const chain = getActiveChain();
    const step = chain.steps[index];
    if (!step) return finishChain();

    runState.mode = 'running';
    runState.stepIndex = index;
    runState.remainingSec = Math.max(1, Number(step.minutes) || 3) * 60;
    runState.paused = false;

    soundStart();
    renderGateViews();

    runState.timerId = setInterval(() => {
      if (runState.paused) return;
      if (runState.remainingSec > 0) {
        runState.remainingSec--;
        document.getElementById('timer-display').textContent = formatMMSS(runState.remainingSec);
        if (runState.remainingSec === 0) {
          soundStepDone();
          showToast('タイマー終了！完了ボタンを押して次へ進もう');
        }
      }
    }, 1000);
  }

  function completeCurrentStep() {
    clearAllTimers();
    const chain = getActiveChain();
    const nextIdx = runState.stepIndex + 1;

    if (nextIdx >= chain.steps.length) {
      finishChain();
      return;
    }

    soundStepDone();
    runState.mode = 'transition';
    runState.stepIndex = nextIdx;
    runState.autoNextSec = 8;
    renderGateViews();

    runState.autoNextId = setInterval(() => {
      runState.autoNextSec--;
      const secEl = document.getElementById('auto-next-seconds');
      if (secEl) secEl.textContent = runState.autoNextSec;
      if (runState.autoNextSec <= 0) {
        startStep(runState.stepIndex);
      }
    }, 1000);
  }

  function finishChain() {
    clearAllTimers();
    const chain = getActiveChain();
    const today = getTodayKey();
    if (!state.completions[chain.id]) state.completions[chain.id] = {};
    state.completions[chain.id][today] = (state.completions[chain.id][today] || 0) + 1;
    saveState();

    runState.mode = 'cleared';
    soundAllClear();
    launchConfetti();
    renderHeader();
    renderGateViews();
    renderHistory();
  }

  // ==================== WALLPAPER RENDERER ====================
  function wrapCanvasText(ctx, text, maxWidth) {
    const chars = Array.from(text);
    const lines = [];
    let current = '';
    for (const ch of chars) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function renderWallpaper() {
    const canvas = document.getElementById('wallpaper-canvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const chain = getActiveChain();
    const style = state.wallpaperStyle || 'paper';

    const themes = {
      paper: {
        darkClock: false,
        bgTop: '#f7f7f5',
        bgBottom: '#efefec',
        accent: '#ea580c',
        cardBg: '#ffffff',
        cardBorder: '#18181b',
        subCardBg: '#ffffff',
        subCardBorder: '#e4e4e0',
        ifBg: 'transparent',
        text: '#18181b',
        muted: '#71717a',
        numBgFirst: '#18181b',
        numTextFirst: '#ffffff',
        numBgSub: '#f3f3f0',
        numTextSub: '#71717a',
        badge: 'IF-THEN ROUTINE',
        defaultHeadline: 'スマホを見る前に、まずこれ。',
      },
      ink: {
        darkClock: true,
        bgTop: '#141416',
        bgBottom: '#0c0c0e',
        accent: '#f4f4f5',
        cardBg: '#1f1f23',
        cardBorder: '#52525b',
        subCardBg: '#18181b',
        subCardBorder: '#27272a',
        ifBg: 'transparent',
        text: '#fafafa',
        muted: '#a1a1aa',
        numBgFirst: '#fafafa',
        numTextFirst: '#141416',
        numBgSub: '#27272a',
        numTextSub: '#a1a1aa',
        badge: 'IF-THEN ROUTINE',
        defaultHeadline: 'スマホを見る前に、まずこれ。',
      },
      sand: {
        darkClock: false,
        bgTop: '#f5f0e6',
        bgBottom: '#ebe3d5',
        accent: '#b45309',
        cardBg: '#fbf9f5',
        cardBorder: '#c2b59f',
        subCardBg: 'rgba(251, 249, 245, 0.75)',
        subCardBorder: '#ddd4c5',
        ifBg: 'transparent',
        text: '#292524',
        muted: '#78716c',
        numBgFirst: '#292524',
        numTextFirst: '#fbf9f5',
        numBgSub: '#ece6da',
        numTextSub: '#78716c',
        badge: 'MORNING PROTOCOL',
        defaultHeadline: '最初の1分だけでいい。',
      },
      sage: {
        darkClock: false,
        bgTop: '#edf2ee',
        bgBottom: '#e1eae3',
        accent: '#15803d',
        cardBg: '#f9fbf9',
        cardBorder: '#9cb5a2',
        subCardBg: 'rgba(249, 251, 249, 0.78)',
        subCardBorder: '#d1dfd4',
        ifBg: 'transparent',
        text: '#1c2b21',
        muted: '#5c7363',
        numBgFirst: '#1c2b21',
        numTextFirst: '#f9fbf9',
        numBgSub: '#e4ede6',
        numTextSub: '#5c7363',
        badge: 'DAILY START',
        defaultHeadline: '考える前に、1つ目を始める。',
      },
    };

    const t = themes[style] || themes.paper;
    const frame = document.querySelector('.iphone-frame');
    if (frame) frame.classList.toggle('dark-clock', Boolean(t.darkClock));

    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, t.bgTop);
    grad.addColorStop(1, t.bgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    let y = 920;
    const padX = 96;
    const contentW = W - padX * 2;

    // Eyebrow IF
    ctx.textAlign = 'left';
    ctx.font = '700 32px -apple-system, "Hiragino Sans", sans-serif';
    ctx.fillStyle = t.muted;
    ctx.fillText(`IF  ${chain.ifTrigger}`, padX, y);
    y += 88;

    // Headline
    const headline = (state.wallpaperHeadline || '').trim() || t.defaultHeadline;
    ctx.font = '700 64px -apple-system, "Hiragino Sans", sans-serif';
    ctx.fillStyle = t.text;
    const headlineLines = wrapCanvasText(ctx, headline, contentW);
    headlineLines.slice(0, 2).forEach((line) => {
      ctx.fillText(line, padX, y);
      y += 84;
    });

    y += 42;

    // Steps cards (editorial clean)
    const maxSteps = Math.min(chain.steps.length, 4);
    for (let i = 0; i < maxSteps; i++) {
      const step = chain.steps[i];
      const boxH = 192;
      drawRoundedRect(ctx, padX, y, contentW, boxH, 30);
      ctx.fillStyle = i === 0 ? t.cardBg : t.subCardBg;
      ctx.fill();
      ctx.strokeStyle = i === 0 ? t.cardBorder : t.subCardBorder;
      ctx.lineWidth = i === 0 ? 4 : 2.5;
      ctx.stroke();

      drawRoundedRect(ctx, padX + 34, y + 52, 84, 84, 22);
      ctx.fillStyle = i === 0 ? t.numBgFirst : t.numBgSub;
      ctx.fill();

      ctx.textAlign = 'center';
      ctx.font = '700 36px -apple-system, sans-serif';
      ctx.fillStyle = i === 0 ? t.numTextFirst : t.numTextSub;
      ctx.fillText(`0${i + 1}`, padX + 76, y + 107);

      ctx.textAlign = 'left';
      ctx.font = '700 46px -apple-system, "Hiragino Sans", sans-serif';
      ctx.fillStyle = t.text;
      const titleLine = wrapCanvasText(ctx, step.title, contentW - 180)[0] || '';
      ctx.fillText(titleLine, padX + 148, y + 92);

      ctx.font = '500 32px -apple-system, "Hiragino Sans", sans-serif';
      ctx.fillStyle = t.muted;
      const subText = step.hint ? `${step.minutes}分 / ${step.hint}` : `${step.minutes}分`;
      const subLine = wrapCanvasText(ctx, subText, contentW - 180)[0] || '';
      ctx.fillText(subLine, padX + 148, y + 144);

      y += boxH + 30;
    }

    ctx.textAlign = 'left';
    ctx.font = '600 28px -apple-system, sans-serif';
    ctx.fillStyle = t.muted;
    ctx.fillText('DOMINO', padX, H - 150);
  }

  // ==================== EDITOR RENDERER ====================
  function renderEditor() {
    const chain = getActiveChain();
    document.getElementById('edit-name').value = chain.name;
    document.getElementById('edit-if').value = chain.ifTrigger;
    document.getElementById('edit-enemy').value = chain.enemy || '';

    const container = document.getElementById('edit-steps-list');
    container.innerHTML = '';

    chain.steps.forEach((step, idx) => {
      const card = document.createElement('div');
      card.className = 'edit-step-card';
      card.innerHTML = `
        <div class="edit-step-top">
          <span class="step-badge">STEP ${idx + 1}</span>
          ${chain.steps.length > 1 ? `<button type="button" class="remove-step-btn" data-remove="${idx}">削除</button>` : ''}
        </div>
        <div class="edit-step-grid">
          <input type="text" class="text-input step-title-input" value="${escapeAttr(step.title)}" placeholder="やる行動（例：韓国語単語帳を開く）" />
          <input type="number" class="text-input step-min-input" min="1" max="120" value="${step.minutes}" title="目安分数" />
        </div>
        <input type="text" class="text-input step-hint-input" value="${escapeAttr(step.hint || '')}" placeholder="ハードルを下げる合言葉（例：1ページだけでOK）" />
      `;
      container.appendChild(card);
    });

    container.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-remove'));
        chain.steps.splice(idx, 1);
        renderEditor();
      });
    });

    document.getElementById('delete-chain-btn').classList.toggle('hidden', state.chains.length <= 1);
  }

  function renderGuideUrl() {
    const input = document.getElementById('gate-url-input');
    const warn = document.getElementById('local-url-warning');
    const url = new URL(window.location.href);
    url.searchParams.set('gate', '1');
    input.value = url.toString();

    if (window.location.protocol === 'file:') {
      warn.textContent = '※ 今はPC内のファイルとして開いているよ。iPhoneのショートカットで使うには、このフォルダを Netlify Drop や GitHub Pages に無料公開して、その https:// URL を使ってね！';
    } else {
      warn.textContent = 'このURLをiPhoneのショートカット「URLを開く」に貼るだけでOK！';
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function escapeAttr(str) {
    return escapeHtml(str).replaceAll("'", '&#39;');
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Bottom nav tabs
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-tab');
        document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(targetId).classList.add('active');

        if (targetId === 'tab-wallpaper') renderWallpaper();
        if (targetId === 'tab-editor') renderEditor();
        if (targetId === 'tab-guide') renderGuideUrl();
      });
    });

    // Sound toggle
    document.getElementById('sound-toggle').addEventListener('click', () => {
      state.soundOn = !state.soundOn;
      saveState();
      renderHeader();
      if (state.soundOn) soundStart();
      showToast(state.soundOn ? '効果音オン' : '効果音オフ');
    });

    // Chain select
    document.getElementById('chain-select').addEventListener('change', (e) => {
      clearAllTimers();
      state.activeChainId = e.target.value;
      saveState();
      runState.mode = isDoneToday(state.activeChainId) ? 'cleared' : 'standby';
      renderAll();
    });

    // Quick reset today (for testing)
    document.getElementById('quick-reset-today').addEventListener('click', () => {
      clearAllTimers();
      runState.mode = 'standby';
      renderGateViews();
      showToast('ゲート待機画面に戻したよ');
    });

    // Start domino
    document.getElementById('start-domino-btn').addEventListener('click', () => startStep(0));

    // Running controls
    document.getElementById('timer-pause-btn').addEventListener('click', () => {
      runState.paused = !runState.paused;
      document.getElementById('timer-pause-btn').textContent = runState.paused ? '再開' : '一時停止';
    });

    document.getElementById('timer-plus-btn').addEventListener('click', () => {
      runState.remainingSec += 60;
      document.getElementById('timer-display').textContent = formatMMSS(runState.remainingSec);
    });

    document.getElementById('complete-step-btn').addEventListener('click', completeCurrentStep);

    document.getElementById('cancel-run-btn').addEventListener('click', () => {
      clearAllTimers();
      runState.mode = 'standby';
      renderGateViews();
    });

    // Transition immediate start
    document.getElementById('go-next-step-btn').addEventListener('click', () => {
      startStep(runState.stepIndex);
    });

    // Cleared actions
    document.getElementById('copy-share-btn').addEventListener('click', async () => {
      const chain = getActiveChain();
      const stepsText = chain.steps.map((s) => s.title).join(' → ');
      const text = `誘惑に勝ってドミノ制覇🔥 連続${getStreak(chain.id)}日目！\nIF: ${chain.ifTrigger}\nTHEN: ${stepsText}\n#IfThenドミノ #習慣化`;
      try {
        await navigator.clipboard.writeText(text);
        showToast('達成報告をコピーしたよ！SNSに貼ってみて');
      } catch {
        prompt('以下をコピーして使ってね：', text);
      }
    });

    document.getElementById('run-again-btn').addEventListener('click', () => {
      runState.mode = 'standby';
      renderGateViews();
    });

    // Slip Debugger Modal
    const modal = document.getElementById('slip-modal');
    document.getElementById('open-slip-btn').addEventListener('click', () => {
      selectedDebugCause = null;
      document.querySelectorAll('.debug-choice').forEach((b) => b.classList.remove('selected'));
      document.getElementById('debug-prescription').classList.add('hidden');
      modal.classList.remove('hidden');
    });

    document.getElementById('close-slip-modal').addEventListener('click', () => modal.classList.add('hidden'));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });

    document.querySelectorAll('.debug-choice').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedDebugCause = btn.getAttribute('data-cause');
        document.querySelectorAll('.debug-choice').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        const info = DEBUG_PRESCRIPTIONS[selectedDebugCause];
        document.getElementById('prescription-text').textContent = info.fix;
        document.getElementById('debug-prescription').classList.remove('hidden');
      });
    });

    document.getElementById('save-debug-btn').addEventListener('click', () => {
      if (!selectedDebugCause) return;
      const chain = getActiveChain();
      const info = DEBUG_PRESCRIPTIONS[selectedDebugCause];
      state.debugLogs.push({
        date: getTodayKey(),
        chainId: chain.id,
        cause: info.label,
        fix: info.fix,
      });
      saveState();
      modal.classList.add('hidden');
      renderHistory();
      showToast('敗因デバッグを保存したよ！明日リベンジしよう');
    });

    // Wallpaper Maker
    document.querySelectorAll('.style-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.wallpaperStyle = btn.getAttribute('data-style');
        saveState();
        document.querySelectorAll('.style-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderWallpaper();
      });
    });

    const headlineInput = document.getElementById('wp-headline');
    headlineInput.value = state.wallpaperHeadline || '';
    headlineInput.addEventListener('input', (e) => {
      state.wallpaperHeadline = e.target.value;
      saveState();
      renderWallpaper();
    });

    document.getElementById('download-wallpaper-btn').addEventListener('click', () => {
      renderWallpaper();
      const canvas = document.getElementById('wallpaper-canvas');
      const link = document.createElement('a');
      link.download = `domino-gate-wallpaper-${state.wallpaperStyle}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      showToast('ロック画面画像を保存したよ！');
    });

    // Editor
    document.getElementById('add-step-btn').addEventListener('click', () => {
      const chain = getActiveChain();
      if (chain.steps.length >= 5) {
        showToast('ドミノは最大5つまで！小さく保つのがコツだよ');
        return;
      }
      collectEditorStepsInto(chain);
      chain.steps.push({ title: '', minutes: 3, hint: '' });
      renderEditor();
    });

    document.getElementById('save-chain-btn').addEventListener('click', () => {
      const chain = getActiveChain();
      const name = document.getElementById('edit-name').value.trim() || 'マイ・ドミノ';
      const ifTrigger = document.getElementById('edit-if').value.trim() || '朝起きたら';
      const enemy = document.getElementById('edit-enemy').value.trim() || 'スマホを見ちゃう';

      collectEditorStepsInto(chain);
      const validSteps = chain.steps.filter((s) => s.title.trim().length > 0);
      if (validSteps.length === 0) {
        showToast('行動（THEN）を1つ以上入力してね');
        return;
      }

      chain.name = name;
      chain.ifTrigger = ifTrigger;
      chain.enemy = enemy;
      chain.steps = validSteps;
      saveState();
      renderAll();
      showToast('ルートを保存したよ！');
    });

    document.getElementById('new-chain-btn').addEventListener('click', () => {
      const newChain = {
        id: makeId(),
        name: '新しいルート',
        ifTrigger: '〇〇したら',
        enemy: 'スマホを見ちゃう',
        steps: [
          { title: '最初の1分アクション', minutes: 2, hint: 'まずは1回だけやる' },
        ],
      };
      state.chains.push(newChain);
      state.activeChainId = newChain.id;
      saveState();
      renderAll();
      showToast('新しいルートを追加したよ');
    });

    document.getElementById('delete-chain-btn').addEventListener('click', () => {
      if (state.chains.length <= 1) return;
      state.chains = state.chains.filter((c) => c.id !== state.activeChainId);
      state.activeChainId = state.chains[0].id;
      saveState();
      runState.mode = 'standby';
      renderAll();
      showToast('ルートを削除したよ');
    });

    document.querySelectorAll('.template-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-template');
        const tpl = TEMPLATES[key];
        if (!tpl) return;
        const created = { id: makeId(), ...structuredClone(tpl) };
        state.chains.push(created);
        state.activeChainId = created.id;
        saveState();
        runState.mode = 'standby';
        renderAll();
        showToast(`「${tpl.name}」を追加したよ！`);
      });
    });

    // Guide URL copy
    document.getElementById('copy-url-btn').addEventListener('click', async () => {
      const val = document.getElementById('gate-url-input').value;
      try {
        await navigator.clipboard.writeText(val);
        showToast('URLをコピーしたよ！');
      } catch {
        prompt('このURLをコピーしてね：', val);
      }
    });
  }

  function collectEditorStepsInto(chain) {
    const cards = document.querySelectorAll('#edit-steps-list .edit-step-card');
    const updated = [];
    cards.forEach((card) => {
      updated.push({
        title: card.querySelector('.step-title-input').value.trim(),
        minutes: Math.max(1, Number(card.querySelector('.step-min-input').value) || 3),
        hint: card.querySelector('.step-hint-input').value.trim(),
      });
    });
    if (updated.length > 0) chain.steps = updated;
  }

  function renderAll() {
    renderHeader();
    renderChainSelector();
    renderGateViews();
    renderHistory();
    renderEditor();
    renderWallpaper();
    renderGuideUrl();

    // Sync active style chip
    document.querySelectorAll('.style-chip').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-style') === state.wallpaperStyle);
    });
  }

  // ==================== INIT ====================
  function init() {
    const chain = getActiveChain();
    const params = new URLSearchParams(window.location.search);
    if (params.get('gate') === '1' && isDoneToday(chain.id)) {
      runState.mode = 'cleared';
    } else if (isDoneToday(chain.id)) {
      runState.mode = 'cleared';
    } else {
      runState.mode = 'standby';
    }

    bindEvents();
    renderAll();
  }

  init();
})();
