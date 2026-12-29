/* ============================================================================
   BEACON-PRISM PANTOGRAPH
   Complete 2D Coastal Lighthouse Optical Drafting & Resource Management Game
   ============================================================================ */

(() => {
  "use strict";

  // ==================== CONSTANTS & GEOMETRY ====================
  const CANVAS_W = 1280;
  const CANVAS_H = 720;

  // True geometric pantograph anchor & blueprint table geometry
  const ANCHOR = { x: 55, y: 360 };
  const BP_BOX = { x: 186, y: 276, w: 168, h: 168 };
  const BP_CENTER = { x: BP_BOX.x + BP_BOX.w / 2, y: BP_BOX.y + BP_BOX.h / 2 }; // (270, 360)
  const BP_HALF = 64; // Blueprint coordinate scale: [-1, 1] -> ±64px around center
  const ARM_LEN = 468; // Each main pantograph arm (O->C and C->B); 2*L = 936 > maxDist (~859)

  // Giant projection wall frame on the right-center coastal bulkhead
  const WALL_BOX = { x: 392, y: 112, w: 526, h: 496 };

  // Available mechanical ratios & continuous configurable range
  const SCALE_RATIOS = [2.0, 2.5, 3.0];
  const MIN_SCALE_RATIO = 2.0;
  const MAX_SCALE_RATIO = 3.0;

  // Exact timestamp-based delay for Level 2 trailing shadow (ms)
  const SHADOW_DELAY_MS = 3000;

  // LocalStorage key for unlocking Level 2
  const STORAGE_UNLOCK_KEY = "beacon_prism_l2_unlocked_v1";

  // ==================== AUDIO ENGINE (PROCEDURAL WEB AUDIO) ====================
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.oceanGain = null;
      this.lastTraceTick = 0;
      this.lastWarnTick = 0;
    }

    unlock() {
      if (this.muted) return;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this._initOcean();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => { });
      }
    }

    _initOcean() {
      if (!this.ctx) return;
      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 3;
      const buffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        data[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = data[i];
        data[i] *= 0.85;
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 260;

      const gain = this.ctx.createGain();
      gain.gain.value = this.muted ? 0 : 0.08;

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      noise.start();
      this.oceanGain = gain;
    }

    setMuted(muted) {
      this.muted = muted;
      if (this.oceanGain && this.ctx) {
        this.oceanGain.gain.setTargetAtTime(muted ? 0 : 0.08, this.ctx.currentTime, 0.08);
      }
    }

    playTone(freq, dur = 0.12, type = "sine", vol = 0.08, slideTo = null) {
      if (this.muted || !this.ctx || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + dur);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    playTraceChime(progressFrac) {
      const now = performance.now();
      if (now - this.lastTraceTick < 75) return;
      this.lastTraceTick = now;
      const base = 420 + progressFrac * 440;
      this.playTone(base, 0.09, "triangle", 0.055, base * 1.04);
    }

    playWaypoint() {
      this.playTone(587.33, 0.18, "triangle", 0.09);
      setTimeout(() => this.playTone(880, 0.24, "sine", 0.08), 55);
    }

    playRatioShift(matched) {
      this.playTone(matched ? 520 : 260, 0.11, "square", 0.04, matched ? 660 : 210);
      if (matched) {
        setTimeout(() => this.playTone(784, 0.22, "sine", 0.075), 45);
      }
    }

    playStageShift() {
      this.playTone(220, 0.45, "sawtooth", 0.04, 165);
      setTimeout(() => this.playTone(440, 0.3, "triangle", 0.08), 110);
      setTimeout(() => this.playTone(659.25, 0.4, "sine", 0.09), 220);
    }

    playFogWarning() {
      const now = performance.now();
      if (now - this.lastWarnTick < 320) return;
      this.lastWarnTick = now;
      this.playTone(170, 0.14, "sine", 0.05, 130);
    }

    playWin() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => {
        setTimeout(() => this.playTone(n, 0.55, "triangle", 0.09), i * 100);
      });
    }

    playLose(isShadow) {
      if (isShadow) {
        this.playTone(190, 0.5, "sawtooth", 0.075, 58);
        setTimeout(() => this.playTone(130, 0.55, "triangle", 0.08, 45), 90);
      } else {
        this.playTone(260, 0.45, "triangle", 0.07, 130);
        setTimeout(() => this.playTone(180, 0.6, "sine", 0.07, 90), 160);
      }
    }
  }

  // ==================== BLUEPRINT DEFINITIONS ====================
  // Coordinates are normalized inside [-1, 1] x [-1, 1] mapped to BP_BOX
  function normToBp(nx, ny) {
    return {
      x: BP_CENTER.x + nx * BP_HALF,
      y: BP_CENTER.y + ny * BP_HALF,
    };
  }

  function buildBlueprintSegments(polylines, sampleSpacing = 5.5) {
    const segments = [];
    const waypoints = [];
    const seenWp = new Set();
    let totalSamples = 0;

    polylines.forEach((poly, polyIdx) => {
      for (let i = 0; i < poly.length; i++) {
        const pt = normToBp(poly[i][0], poly[i][1]);
        const key = `${Math.round(pt.x)},${Math.round(pt.y)}`;
        if (!seenWp.has(key)) {
          seenWp.add(key);
          waypoints.push({ x: pt.x, y: pt.y, reached: false });
        }
        if (i < poly.length - 1) {
          const p1 = normToBp(poly[i][0], poly[i][1]);
          const p2 = normToBp(poly[i + 1][0], poly[i + 1][1]);
          const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          const count = Math.max(2, Math.ceil(len / sampleSpacing));
          const samples = [];
          for (let s = 0; s <= count; s++) {
            const u = s / count;
            samples.push({
              x: p1.x + (p2.x - p1.x) * u,
              y: p1.y + (p2.y - p1.y) * u,
              traced: false,
            });
            totalSamples++;
          }
          segments.push({ p1, p2, samples, polyIdx });
        }
      }
    });

    return { segments, waypoints, totalSamples, tracedSamples: 0 };
  }

  const LEVELS = [
    {
      id: 1,
      name: "Harbor Calibration",
      subtitle: "Introduction Stage • Lighthouse Blueprint",
      timeLimit: 120, // Generous 2:00 intro clock to learn the scaling mechanic calmly
      requiredAccuracy: 60, // Minimum accuracy required to pass Level 1
      initialRatio: 2.0, // Starts offset so players immediately see & practice calibrating to 2.5x
      captureRadius: 14.5, // Forgiving intro capture radius
      playerSpeed: 152,
      mouseSpeed: 192,
      energyIdleDrain: 0.4, // Gentle drain so new players can experiment without rushing
      energyOffPathDrain: 2.0,
      energyOnPathDrain: 0.45,
      energyTraceGain: 0.8, // Accurate on-path tracing steadily replenishes energy
      energyRatioShiftCost: 0.8,
      energyWaypointGain: 9,
      fogActive: false, // No fog obstacles in Level 1
      shadowActive: false, // No shadow hazards in Level 1
      stages: [
        {
          label: "Lighthouse Schematic",
          targetRatio: 2.5,
          // Iconic geometric coastal lighthouse: foundation, tapered tower, cross-bands,
          // gallery deck, lantern cupola spire, and twin symmetric beacon light rays
          polylines: [
            // Tapered tower & foundation trapezoid
            [[-0.48, 0.78], [-0.26, -0.18], [0.26, -0.18], [0.48, 0.78], [-0.48, 0.78]],
            // Structural horizontal tower bands (classic lighthouse stripes)
            [[-0.40, 0.42], [0.40, 0.42]],
            [[-0.33, 0.12], [0.33, 0.12]],
            // Gallery overhang, lantern glass housing & pointed cupola spire
            [[-0.40, -0.18], [-0.22, -0.44], [0.0, -0.82], [0.22, -0.44], [0.40, -0.18]],
            [[-0.22, -0.44], [0.22, -0.44]],
            // Twin geometric beacon rays radiating from lantern core
            [[-0.86, -0.58], [0.0, -0.31], [0.86, -0.58]],
            [[-0.86, -0.14], [0.0, -0.31], [0.86, -0.14]],
          ],
        },
      ],
    },
    {
      id: 2,
      name: "Storm Refraction Finale",
      subtitle: "Tri-Stage Fresnel Storm Matrix",
      timeLimit: 60, // Tight 60s high-pressure finale clock
      requiredAccuracy: 72, // High precision required
      initialRatio: 2.0, // Forces immediate pantograph calibration under pressure
      captureRadius: 8.2, // Strict precision tolerance
      playerSpeed: 176,
      mouseSpeed: 226,
      energyIdleDrain: 1.8,
      energyOffPathDrain: 6.4,
      energyOnPathDrain: 1.35,
      energyTraceGain: 0.48,
      energyRatioShiftCost: 2.2,
      energyWaypointGain: 6,
      fogActive: true,
      shadowActive: true,
      stages: [
        {
          label: "Stage 1: Storm Octagram",
          targetRatio: 2.5,
          polylines: [
            // Outer compass diamond
            [[0.0, -0.88], [0.88, 0.0], [0.0, 0.88], [-0.88, 0.0], [0.0, -0.88]],
            // Inscribed square
            [[-0.62, -0.62], [0.62, -0.62], [0.62, 0.62], [-0.62, 0.62], [-0.62, -0.62]],
            // Intersecting diagonals & cardinal axes
            [[-0.62, -0.62], [0.62, 0.62]],
            [[0.62, -0.62], [-0.62, 0.62]],
            [[0.0, -0.88], [0.0, 0.88]],
            [[-0.88, 0.0], [0.88, 0.0]],
          ],
        },
        {
          label: "Stage 2: Twin-Prism Star",
          targetRatio: 3.0,
          polylines: [
            // Interlocking hexagram star
            [[-0.78, -0.45], [0.78, -0.45], [0.0, 0.86], [-0.78, -0.45]],
            [[0.0, -0.86], [0.78, 0.45], [-0.78, 0.45], [0.0, -0.86]],
            // Inner hexagonal prism core
            [[0.0, -0.45], [0.39, -0.22], [0.39, 0.22], [0.0, 0.45], [-0.39, 0.22], [-0.39, -0.22], [0.0, -0.45]],
            // Central vertical refraction axis
            [[0.0, -0.86], [0.0, 0.86]],
          ],
        },
        {
          label: "Stage 3: Beacon Core Lock",
          targetRatio: 2.0,
          polylines: [
            // Tight inner hourglass & outer diamond lock
            [[-0.72, -0.72], [0.72, -0.72], [-0.72, 0.72], [0.72, 0.72], [-0.72, -0.72]],
            [[0.0, -0.84], [0.56, 0.0], [0.0, 0.84], [-0.56, 0.0], [0.0, -0.84]],
          ],
        },
      ],
    },
  ];

  // ==================== DOM REFERENCES ====================
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const dom = {
    level: document.getElementById("hud-level"),
    status: document.getElementById("hud-status"),
    score: document.getElementById("hud-score"),
    cardTime: document.getElementById("card-time"),
    time: document.getElementById("hud-time"),
    progressText: document.getElementById("hud-progress-text"),
    progressBar: document.getElementById("hud-progress-bar"),
    accuracy: document.getElementById("hud-accuracy"),
    cardEnergy: document.getElementById("card-energy"),
    energyText: document.getElementById("hud-energy-text"),
    energyBar: document.getElementById("hud-energy-bar"),
    hazardStatus: document.getElementById("hud-hazard-status"),
    targetRatio: document.getElementById("hud-target-ratio"),
    ratioValue: document.getElementById("hud-ratio-value"),
    ratioSlider: document.getElementById("hud-ratio-slider"),
    ratioButtons: Array.from(document.querySelectorAll(".ratio-btn")),
    btnPause: document.getElementById("btn-pause"),
    btnPauseIcon: document.getElementById("btn-pause-icon"),
    btnRestart: document.getElementById("btn-restart"),
    btnMute: document.getElementById("btn-mute"),
    btnMuteIcon: document.getElementById("btn-mute-icon"),
    btnHelp: document.getElementById("btn-help"),
    overlayTitle: document.getElementById("overlay-title"),
    overlayPause: document.getElementById("overlay-pause"),
    overlayHelp: document.getElementById("overlay-help"),
    overlayWin: document.getElementById("overlay-win"),
    overlayLose: document.getElementById("overlay-lose"),
    btnStartL1: document.getElementById("btn-start-l1"),
    btnStartL2: document.getElementById("btn-start-l2"),
    btnTitleHelp: document.getElementById("btn-title-help"),
    btnTitleRestart: document.getElementById("btn-title-restart"),
    l2BtnLabel: document.getElementById("l2-btn-label"),
    btnResume: document.getElementById("btn-resume"),
    btnPauseRestart: document.getElementById("btn-pause-restart"),
    btnPauseMenu: document.getElementById("btn-pause-menu"),
    btnCloseHelp: document.getElementById("btn-close-help"),
    winBadge: document.getElementById("win-badge"),
    winHeading: document.getElementById("win-heading"),
    winMessage: document.getElementById("win-message"),
    winScore: document.getElementById("win-score"),
    winAccuracy: document.getElementById("win-accuracy"),
    winTime: document.getElementById("win-time"),
    winRank: document.getElementById("win-rank"),
    btnNextLevel: document.getElementById("btn-next-level"),
    btnWinReplay: document.getElementById("btn-win-replay"),
    btnWinMenu: document.getElementById("btn-win-menu"),
    loseBadge: document.getElementById("lose-badge"),
    loseHeading: document.getElementById("lose-heading"),
    loseReason: document.getElementById("lose-reason"),
    loseProgress: document.getElementById("lose-progress"),
    loseAccuracy: document.getElementById("lose-accuracy"),
    loseScore: document.getElementById("lose-score"),
    loseLevel: document.getElementById("lose-level"),
    btnLoseRestart: document.getElementById("btn-lose-restart"),
    btnLoseMenu: document.getElementById("btn-lose-menu"),
  };

  // ==================== SCENERY CACHE ====================
  const stars = Array.from({ length: 145 }, (_, i) => {
    const tier = i < 16 ? 2 : i < 56 ? 1 : 0; // hero, mid, dust
    return {
      x: Math.random() * CANVAS_W,
      y: Math.random() * (tier === 2 ? 250 : tier === 1 ? 340 : 410),
      r: tier === 2 ? 1.8 + Math.random() * 0.9 : tier === 1 ? 1.0 + Math.random() * 0.7 : 0.45 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      speed: 0.9 + Math.random() * 2.4,
      tier,
      tint: Math.random() < 0.25 ? "gold" : Math.random() < 0.65 ? "cyan" : "white",
    };
  });

  // Distant coastal village / harbor lights nestled along far shoreline
  const harborLights = [
    { x: 42, y: 461, r: 1.5, color: "#ffcf5c", phase: 0.4 },
    { x: 64, y: 463, r: 1.2, color: "#ffe8a3", phase: 1.8 },
    { x: 96, y: 460, r: 1.4, color: "#ffcf5c", phase: 2.9 },
    { x: 118, y: 464, r: 1.1, color: "#7fe9ff", phase: 0.9 },
    { x: 152, y: 462, r: 1.3, color: "#ffd97d", phase: 4.1 },
    { x: 318, y: 458, r: 1.4, color: "#ffcf5c", phase: 2.1 },
    { x: 342, y: 461, r: 1.1, color: "#ffe8a3", phase: 3.4 },
    { x: 944, y: 460, r: 1.3, color: "#ffd97d", phase: 1.1 },
    { x: 968, y: 457, r: 1.5, color: "#ffe8a3", phase: 2.6 },
    { x: 992, y: 461, r: 1.2, color: "#ffcf5c", phase: 4.7 },
    { x: 1024, y: 459, r: 1.4, color: "#7fe9ff", phase: 0.3 },
  ];

  // Coastal rock formations & sea stacks with surf foam baselines
  const rockClusters = [
    // Right lighthouse base & sea stacks
    { cx: 968, cy: 528, w: 72, h: 42, peaks: [[-36, 18], [-22, -6], [-4, -18], [14, -10], [28, -22], [38, 18]] },
    { cx: 1025, cy: 556, w: 86, h: 46, peaks: [[-42, 20], [-24, -14], [-8, -24], [12, -16], [30, -8], [44, 20]] },
    { cx: 938, cy: 598, w: 58, h: 32, peaks: [[-28, 16], [-12, -12], [6, -16], [22, -4], [30, 16]] },
    { cx: 1218, cy: 544, w: 112, h: 56, peaks: [[-54, 24], [-32, -8], [-12, -26], [16, -20], [38, -28], [58, 24]] },
    { cx: 1094, cy: 618, w: 104, h: 52, peaks: [[-50, 26], [-28, -10], [-6, -28], [20, -14], [42, -4], [54, 26]] },
    // Subtle foreground sea rocks near bottom-right corner
    { cx: 1236, cy: 658, w: 120, h: 68, peaks: [[-58, 36], [-34, -6], [-8, -32], [22, -18], [48, -12], [62, 36]] },
    // Small offshore reef rocks visible on the bay between pier and cliff
    { cx: 454, cy: 646, w: 68, h: 34, peaks: [[-34, 18], [-16, -10], [2, -18], [20, -6], [34, 18]] },
    { cx: 526, cy: 668, w: 46, h: 24, peaks: [[-22, 12], [-8, -10], [8, -8], [22, 12]] },
    { cx: 882, cy: 650, w: 74, h: 34, peaks: [[-36, 18], [-18, -12], [4, -20], [24, -8], [38, 18]] },
    // Far left rocky shoal peeking below horizon near pier
    { cx: 92, cy: 486, w: 66, h: 24, peaks: [[-32, 12], [-18, -6], [-2, -14], [16, -5], [32, 12]] },
  ];

  // Pre-shaped distant coastal sky lightning bolts (framed in open sky outside the Giant Wall)
  const lightningBolts = [
    {
      anchorX: 112,
      main: [[112, 18], [102, 74], [122, 122], [98, 188], [116, 248], [92, 326], [108, 396]],
      forks: [
        [[122, 122], [154, 168], [148, 214]],
        [[98, 188], [66, 232], [74, 276]],
        [[116, 248], [142, 294]],
      ],
    },
    {
      anchorX: 330,
      main: [[330, 12], [318, 68], [340, 118], [320, 174], [336, 236], [312, 308], [324, 386]],
      forks: [
        [[340, 118], [368, 166], [360, 206]],
        [[320, 174], [286, 224], [294, 266]],
      ],
    },
    {
      anchorX: 1018,
      main: [[1018, 14], [1002, 66], [1024, 118], [998, 178], [1016, 246], [992, 316], [1008, 404]],
      forks: [
        [[1024, 118], [1054, 164], [1046, 208]],
        [[998, 178], [964, 228], [974, 270]],
        [[1016, 246], [1042, 298]],
      ],
    },
  ];

  // Subtle floating sea-mist particles catching golden lighthouse beam scatter
  const mistMotes = Array.from({ length: 34 }, () => ({
    x: 400 + Math.random() * 880,
    y: 90 + Math.random() * 380,
    r: 1.0 + Math.random() * 2.2,
    speed: 6 + Math.random() * 14,
    phase: Math.random() * Math.PI * 2,
  }));

  const raindrops = Array.from({ length: 90 }, () => ({
    x: Math.random() * CANVAS_W,
    y: Math.random() * CANVAS_H,
    len: 12 + Math.random() * 18,
    speed: 440 + Math.random() * 260,
  }));

  // ==================== GAME STATE ====================
  const sound = new SoundEngine();

  let level2Unlocked = false;
  try {
    level2Unlocked = localStorage.getItem(STORAGE_UNLOCK_KEY) === "1";
  } catch (_) {
    level2Unlocked = false;
  }

  const state = {
    mode: "menu", // 'menu' | 'playing' | 'paused' | 'won' | 'lost'
    helpOpen: false,
    helpReturnMode: "menu",
    levelIndex: 0,
    stageIndex: 0,
    stagesData: [],
    ratio: 2.0,
    visualRatio: 2.0,
    player: { x: BP_CENTER.x, y: BP_CENTER.y, vx: 0, vy: 0, onPath: false, atBoundary: false },
    enlarged: { x: BP_CENTER.x, y: BP_CENTER.y }, // Simultaneous scaled Prism B point
    trailA: [], // Recent miniature tracing point trail [{ x, y, life }]
    trailB: [], // Recent enlarged point trail [{ x, y, life }]
    score: 0,
    timeLeft: 75,
    energy: 100,
    energyState: "steady", // 'steady' | 'gain' | 'drain' | 'low'
    energyGainFlash: 0,
    gameTimeMs: 0, // Monotonic playing clock (pauses cleanly!)
    ambientTime: 0,
    onPathFrames: 0,
    movingFrames: 0,
    accuracy: 100,
    combo: 0,
    inFog: false,
    shadow: { x: BP_CENTER.x, y: BP_CENTER.y, active: false, armed: false, dist: 999 },
    history: [], // Timestamped [{ t, x, y }]
    fogBands: [],
    particles: [],
    floatingTexts: [],
    screenShake: 0,
    stageFlash: 0,
    beamFlash: 0,
    loseType: "",
  };

  // Input state
  const keys = new Set();
  const pointer = { down: false, active: false, x: BP_CENTER.x, y: BP_CENTER.y, inside: false };

  // Restricts Tracing Node A inside BOTH the Miniature Blueprint Table (BP_BOX)
  // and the inverse-projected Giant Prism Wall (WALL_BOX) so neither Node A nor
  // Prism B can ever leave its playable drawing area at any scale ratio.
  function getPlayableBounds(ratio = state.ratio) {
    const bpPad = 10;
    const wallPad = 14;
    const safeRatio = Math.max(0.5, ratio);

    const minX = Math.max(BP_BOX.x + bpPad, ANCHOR.x + (WALL_BOX.x + wallPad - ANCHOR.x) / safeRatio);
    const maxX = Math.min(BP_BOX.x + BP_BOX.w - bpPad, ANCHOR.x + (WALL_BOX.x + WALL_BOX.w - wallPad - ANCHOR.x) / safeRatio);
    const minY = Math.max(BP_BOX.y + bpPad, ANCHOR.y + (WALL_BOX.y + wallPad - ANCHOR.y) / safeRatio);
    const maxY = Math.min(BP_BOX.y + BP_BOX.h - bpPad, ANCHOR.y + (WALL_BOX.y + WALL_BOX.h - wallPad - ANCHOR.y) / safeRatio);

    return { minX, maxX, minY, maxY };
  }

  function clampToPlayableArea(x, y, ratio = state.ratio) {
    const b = getPlayableBounds(ratio);
    const cx = Math.max(b.minX, Math.min(b.maxX, x));
    const cy = Math.max(b.minY, Math.min(b.maxY, y));
    return {
      x: cx,
      y: cy,
      clamped: cx !== x || cy !== y,
    };
  }

  function isPointInBox(px, py, box) {
    return px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h;
  }

  // ==================== INITIALIZATION & LEVEL SETUP ====================
  function loadLevel(levelIdx, startPlaying = true) {
    state.levelIndex = levelIdx;
    const def = LEVELS[levelIdx];
    state.stageIndex = 0;
    state.stagesData = def.stages.map((st) => ({
      label: st.label,
      targetRatio: st.targetRatio,
      ...buildBlueprintSegments(st.polylines),
    }));

    state.ratio = def.initialRatio;
    state.visualRatio = def.initialRatio;

    // Place player cleanly at the first vertex of the blueprint so orientation is instant
    const startPt = state.stagesData[0].segments[0].p1;
    state.player.x = startPt.x;
    state.player.y = startPt.y;
    state.player.vx = 0;
    state.player.vy = 0;
    state.player.onPath = false;
    state.player.atBoundary = false;
    state.enlarged = calculateEnlargedPoint(startPt.x, startPt.y, state.ratio);
    state.trailA = [];
    state.trailB = [];

    state.score = 0;
    state.timeLeft = def.timeLimit;
    state.energy = 100;
    state.energyState = "steady";
    state.energyGainFlash = 0;
    state.gameTimeMs = 0;
    state.onPathFrames = 0;
    state.movingFrames = 0;
    state.accuracy = 100;
    state.combo = 0;
    state.inFog = false;
    state.loseType = "";
    state.screenShake = 0;
    state.stageFlash = 0;
    state.beamFlash = 0;
    state.particles = [];
    state.floatingTexts = [];

    // Seed timestamped movement history for the 3-second delayed shadow
    state.history = [{ t: 0, x: startPt.x, y: startPt.y }];
    state.shadow = {
      x: startPt.x,
      y: startPt.y,
      active: def.shadowActive,
      armed: false,
      dist: 999,
    };

    // Moving sea-fog refraction bands for Level 2 (start slightly clear of spawn!)
    if (def.fogActive) {
      state.fogBands = [
        { x: -130, w: 96, speed: 62, dir: 1, alpha: 0.34, skew: 44, phase: 0.2 },
        { x: 560, w: 120, speed: 46, dir: -1, alpha: 0.29, skew: -38, phase: 1.7 },
        { x: 960, w: 88, speed: 78, dir: 1, alpha: 0.32, skew: 32, phase: 3.1 },
      ];
    } else {
      state.fogBands = [];
    }

    pointer.down = false;
    pointer.active = false;
    state.mode = startPlaying ? "playing" : "menu";
    state.helpOpen = false;
    updateOverlays();
    updateHud();

    if (startPlaying) {
      sound.unlock();
      if (def.shadowActive) {
        sound.playStageShift();
        spawnFloatingText(BP_CENTER.x, BP_BOX.y - 36, "SHADOW ARMS IN 3.0s!", "#ff8ca1", 1.8);
      } else if (state.ratio !== getTargetRatio()) {
        spawnFloatingText(
          WALL_BOX.x + WALL_BOX.w / 2,
          WALL_BOX.y + 38,
          `PRESS [E] TO CALIBRATE ${getTargetRatio().toFixed(1)}×`,
          "#ffcf5c",
          2.6
        );
      }
      canvas.focus();
    }
  }

  function getCurrentLevelDef() {
    return LEVELS[state.levelIndex];
  }

  function getCurrentStage() {
    return state.stagesData[state.stageIndex];
  }

  function getTargetRatio() {
    return getCurrentStage().targetRatio;
  }

  function getOverallProgress() {
    let total = 0;
    let traced = 0;
    for (const st of state.stagesData) {
      total += st.totalSamples;
      traced += st.tracedSamples;
    }
    return total > 0 ? traced / total : 0;
  }

  function setScaleRatio(nextRatio, fromSlider = false) {
    // Prevent adjusting the pantograph after energy reaches zero / run ended
    if (state.mode === "lost" && state.loseType === "energy") return;
    const parsed = Math.round(Number(nextRatio) * 10) / 10;
    if (!Number.isFinite(parsed)) return;
    const clampedRatio = Math.max(MIN_SCALE_RATIO, Math.min(MAX_SCALE_RATIO, parsed));
    if (Math.abs(state.ratio - clampedRatio) < 0.001) return;
    sound.unlock();

    // Adjusting the mechanical pantograph consumes energy while playing
    const def = getCurrentLevelDef();
    if (state.mode === "playing") {
      const shiftCost = fromSlider ? def.energyRatioShiftCost * 0.18 : def.energyRatioShiftCost;
      state.energy = Math.max(0, state.energy - shiftCost);
    }

    state.ratio = clampedRatio;
    // Immediately keep Node A and projected Prism B inside playable area at the new ratio
    const clampedPos = clampToPlayableArea(state.player.x, state.player.y, state.ratio);
    state.player.x = clampedPos.x;
    state.player.y = clampedPos.y;
    // Immediately recalculate corresponding enlarged Prism B point
    state.enlarged = calculateEnlargedPoint(state.player.x, state.player.y, state.ratio);
    const matched = Math.abs(state.ratio - getTargetRatio()) < 0.01;
    sound.playRatioShift(matched);
    state.beamFlash = matched ? 1.0 : 0.35;
    // Clear previous calibration banner text so messages never overlap
    state.floatingTexts = state.floatingTexts.filter(
      (ft) => !ft.text.includes("CALIBRATE") && !ft.text.includes("LOCKED") && !ft.text.includes("RATIO ")
    );
    if (matched) {
      // Reward accurate calibration with a small energy refund
      if (state.mode === "playing" && state.energy > 0) {
        state.energy = Math.min(100, state.energy + 2.0);
        state.energyGainFlash = 0.5;
      }
      spawnBurst(state.enlarged.x, state.enlarged.y, "#38e8ff", 14, 150);
      spawnFloatingText(
        WALL_BOX.x + WALL_BOX.w / 2,
        WALL_BOX.y + 42,
        `LOCKED ${clampedRatio.toFixed(1)}×`,
        "#41f2a6",
        1.15
      );
    } else if (!fromSlider) {
      spawnFloatingText(
        BP_CENTER.x,
        BP_BOX.y - 12,
        `RATIO ${clampedRatio.toFixed(1)}× (NEED ${getTargetRatio().toFixed(1)}×)`,
        "#ffcf5c",
        1.0
      );
    }
    if (state.mode === "playing" && state.energy <= 0) {
      triggerLose("energy");
      return;
    }
    updateHud();
  }

  function stepScaleRatio(dir) {
    // Snap cleanly to the next or previous preset ratio even from a custom slider value
    if (dir > 0) {
      const next = SCALE_RATIOS.find((r) => r > state.ratio + 0.01);
      setScaleRatio(next !== undefined ? next : MAX_SCALE_RATIO);
    } else {
      const prev = [...SCALE_RATIOS].reverse().find((r) => r < state.ratio - 0.01);
      setScaleRatio(prev !== undefined ? prev : MIN_SCALE_RATIO);
    }
  }

  // ==================== TRUE PANTOGRAPH KINEMATICS ====================
  // Exact configurable scaling calculation: B = O + s * (A - O)
  function calculateEnlargedPoint(ax, ay, ratio = state.ratio) {
    return {
      x: ANCHOR.x + ratio * (ax - ANCHOR.x),
      y: ANCHOR.y + ratio * (ay - ANCHOR.y),
    };
  }

  function projectPoint(ax, ay, ratio = state.visualRatio) {
    return calculateEnlargedPoint(ax, ay, ratio);
  }

  // Solves the exact 4-bar parallelogram pantograph joint positions:
  // Long arms: O -> C (len L) and C -> B (len L)
  // Collar D on O->C at 1/s, Collar E on C->B at 1/s
  // Inner bars: D -> A (len L/s, || CB) and E -> A (len L*(1-1/s), || OC)
  function solvePantographJoints(ax, ay, ratio) {
    const bx = ANCHOR.x + ratio * (ax - ANCHOR.x);
    const by = ANCHOR.y + ratio * (ay - ANCHOR.y);
    const dx = bx - ANCHOR.x;
    const dy = by - ANCHOR.y;
    const dist = Math.hypot(dx, dy);
    const safeDist = Math.max(10, Math.min(dist, ARM_LEN * 2 - 4));
    const ux = dx / (dist || 1);
    const uy = dy / (dist || 1);

    // Midpoint + perpendicular elbow height (pointing upward for dramatic crane arc)
    const half = safeDist * 0.5;
    const h = Math.sqrt(Math.max(0, ARM_LEN * ARM_LEN - half * half));
    // Perpendicular upward normal
    const px = uy;
    const py = -ux;

    const cx = ANCHOR.x + ux * half + px * h;
    const cy = ANCHOR.y + uy * half + py * h;

    const invS = 1 / ratio;
    const collarD = {
      x: ANCHOR.x + invS * (cx - ANCHOR.x),
      y: ANCHOR.y + invS * (cy - ANCHOR.y),
    };
    const collarE = {
      x: cx + invS * (bx - cx),
      y: cy + invS * (by - cy),
    };

    return {
      O: ANCHOR,
      A: { x: ax, y: ay },
      B: { x: bx, y: by },
      C: { x: cx, y: cy },
      D: collarD,
      E: collarE,
    };
  }

  // ==================== PARTICLES & FLOATING TEXT ====================
  function spawnBurst(x, y, color, count = 8, speed = 110, size = 2.6) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.3 + Math.random() * 0.7) * speed;
      state.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.35 + Math.random() * 0.38,
        maxLife: 0.73,
        size: size * (0.6 + Math.random() * 0.8),
        color,
      });
    }
  }

  function spawnFloatingText(x, y, text, color = "#fff", duration = 1.1) {
    state.floatingTexts.push({
      x,
      y,
      text,
      color,
      life: duration,
      maxLife: duration,
    });
  }

  // ==================== SIMULATION UPDATE ====================
  function update(dt) {
    state.ambientTime += dt;
    state.visualRatio += (state.ratio - state.visualRatio) * Math.min(1, dt * 14);
    state.screenShake = Math.max(0, state.screenShake - dt * 2.8);
    state.stageFlash = Math.max(0, state.stageFlash - dt * 1.9);
    state.beamFlash = Math.max(0, state.beamFlash - dt * 2.4);
    state.energyGainFlash = Math.max(0, state.energyGainFlash - dt * 2.6);

    // Update particles & floating texts even on win/lose screen for polish
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      if (p.life <= 0) state.particles.splice(i, 1);
    }
    for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
      const ft = state.floatingTexts[i];
      ft.life -= dt;
      ft.y -= 26 * dt;
      if (ft.life <= 0) state.floatingTexts.splice(i, 1);
    }

    // Gently fade existing dual motion trails every frame
    for (let i = state.trailA.length - 1; i >= 0; i--) {
      state.trailA[i].life -= dt * 2.2;
      if (state.trailA[i].life <= 0) state.trailA.splice(i, 1);
    }
    for (let i = state.trailB.length - 1; i >= 0; i--) {
      state.trailB[i].life -= dt * 2.2;
      if (state.trailB[i].life <= 0) state.trailB.splice(i, 1);
    }

    if (state.mode !== "playing") {
      // Gentle idle animation on menu screen — move BOTH miniature A and enlarged B together
      if (state.mode === "menu") {
        const t = state.ambientTime * 0.7;
        const idlePos = clampToPlayableArea(
          BP_CENTER.x + Math.cos(t) * 32,
          BP_CENTER.y + Math.sin(t * 1.4) * 26,
          state.visualRatio
        );
        state.player.x = idlePos.x;
        state.player.y = idlePos.y;
        state.enlarged = calculateEnlargedPoint(state.player.x, state.player.y, state.visualRatio);
        pushScaledTrailPoint(state.player, state.enlarged);
      }
      return;
    }

    const def = getCurrentLevelDef();
    const stage = getCurrentStage();

    // Advance paused-safe monotonic game clock
    state.gameTimeMs += dt * 1000;
    state.timeLeft = Math.max(0, state.timeLeft - dt);

    // Update moving Sea-Fog Refraction Bands (Level 2)
    let playerInFog = false;
    if (def.fogActive) {
      for (const band of state.fogBands) {
        band.x += band.speed * band.dir * dt;
        if (band.dir > 0 && band.x > CANVAS_W + 180) band.x = -band.w - 180;
        if (band.dir < 0 && band.x < -band.w - 180) band.x = CANVAS_W + 180;

        // Check overlap with Blueprint Table region at Player A's Y
        const relY = (state.player.y - BP_BOX.y) / BP_BOX.h - 0.5;
        const bandCenterX = band.x + band.w / 2 + relY * band.skew;
        if (Math.abs(state.player.x - bandCenterX) < band.w * 0.52) {
          playerInFog = true;
        }
        // Also check overlap at Giant Wall projected point B
        const bPt = projectPoint(state.player.x, state.player.y, state.ratio);
        const relBY = (bPt.y - WALL_BOX.y) / WALL_BOX.h - 0.5;
        const wallBandX = band.x + band.w / 2 + relBY * band.skew;
        if (Math.abs(bPt.x - wallBandX) < band.w * 0.42) {
          playerInFog = true;
        }
      }
    }
    state.inFog = playerInFog;

    // 1. Player Movement (Keyboard: WASD + Arrow Keys, Mouse: Move + Click-Drag)
    let moveX = 0;
    let moveY = 0;
    if (keys.has("ArrowLeft") || keys.has("KeyA")) moveX -= 1;
    if (keys.has("ArrowRight") || keys.has("KeyD")) moveX += 1;
    if (keys.has("ArrowUp") || keys.has("KeyW")) moveY -= 1;
    if (keys.has("ArrowDown") || keys.has("KeyS")) moveY += 1;

    const precision = keys.has("ShiftLeft") || keys.has("ShiftRight");
    let vx = 0;
    let vy = 0;

    if (moveX !== 0 || moveY !== 0) {
      // Keyboard input takes priority and clears hover-follow until the mouse moves again
      pointer.active = false;
      const mag = Math.hypot(moveX, moveY);
      const speed = def.playerSpeed * (precision ? 0.44 : 1.0);
      vx = (moveX / mag) * speed;
      vy = (moveY / mag) * speed;
    } else if (pointer.down || (pointer.active && pointer.inside)) {
      const inBp = isPointInBox(pointer.x, pointer.y, BP_BOX);
      const inWall = isPointInBox(pointer.x, pointer.y, WALL_BOX);
      // Track freely when hovering inside either playable drawing area,
      // or continuously while clicking/dragging anywhere on the canvas
      if (pointer.down || inBp || inWall) {
        let targetX = pointer.x;
        let targetY = pointer.y;
        if (inWall) {
          // Inverse-project pointer from Giant Prism Wall back into Node A space
          targetX = ANCHOR.x + (pointer.x - ANCHOR.x) / state.ratio;
          targetY = ANCHOR.y + (pointer.y - ANCHOR.y) / state.ratio;
        }
        const clampedTarget = clampToPlayableArea(targetX, targetY, state.ratio);
        const dx = clampedTarget.x - state.player.x;
        const dy = clampedTarget.y - state.player.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1.8) {
          const speed = Math.min(def.mouseSpeed * (precision ? 0.48 : 1.0), dist * 9.0);
          vx = (dx / dist) * speed;
          vy = (dy / dist) * speed;
        }
      }
    }

    // Subtle sea-fog refraction gust when moving inside a Level 2 fog band
    if (state.inFog) {
      vx += Math.sin(state.ambientTime * 4.8) * 32;
      vy += Math.cos(state.ambientTime * 3.9) * 24;
      sound.playFogWarning();
    }

    state.player.vx = vx;
    state.player.vy = vy;
    state.player.x += vx * dt;
    state.player.y += vy * dt;

    // Restrict Tracing Node A (and projected Prism B) to the playable drawing area
    const clampedPlayer = clampToPlayableArea(state.player.x, state.player.y, state.ratio);
    state.player.x = clampedPlayer.x;
    state.player.y = clampedPlayer.y;
    state.player.atBoundary = clampedPlayer.clamped;

    // Immediately compute corresponding enlarged Prism B point using active scaling ratio
    state.enlarged = calculateEnlargedPoint(state.player.x, state.player.y, state.visualRatio);
    if (Math.hypot(vx, vy) > 6) {
      pushScaledTrailPoint(state.player, state.enlarged);
    }

    // 2. Record Timestamped Movement History for Exact 3.0s Shadow Delay
    if (def.shadowActive) {
      state.history.push({ t: state.gameTimeMs, x: state.player.x, y: state.player.y });
      const targetTime = state.gameTimeMs - SHADOW_DELAY_MS;

      // Prune entries older than targetTime - 250ms while keeping bracket pair
      while (state.history.length > 2 && state.history[1].t <= targetTime) {
        state.history.shift();
      }

      if (targetTime >= 0) {
        state.shadow.armed = true;
        // Interpolate exact position 3.000 seconds ago
        let sx = state.history[0].x;
        let sy = state.history[0].y;
        for (let i = 0; i < state.history.length - 1; i++) {
          const h0 = state.history[i];
          const h1 = state.history[i + 1];
          if (h0.t <= targetTime && targetTime <= h1.t) {
            const span = Math.max(0.0001, h1.t - h0.t);
            const alpha = (targetTime - h0.t) / span;
            sx = h0.x + (h1.x - h0.x) * alpha;
            sy = h0.y + (h1.y - h0.y) * alpha;
            break;
          }
        }
        state.shadow.x = sx;
        state.shadow.y = sy;
        state.shadow.dist = Math.hypot(state.player.x - sx, state.player.y - sy);

        // Collision check with dangerous trailing shadow (12px radius)
        if (state.shadow.dist < 12) {
          triggerLose("shadow");
          return;
        }
      } else {
        state.shadow.armed = false;
        state.shadow.x = state.history[0].x;
        state.shadow.y = state.history[0].y;
        state.shadow.dist = 999;
      }
    }

    // 3. Check Distance to Blueprint Path & Ratio Calibration
    const ratioMatched = Math.abs(state.ratio - stage.targetRatio) < 0.01;
    const isMoving = Math.hypot(vx, vy) > 12;
    // Sea-fog refraction narrows effective capture tolerance & reduces drawing precision
    const effectiveCaptureRadius = state.inFog ? def.captureRadius * 0.72 : def.captureRadius;
    let closestDist = Infinity;
    let newlyTraced = 0;

    for (const seg of stage.segments) {
      // Distance from player to segment for accuracy check
      const segDist = distToSegment(state.player.x, state.player.y, seg.p1.x, seg.p1.y, seg.p2.x, seg.p2.y);
      if (segDist < closestDist) closestDist = segDist;

      // Sample tracing only when scale ratio matches!
      if (ratioMatched && segDist <= effectiveCaptureRadius + 6) {
        for (const smp of seg.samples) {
          if (!smp.traced) {
            const d = Math.hypot(state.player.x - smp.x, state.player.y - smp.y);
            if (d <= effectiveCaptureRadius) {
              smp.traced = true;
              stage.tracedSamples++;
              newlyTraced++;
            }
          }
        }
      }
    }

    const onPath = ratioMatched && closestDist <= effectiveCaptureRadius + 3;
    state.player.onPath = onPath;

    if (isMoving) {
      state.movingFrames++;
      if (onPath) state.onPathFrames++;
      state.accuracy = Math.round(
        Math.max(15, Math.min(100, (state.onPathFrames / Math.max(1, state.movingFrames)) * 100))
      );
    }

    // 4. Waypoint Surge Nodes (Energy + Score Risk-Reward)
    if (ratioMatched) {
      for (const wp of stage.waypoints) {
        if (!wp.reached) {
          if (Math.hypot(state.player.x - wp.x, state.player.y - wp.y) <= def.captureRadius + 3) {
            wp.reached = true;
            state.energy = Math.min(100, state.energy + def.energyWaypointGain);
            state.energyGainFlash = 0.85;
            const bonus = 150 + state.combo * 25;
            state.score += bonus;
            state.combo = Math.min(12, state.combo + 1);
            sound.playWaypoint();
            const bPt = projectPoint(wp.x, wp.y, state.ratio);
            spawnBurst(wp.x, wp.y, "#41f2a6", 10, 90, 2.2);
            spawnBurst(bPt.x, bPt.y, "#ffcf5c", 18, 175, 3.0);
            spawnFloatingText(bPt.x, bPt.y - 18, `+${bonus}  +${def.energyWaypointGain}% EN`, "#ffcf5c", 1.1);
          }
        }
      }
    }

    // 5. Scoring, Energy Recharge on Accurate Tracing & Visual Feedback
    if (newlyTraced > 0) {
      state.score += newlyTraced * (28 + state.combo * 3);
      // Accurate on-path tracing replenishes Prism Energy (bonus while holding Shift precision)
      const precisionMult = precision ? 1.25 : 1.0;
      const gain = newlyTraced * def.energyTraceGain * precisionMult;
      state.energy = Math.min(100, state.energy + gain);
      state.energyGainFlash = 0.65;
      const bPt = projectPoint(state.player.x, state.player.y, state.ratio);
      spawnBurst(state.player.x, state.player.y, "#38e8ff", 3, 60, 1.8);
      spawnBurst(bPt.x, bPt.y, "#ffe082", 5, 130, 2.5);
      sound.playTraceChime(getOverallProgress());
    } else if (isMoving && !onPath && Math.random() < 0.35) {
      const bPt = projectPoint(state.player.x, state.player.y, state.ratio);
      spawnBurst(bPt.x, bPt.y, ratioMatched ? "#ff984f" : "#ff4f6d", 1, 75, 2.0);
    }

    // 6. Resource Management: Prism Energy Drain (using pantograph & tracing)
    let drainRate = def.energyIdleDrain;
    if (isMoving) {
      drainRate = onPath ? def.energyOnPathDrain : def.energyOffPathDrain;
    } else if (!ratioMatched) {
      drainRate += 1.4;
    }
    if (state.inFog) {
      drainRate += 8.5;
    }
    state.energy = Math.max(0, state.energy - drainRate * dt);

    // Track live resource flow state for clear HUD & diegetic feedback
    if (state.energy < 30) {
      state.energyState = "low";
    } else if (state.energyGainFlash > 0.1) {
      state.energyState = "gain";
    } else if (isMoving && !onPath) {
      state.energyState = "drain";
    } else {
      state.energyState = "steady";
    }

    // 7. Check Stage Advance / Win / Lose
    const stageFrac = stage.tracedSamples / Math.max(1, stage.totalSamples);
    if (stageFrac >= 0.985) {
      // Gracefully snap remaining 1-2 micro samples to 100%
      for (const seg of stage.segments) {
        for (const smp of seg.samples) smp.traced = true;
      }
      stage.tracedSamples = stage.totalSamples;

      if (state.stageIndex < state.stagesData.length - 1) {
        state.stageIndex++;
        state.stageFlash = 1.0;
        state.energy = Math.min(100, state.energy + 22);
        state.score += 750;
        sound.playStageShift();
        const nextTarget = getTargetRatio();
        spawnFloatingText(
          WALL_BOX.x + WALL_BOX.w / 2,
          WALL_BOX.y + WALL_BOX.h * 0.45,
          `STAGE 2! SHIFT SCALE → ${nextTarget.toFixed(1)}× [E]`,
          "#ffcf5c",
          3.2
        );
      } else if (def.requiredAccuracy && state.accuracy < def.requiredAccuracy) {
        triggerLose("accuracy");
        return;
      } else {
        triggerWin();
        return;
      }
    }

    if (state.energy <= 0) {
      triggerLose("energy");
      return;
    }
    if (state.timeLeft <= 0) {
      triggerLose("time");
      return;
    }
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 0.0001) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  // ==================== WIN / LOSE HANDLERS ====================
  function triggerWin() {
    state.mode = "won";
    state.screenShake = 0.25;
    const timeBonus = Math.round(state.timeLeft * 65);
    const energyBonus = Math.round(state.energy * 18);
    const accBonus = Math.round(state.accuracy * 20);
    state.score += timeBonus + energyBonus + accBonus;

    sound.playWin();
    const bPt = projectPoint(state.player.x, state.player.y, state.ratio);
    spawnBurst(bPt.x, bPt.y, "#ffcf5c", 40, 260, 3.8);
    spawnBurst(WALL_BOX.x + WALL_BOX.w / 2, WALL_BOX.y + WALL_BOX.h / 2, "#38e8ff", 38, 280, 3.4);

    if (state.levelIndex === 0) {
      level2Unlocked = true;
      try {
        localStorage.setItem(STORAGE_UNLOCK_KEY, "1");
      } catch (_) { }
      dom.winBadge.textContent = "LEVEL 1 COMPLETE";
      dom.winHeading.textContent = "HARBOR CALIBRATED";
      dom.winMessage.textContent = "The Fresnel lantern burns bright over the coast. Level 2 — Storm Refraction Finale is now unlocked!";
      dom.btnNextLevel.style.display = "inline-flex";
    } else {
      dom.winBadge.textContent = "MASTER DRAFTER • VICTORY";
      dom.winHeading.textContent = "STORM CONQUERED";
      dom.winMessage.textContent = "You outran your 3.0-second shadow, pierced the sea-fog, and ignited the twin-prism beacon!";
      dom.btnNextLevel.style.display = "none";
    }

    const rank =
      state.accuracy >= 86 && state.timeLeft >= 20
        ? "S"
        : state.accuracy >= 72
          ? "A"
          : state.accuracy >= 55
            ? "B"
            : "C";

    dom.winScore.textContent = state.score.toLocaleString();
    dom.winAccuracy.textContent = `${state.accuracy}%`;
    dom.winTime.textContent = `${state.timeLeft.toFixed(1)}s`;
    dom.winRank.textContent = rank;

    updateOverlays();
    updateHud();
  }

  function triggerLose(reason) {
    state.mode = "lost";
    state.loseType = reason;
    state.screenShake = reason === "shadow" ? 0.95 : 0.45;
    sound.playLose(reason === "shadow");

    if (reason === "shadow") {
      spawnBurst(state.player.x, state.player.y, "#ff4f6d", 34, 190, 3.2);
      const bPt = projectPoint(state.player.x, state.player.y, state.ratio);
      spawnBurst(bPt.x, bPt.y, "#b54fff", 36, 260, 3.5);
      dom.loseBadge.textContent = "3.0s SHADOW COLLISION";
      dom.loseHeading.textContent = "SHADOW INTERCEPTED";
      dom.loseReason.textContent = "Your delayed refraction shadow caught up along your own path. Keep moving and avoid backtracking!";
    } else if (reason === "energy") {
      dom.loseBadge.textContent = "RESOURCE DEPLETED";
      dom.loseHeading.textContent = "BEACON EXTINGUISHED";
      dom.loseReason.textContent = "Prism energy hit 0%. Trace waypoint nodes to recharge and avoid lingering inside sea-fog bands.";
    } else if (reason === "accuracy") {
      const req = getCurrentLevelDef().requiredAccuracy || 60;
      dom.loseBadge.textContent = "CALIBRATION IMPRECISE";
      dom.loseHeading.textContent = "ACCURACY TOO LOW";
      dom.loseReason.textContent = `You completed the blueprint at ${state.accuracy}% accuracy, but ${req}% is required to ignite the beacon.`;
    } else {
      dom.loseBadge.textContent = "TIME EXPIRED";
      dom.loseHeading.textContent = "DAWN MISSED";
      dom.loseReason.textContent = "The coastal timer ran out before the giant blueprint was completed.";
    }

    dom.loseProgress.textContent = `${Math.round(getOverallProgress() * 100)}%`;
    dom.loseAccuracy.textContent = `${state.accuracy}%`;
    dom.loseScore.textContent = state.score.toLocaleString();
    dom.loseLevel.textContent = `${state.levelIndex + 1}`;

    updateOverlays();
    updateHud();
  }

  // ==================== OVERLAY & HUD SYNC ====================
  function updateOverlays() {
    dom.overlayTitle.classList.toggle("overlay-active", state.mode === "menu" && !state.helpOpen);
    dom.overlayPause.classList.toggle("overlay-active", state.mode === "paused" && !state.helpOpen);
    dom.overlayHelp.classList.toggle("overlay-active", state.helpOpen);
    dom.overlayWin.classList.toggle("overlay-active", state.mode === "won" && !state.helpOpen);
    dom.overlayLose.classList.toggle("overlay-active", state.mode === "lost" && !state.helpOpen);

    dom.btnStartL2.disabled = !level2Unlocked;
    dom.l2BtnLabel.textContent = level2Unlocked ? "START LEVEL 2" : "🔒 LEVEL 2 LOCKED";
  }

  function formatTime(sec) {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    const tenths = Math.floor((s * 10) % 10);
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}.${tenths}`;
  }

  function updateHud() {
    const def = getCurrentLevelDef();
    const target = getTargetRatio();
    const pct = Math.round(getOverallProgress() * 100);

    dom.level.textContent = `LEVEL ${def.id}`;
    dom.score.textContent = String(state.score).padStart(5, "0");
    const timeUrgent = state.timeLeft <= 15 && state.mode === "playing";
    dom.time.textContent = formatTime(state.timeLeft);
    dom.time.classList.toggle("time-urgent", timeUrgent);
    if (dom.cardTime) dom.cardTime.classList.toggle("card-urgent", timeUrgent);

    dom.progressText.textContent = `${pct}%`;
    dom.progressBar.style.width = `${pct}%`;
    dom.accuracy.textContent = `${state.accuracy}%`;

    const en = Math.round(state.energy);
    const energyLow = en < 30;
    const isGaining = state.energyGainFlash > 0.08 && !energyLow;
    dom.energyText.textContent = `${en}%`;
    dom.energyText.classList.toggle("energy-low", energyLow);
    dom.energyBar.style.width = `${en}%`;
    dom.energyBar.classList.toggle("energy-mid", en >= 30 && en < 55);
    dom.energyBar.classList.toggle("energy-low", energyLow);
    dom.energyBar.classList.toggle("energy-gain", isGaining);
    if (dom.cardEnergy) dom.cardEnergy.classList.toggle("card-energy-low", energyLow && state.mode === "playing");

    if (def.fogActive) {
      if (state.inFog) {
        dom.hazardStatus.textContent = "⚠ IN SEA-FOG (+DRAIN)";
        dom.hazardStatus.style.color = "#ff8fa3";
      } else if (state.shadow.armed && state.shadow.dist < 44) {
        dom.hazardStatus.textContent = "⚠ SHADOW CLOSE!";
        dom.hazardStatus.style.color = "#ff6680";
      } else if (isGaining) {
        dom.hazardStatus.textContent = "+ ACCURATE TRACE (+EN)";
        dom.hazardStatus.style.color = "#3ef2a8";
      } else if (energyLow && state.mode === "playing") {
        dom.hazardStatus.textContent = "⚠ LOW ENERGY — TRACE!";
        dom.hazardStatus.style.color = "#ff7d95";
      } else {
        const armLeft = Math.max(0, (SHADOW_DELAY_MS - state.gameTimeMs) / 1000);
        dom.hazardStatus.textContent = state.shadow.armed
          ? "SHADOW ACTIVE (−3.0s)"
          : `SHADOW ARMS ${armLeft.toFixed(1)}s`;
        dom.hazardStatus.style.color = "#9cc5e3";
      }
    } else if (state.mode === "playing" && energyLow) {
      dom.hazardStatus.textContent = "⚠ LOW ENERGY — TRACE!";
      dom.hazardStatus.style.color = "#ff7d95";
    } else if (state.mode === "playing" && isGaining) {
      dom.hazardStatus.textContent = "+ ACCURATE TRACE (+EN)";
      dom.hazardStatus.style.color = "#3ef2a8";
    } else if (state.mode === "playing" && state.energyState === "drain") {
      dom.hazardStatus.textContent = "OFF-PATH DRAIN (−EN)";
      dom.hazardStatus.style.color = "#ffcf5c";
    } else {
      dom.hazardStatus.textContent = "TRACE ON PATH TO RECHARGE";
      dom.hazardStatus.style.color = "#79a7c7";
    }

    const ratioMatched = Math.abs(state.ratio - target) < 0.01;
    dom.targetRatio.textContent = `TGT ${target.toFixed(1)}×`;
    dom.targetRatio.classList.toggle("target-mismatch", !ratioMatched && state.mode === "playing");
    if (dom.ratioValue) {
      dom.ratioValue.textContent = `${state.ratio.toFixed(1)}×`;
      dom.ratioValue.style.color = ratioMatched ? "#3ef2a8" : "#9df7ff";
    }
    if (dom.ratioSlider && document.activeElement !== dom.ratioSlider) {
      dom.ratioSlider.value = state.ratio.toFixed(1);
    }

    dom.ratioButtons.forEach((btn) => {
      const r = parseFloat(btn.dataset.ratio);
      btn.classList.toggle("active", Math.abs(state.ratio - r) < 0.01);
      btn.classList.toggle("is-target", Math.abs(target - r) < 0.01);
    });

    // Status pill
    dom.status.className = "pill pill-status";
    if (state.mode === "menu") {
      dom.status.textContent = "READY";
      dom.status.classList.add("status-ready");
      dom.btnPauseIcon.textContent = "▶";
    } else if (state.mode === "playing") {
      dom.status.textContent = "ACTIVE";
      dom.status.classList.add("status-active");
      dom.btnPauseIcon.textContent = "❚❚";
    } else if (state.mode === "paused") {
      dom.status.textContent = "PAUSED";
      dom.status.classList.add("status-paused");
      dom.btnPauseIcon.textContent = "▶";
    } else if (state.mode === "won") {
      dom.status.textContent = "CLEARED";
      dom.status.classList.add("status-won");
      dom.btnPauseIcon.textContent = "▶";
    } else {
      dom.status.textContent = "FAILED";
      dom.status.classList.add("status-lost");
      dom.btnPauseIcon.textContent = "▶";
    }
  }

  // ==================== RENDERING PIPELINE ====================
  function render() {
    ctx.save();

    // Subtle camera shake on collision / win
    if (state.screenShake > 0) {
      const mag = state.screenShake * 10;
      ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
    }

    const def = getCurrentLevelDef();
    const stage = getCurrentStage();
    const ratioMatched = Math.abs(state.ratio - stage.targetRatio) < 0.01;
    const joints = solvePantographJoints(state.player.x, state.player.y, state.visualRatio);

    // 1. Coastal night sky, stars, moon, ocean & waves
    drawSkyAndOcean(def);

    // 2. Right headland cliff & animated coastal lighthouse tower with golden beam
    drawLighthouseAndCliff(def, joints.B);

    // 3. Pier mounting deck & Giant stone projection wall frame
    drawDeckAndWallFrame(def, stage, ratioMatched);

    // 4. Miniature Blueprint Table (left)
    drawBlueprintTable(stage, ratioMatched);

    // 5. Draw blueprint lines & progress on BOTH Blueprint Table and Giant Wall
    drawBlueprintAndProgress(stage, ratioMatched, def);

    // 6. Level 2 trailing 3-second movement history & refraction shadow entity
    if (def.shadowActive) {
      drawTrailingShadow(stage);
    }

    // 7. Optical golden beam from lighthouse lens to Prism Emitter B
    drawBeaconBeamToPrism(joints.B, ratioMatched);

    // 8. Articulated mechanical brass pantograph arms & collars
    drawPantographMechanism(joints, ratioMatched);

    // 8.5 Simultaneous luminous motion trails for miniature Node A & enlarged Prism B
    drawScaledMotionTrails(ratioMatched);

    // 9. Tracing Stylus Node A & Glowing Prism Emitter Node B
    drawNodes(joints, ratioMatched);

    // 10. Level 2 moving Sea-Fog Refraction Bands & Storm Rain
    if (def.fogActive) {
      drawSeaFogBands();
      drawStormRain();
    }

    // 11. Particles & floating callouts
    drawParticlesAndText();

    // 12. Subtle on-canvas diegetic callouts & level-specific guidance
    drawDiegeticLabels(def, stage, ratioMatched);

    // 13. Danger vignette when shadow is close or energy critical
    drawDangerVignette(def);

    // 14. Stage shift flash overlay
    if (state.stageFlash > 0) {
      ctx.fillStyle = `rgba(255, 224, 130, ${state.stageFlash * 0.28})`;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    }

    ctx.restore();
  }

  // Soft atmospheric lightning timeline: gentle realistic double-flash & sheet glow
  function getLightningState(t, isStorm) {
    // Periodic natural cycle; serene rare heat-lightning on L1, richer storm lightning on L2
    const period = isStorm ? 7.2 : 16.5;
    const cycleIdx = Math.floor(t / period);
    const localT = t % period;
    const triggerOffset = isStorm
      ? 1.8 + ((cycleIdx * 1.73) % 2.4)
      : 6.5 + ((cycleIdx * 2.11) % 4.0);
    const dt = localT - triggerOffset;

    if (dt < 0 || dt > 1.45) {
      return { intensity: 0, boltAlpha: 0, boltIdx: cycleIdx % lightningBolts.length, skyX: 220 };
    }

    // Soft primary pulse + gentler secondary echo pulse (smooth, non-jarring)
    const primary = Math.exp(-Math.pow((dt - 0.12) / 0.11, 2));
    const secondary = Math.exp(-Math.pow((dt - 0.36) / 0.18, 2)) * 0.72;
    const tail = Math.exp(-Math.max(0, dt - 0.36) * 2.8) * 0.22;
    const raw = Math.min(1, primary + secondary + (dt > 0.36 ? tail : 0));

    const boltIdx = cycleIdx % lightningBolts.length;
    const skyX = lightningBolts[boltIdx].anchorX;
    const intensity = raw * (isStorm ? 0.92 : 0.42);
    const boltAlpha = isStorm
      ? Math.min(1, primary * 0.95 + secondary * 0.55)
      : Math.min(0.45, primary * 0.42);

    return { intensity, boltAlpha, boltIdx, skyX };
  }

  function drawLightningBoltPath(points, jitterSeed) {
    ctx.beginPath();
    points.forEach(([px, py], i) => {
      const jx = i === 0 ? 0 : Math.sin(jitterSeed + i * 2.7) * 2.2;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px + jx, py);
    });
    ctx.stroke();
  }

  function drawLightningAtmosphere(ln, isStorm, horizonY, t) {
    if (ln.intensity <= 0.01) return;

    const bolt = lightningBolts[ln.boltIdx];

    ctx.save();
    // 1. Soft diffuse sheet-lightning glow radiating behind clouds
    const sheetGrad = ctx.createRadialGradient(ln.skyX, 118, 18, ln.skyX, 175, isStorm ? 460 : 340);
    sheetGrad.addColorStop(0, `rgba(215, 244, 255, ${ln.intensity * (isStorm ? 0.36 : 0.2)})`);
    sheetGrad.addColorStop(0.38, `rgba(98, 198, 248, ${ln.intensity * (isStorm ? 0.22 : 0.12)})`);
    sheetGrad.addColorStop(1, "rgba(20, 68, 120, 0)");
    ctx.fillStyle = sheetGrad;
    ctx.fillRect(0, 0, CANVAS_W, horizonY + 12);

    // 2. Gentle ambient sky wash so the whole night sky breathes softly with light
    ctx.fillStyle = `rgba(170, 224, 255, ${ln.intensity * (isStorm ? 0.085 : 0.038)})`;
    ctx.fillRect(0, 0, CANVAS_W, horizonY);

    // 3. Delicate branching sky bolt (multi-pass soft bloom + crisp core)
    if (ln.boltAlpha > 0.04) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const seed = Math.floor(t * 24) * 0.7;

      // Outer misty cyan halo
      ctx.strokeStyle = `rgba(74, 206, 255, ${ln.boltAlpha * 0.24})`;
      ctx.lineWidth = isStorm ? 14 : 9;
      drawLightningBoltPath(bolt.main, seed);

      // Inner icy-blue glow
      ctx.strokeStyle = `rgba(175, 238, 255, ${ln.boltAlpha * 0.5})`;
      ctx.lineWidth = isStorm ? 5.2 : 3.6;
      drawLightningBoltPath(bolt.main, seed);

      // Crisp pale-white filament core
      ctx.strokeStyle = `rgba(246, 253, 255, ${ln.boltAlpha * 0.92})`;
      ctx.lineWidth = isStorm ? 1.8 : 1.3;
      drawLightningBoltPath(bolt.main, seed);

      // Soft tapered secondary branches
      bolt.forks.forEach((fork) => {
        ctx.strokeStyle = `rgba(110, 218, 255, ${ln.boltAlpha * 0.28})`;
        ctx.lineWidth = 4.2;
        drawLightningBoltPath(fork, seed + 1.3);

        ctx.strokeStyle = `rgba(232, 250, 255, ${ln.boltAlpha * 0.65})`;
        ctx.lineWidth = 1.1;
        drawLightningBoltPath(fork, seed + 1.3);
      });
      ctx.restore();
    }

    // 4. Soft horizon reflection glow mirrored on ocean water beneath the flash
    const waterFlash = ctx.createRadialGradient(ln.skyX, horizonY + 12, 10, ln.skyX, horizonY + 42, 260);
    waterFlash.addColorStop(0, `rgba(195, 240, 255, ${ln.intensity * (isStorm ? 0.26 : 0.14)})`);
    waterFlash.addColorStop(0.55, `rgba(88, 194, 242, ${ln.intensity * (isStorm ? 0.12 : 0.06)})`);
    waterFlash.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = waterFlash;
    ctx.fillRect(0, horizonY, CANVAS_W, 180);

    ctx.restore();
  }

  function drawSkyAndOcean(def) {
    const t = state.ambientTime;
    const isStorm = def.id === 2;
    const horizonY = 468;
    const ln = getLightningState(t, isStorm);

    // 1. Deep coastal night sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 12);
    if (isStorm) {
      sky.addColorStop(0, "#01040b");
      sky.addColorStop(0.35, "#041124");
      sky.addColorStop(0.72, "#082038");
      sky.addColorStop(1, "#103854");
    } else {
      sky.addColorStop(0, "#010612");
      sky.addColorStop(0.32, "#04142c");
      sky.addColorStop(0.68, "#082647");
      sky.addColorStop(0.9, "#0f3b5e");
      sky.addColorStop(1, "#174e72");
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, CANVAS_W, horizonY + 16);

    // 2. Subtle Milky Way star-dust nebula diagonal band
    ctx.save();
    ctx.translate(CANVAS_W * 0.42, 175);
    ctx.rotate(-0.24);
    const mw = ctx.createLinearGradient(0, -140, 0, 140);
    mw.addColorStop(0, "rgba(56, 178, 232, 0)");
    mw.addColorStop(0.45, isStorm ? "rgba(42, 122, 168, 0.045)" : "rgba(72, 192, 240, 0.09)");
    mw.addColorStop(0.58, isStorm ? "rgba(255, 218, 150, 0.025)" : "rgba(255, 224, 158, 0.055)");
    mw.addColorStop(1, "rgba(56, 178, 232, 0)");
    ctx.fillStyle = mw;
    ctx.fillRect(-900, -140, 1800, 280);
    ctx.restore();

    // 3. Faint shimmering coastal aurora ribbon high in upper sky (clear skies only)
    if (!isStorm) {
      ctx.save();
      ctx.beginPath();
      for (let x = 0; x <= CANVAS_W; x += 32) {
        const y = 108 + Math.sin(x * 0.0045 + t * 0.28) * 28 + Math.cos(x * 0.009 - t * 0.18) * 14;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(CANVAS_W, 0);
      ctx.lineTo(0, 0);
      ctx.closePath();
      const aur = ctx.createLinearGradient(0, 28, 0, 165);
      aur.addColorStop(0, "rgba(56, 232, 255, 0)");
      aur.addColorStop(0.55, "rgba(56, 232, 255, 0.048)");
      aur.addColorStop(0.85, "rgba(62, 242, 168, 0.065)");
      aur.addColorStop(1, "rgba(62, 242, 168, 0)");
      ctx.fillStyle = aur;
      ctx.fill();
      ctx.restore();
    }

    // 4. Multi-tier twinkling starfield with diffraction cross-sparkles
    for (const s of stars) {
      const wave = 0.5 + 0.5 * Math.sin(t * s.speed + s.phase);
      const baseAlpha = isStorm ? 0.22 : 0.42;
      const alpha = Math.min(1, baseAlpha + wave * (s.tier === 2 ? 0.58 : 0.46));

      let rgb = "224, 244, 255";
      if (s.tint === "gold") rgb = "255, 232, 168";
      else if (s.tint === "cyan") rgb = "168, 242, 255";

      if (s.tier === 2) {
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * 5.2);
        g.addColorStop(0, `rgba(${rgb}, ${alpha * 0.65})`);
        g.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 5.2, 0, Math.PI * 2);
        ctx.fill();

        const spike = s.r * (3.2 + wave * 1.4);
        ctx.strokeStyle = `rgba(${rgb}, ${alpha * 0.72})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(s.x - spike, s.y);
        ctx.lineTo(s.x + spike, s.y);
        ctx.moveTo(s.x, s.y - spike);
        ctx.lineTo(s.x, s.y + spike);
        ctx.stroke();
      }

      ctx.fillStyle = `rgba(${rgb}, ${alpha})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Occasional gentle shooting star across the night sky
    const shootCycle = t % 11.5;
    if (!isStorm && shootCycle < 1.15) {
      const p = shootCycle / 1.15;
      const sx = 120 + p * 340;
      const sy = 38 + p * 120;
      const tailLen = 95 * Math.sin(p * Math.PI);
      const stGrad = ctx.createLinearGradient(sx, sy, sx - tailLen, sy - tailLen * 0.35);
      stGrad.addColorStop(0, `rgba(235, 252, 255, ${(1 - p) * 0.9})`);
      stGrad.addColorStop(0.35, `rgba(110, 232, 255, ${(1 - p) * 0.45})`);
      stGrad.addColorStop(1, "rgba(56, 232, 255, 0)");
      ctx.strokeStyle = stGrad;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx - tailLen, sy - tailLen * 0.35);
      ctx.stroke();
    }

    // 6. Crescent moon in open left sky with layered atmospheric halo & crater detail
    const mx = 218;
    const my = 86;
    const outerHalo = ctx.createRadialGradient(mx, my, 18, mx, my, 175);
    outerHalo.addColorStop(0, isStorm ? "rgba(155, 212, 245, 0.3)" : "rgba(186, 235, 255, 0.38)");
    outerHalo.addColorStop(0.35, isStorm ? "rgba(72, 148, 200, 0.12)" : "rgba(88, 186, 238, 0.16)");
    outerHalo.addColorStop(1, "rgba(10, 35, 65, 0)");
    ctx.fillStyle = outerHalo;
    ctx.beginPath();
    ctx.arc(mx, my, 175, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(mx, my, 27, 0, Math.PI * 2);
    ctx.clip();
    const mGrad = ctx.createRadialGradient(mx - 8, my - 7, 3, mx, my, 30);
    mGrad.addColorStop(0, isStorm ? "#dceeff" : "#fffdf2");
    mGrad.addColorStop(0.7, isStorm ? "#b2d3ec" : "#d8ecfb");
    mGrad.addColorStop(1, "#7da7c7");
    ctx.fillStyle = mGrad;
    ctx.fillRect(mx - 30, my - 30, 60, 60);
    ctx.fillStyle = "rgba(92, 130, 165, 0.2)";
    ctx.beginPath();
    ctx.arc(mx - 9, my + 4, 6, 0, Math.PI * 2);
    ctx.arc(mx - 2, my + 12, 4.5, 0, Math.PI * 2);
    ctx.arc(mx - 13, my - 8, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = isStorm ? "#041124" : "#04142c";
    ctx.beginPath();
    ctx.arc(mx + 11, my - 6, 23, 0, Math.PI * 2);
    ctx.fill();

    // 7. Layered soft distant lightning glow behind drifting clouds
    drawLightningAtmosphere(ln, isStorm, horizonY, t);

    // 8. Layered drifting coastal clouds catching moonlight & lightning rims
    for (let i = 0; i < 6; i++) {
      const speed = 7 + (i % 3) * 4;
      const cx = ((i * 270 + t * speed) % (CANVAS_W + 420)) - 210;
      const cy = 62 + (i % 3) * 58 + (i > 2 ? 120 : 0);
      const cw = 115 + (i % 3) * 42;
      const ch = 18 + (i % 2) * 10;
      const flashProximity = Math.max(0, 1 - Math.abs(cx - ln.skyX) / 420);
      const cloudGlow = ln.intensity * flashProximity;

      ctx.save();
      ctx.fillStyle = isStorm ? "rgba(10, 28, 48, 0.56)" : "rgba(14, 42, 72, 0.26)";
      ctx.beginPath();
      ctx.ellipse(cx, cy, cw, ch, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - cw * 0.42, cy + 5, cw * 0.55, ch * 0.85, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + cw * 0.38, cy + 4, cw * 0.5, ch * 0.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle moonlit + lightning silver-cyan rim on clouds
      ctx.strokeStyle = `rgba(175, 232, 255, ${(isStorm ? 0.09 : 0.14) + cloudGlow * 0.48})`;
      ctx.lineWidth = 1.2 + cloudGlow * 1.4;
      ctx.beginPath();
      ctx.ellipse(cx, cy - 1, cw * 0.9, ch * 0.92, 0, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();

      // Soft lower cloud edge lit during lightning pulse
      if (cloudGlow > 0.06) {
        ctx.strokeStyle = `rgba(210, 244, 255, ${cloudGlow * 0.35})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(cx, cy + ch * 0.65, cw * 0.72, ch * 0.35, 0, 0.15, Math.PI - 0.15);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 9. Luminous horizon atmospheric mist
    const horiz = ctx.createLinearGradient(0, horizonY - 82, 0, horizonY + 18);
    horiz.addColorStop(0, "rgba(56, 178, 224, 0)");
    horiz.addColorStop(0.7, isStorm ? "rgba(42, 138, 176, 0.16)" : "rgba(56, 206, 240, 0.24)");
    horiz.addColorStop(1, "rgba(255, 212, 138, 0.09)");
    ctx.fillStyle = horiz;
    ctx.fillRect(0, horizonY - 82, CANVAS_W, 100);

    // 10. Distant coastal mountain range (far misty blue-navy ridge)
    ctx.fillStyle = isStorm ? "#081b2f" : "#0b2742";
    ctx.beginPath();
    ctx.moveTo(0, horizonY + 4);
    ctx.lineTo(0, 422);
    ctx.lineTo(68, 404);
    ctx.lineTo(142, 418);
    ctx.lineTo(228, 392);
    ctx.lineTo(315, 412);
    ctx.lineTo(388, 398);
    ctx.lineTo(480, 426);
    ctx.lineTo(590, 416);
    ctx.lineTo(710, 434);
    ctx.lineTo(835, 410);
    ctx.lineTo(932, 396);
    ctx.lineTo(1018, 420);
    ctx.lineTo(1110, 404);
    ctx.lineTo(1208, 426);
    ctx.lineTo(1280, 406);
    ctx.lineTo(1280, horizonY + 4);
    ctx.closePath();
    ctx.fill();

    // Subtle moonlit + lightning ridge highlight along distant mountains
    ctx.strokeStyle = `rgba(155, 226, 255, ${(isStorm ? 0.12 : 0.22) + ln.intensity * 0.42})`;
    ctx.lineWidth = 1.2 + ln.intensity * 0.8;
    ctx.beginPath();
    ctx.moveTo(0, 422);
    ctx.lineTo(68, 404);
    ctx.lineTo(142, 418);
    ctx.lineTo(228, 392);
    ctx.lineTo(315, 412);
    ctx.lineTo(388, 398);
    ctx.lineTo(480, 426);
    ctx.moveTo(835, 410);
    ctx.lineTo(932, 396);
    ctx.lineTo(1018, 420);
    ctx.lineTo(1110, 404);
    ctx.lineTo(1208, 426);
    ctx.lineTo(1280, 406);
    ctx.stroke();

    // 11. Mid-distance coastal headlands & pine-silhouetted shore peninsulas
    ctx.fillStyle = "#06192c";
    ctx.beginPath();
    ctx.moveTo(0, horizonY + 4);
    ctx.lineTo(0, 444);
    ctx.lineTo(46, 434);
    ctx.lineTo(92, 438);
    ctx.lineTo(148, 428);
    ctx.lineTo(206, 442);
    ctx.lineTo(276, 452);
    ctx.lineTo(362, 440);
    ctx.lineTo(418, 462);
    ctx.lineTo(485, horizonY + 4);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(860, horizonY + 4);
    ctx.lineTo(918, 456);
    ctx.lineTo(968, 440);
    ctx.lineTo(1030, 444);
    ctx.lineTo(1096, 432);
    ctx.lineTo(1190, 450);
    ctx.lineTo(1280, 438);
    ctx.lineTo(1280, horizonY + 4);
    ctx.closePath();
    ctx.fill();

    // Pine silhouettes along the mid-distance left & right ridges
    ctx.fillStyle = "#041220";
    for (let px = 18; px < 195; px += 14) {
      const py = 436 + Math.sin(px * 0.08) * 5;
      const th = 7 + (px % 5);
      ctx.beginPath();
      ctx.moveTo(px, py - th);
      ctx.lineTo(px - 3.5, py + 2);
      ctx.lineTo(px + 3.5, py + 2);
      ctx.closePath();
      ctx.fill();
    }
    for (let px = 948; px < 1095; px += 15) {
      const py = 442 + Math.cos(px * 0.09) * 4;
      const th = 7 + (px % 4);
      ctx.beginPath();
      ctx.moveTo(px, py - th);
      ctx.lineTo(px - 3.5, py + 2);
      ctx.lineTo(px + 3.5, py + 2);
      ctx.closePath();
      ctx.fill();
    }

    // Subtle warm distant harbor/village lights along shoreline
    for (const hl of harborLights) {
      const flicker = 0.65 + 0.35 * Math.sin(t * 2.2 + hl.phase);
      const glow = ctx.createRadialGradient(hl.x, hl.y, 0, hl.x, hl.y, 8);
      glow.addColorStop(
        0,
        hl.color === "#7fe9ff"
          ? `rgba(127, 233, 255, ${0.55 * flicker})`
          : `rgba(255, 207, 92, ${0.65 * flicker})`
      );
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(hl.x, hl.y, 8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = hl.color;
      ctx.globalAlpha = 0.78 * flicker;
      ctx.beginPath();
      ctx.arc(hl.x, hl.y, hl.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 12. Deep coastal ocean gradient
    const sea = ctx.createLinearGradient(0, horizonY, 0, CANVAS_H);
    if (isStorm) {
      sea.addColorStop(0, "#0b2a42");
      sea.addColorStop(0.28, "#061d32");
      sea.addColorStop(0.65, "#031222");
      sea.addColorStop(1, "#010812");
    } else {
      sea.addColorStop(0, "#0e3758");
      sea.addColorStop(0.24, "#082742");
      sea.addColorStop(0.6, "#04162b");
      sea.addColorStop(1, "#020b16");
    }
    ctx.fillStyle = sea;
    ctx.fillRect(0, horizonY, CANVAS_W, CANVAS_H - horizonY);

    // Subtle crisp cyan/gold horizon reflection line
    const hLine = ctx.createLinearGradient(0, horizonY, CANVAS_W, horizonY);
    hLine.addColorStop(0, "rgba(56, 232, 255, 0.08)");
    hLine.addColorStop(0.22, "rgba(180, 238, 255, 0.42)");
    hLine.addColorStop(0.55, "rgba(56, 210, 245, 0.16)");
    hLine.addColorStop(0.88, "rgba(255, 212, 128, 0.36)");
    hLine.addColorStop(1, "rgba(255, 212, 128, 0.16)");
    ctx.fillStyle = hLine;
    ctx.fillRect(0, horizonY, CANVAS_W, 2);

    // 13. Shimmering moonpath reflection column on the water below the moon
    for (let i = 0; i < 16; i++) {
      const y = horizonY + 8 + i * 11;
      const spread = 16 + i * 4.5;
      const wobble = Math.sin(t * 2.1 + i * 0.9) * (6 + i * 0.6);
      const alpha = (isStorm ? 0.12 : 0.22) * (1 - i / 18);
      ctx.fillStyle = `rgba(190, 238, 255, ${alpha})`;
      ctx.beginPath();
      ctx.ellipse(mx + wobble, y, spread, 1.8 + i * 0.12, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 14. Synchronized rotating golden lighthouse reflection sweeping across the ocean
    const turretRot = t * 0.42;
    const sweepCos = Math.cos(turretRot);
    const beamCenterX = 760 + sweepCos * 330;
    const beamVis = 0.45 + 0.55 * Math.pow(Math.abs(sweepCos), 0.7);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const beaconRef = ctx.createRadialGradient(beamCenterX, horizonY + 34, 14, beamCenterX, horizonY + 95, 280);
    beaconRef.addColorStop(0, `rgba(255, 232, 142, ${0.22 * beamVis})`);
    beaconRef.addColorStop(0.42, `rgba(255, 198, 78, ${0.11 * beamVis})`);
    beaconRef.addColorStop(1, "rgba(255, 175, 42, 0)");
    ctx.fillStyle = beaconRef;
    ctx.fillRect(360, horizonY, 920, 240);

    // Shimmering golden specular glints dancing inside the beam reflection swath
    for (let i = 0; i < 14; i++) {
      const gy = horizonY + 14 + i * 13;
      const gx = beamCenterX + Math.sin(t * 2.4 + i * 1.15) * (42 + i * 7);
      const gw = 16 + i * 3.8;
      const ga = (0.16 * beamVis) * (1 - i / 17);
      ctx.fillStyle = `rgba(255, 224, 128, ${ga})`;
      ctx.beginPath();
      ctx.ellipse(gx, gy, gw, 1.6 + i * 0.08, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 15. Tiny harbor light reflections on horizon water
    for (const hl of harborLights) {
      const flicker = 0.5 + 0.5 * Math.sin(t * 2.2 + hl.phase);
      ctx.fillStyle =
        hl.color === "#7fe9ff"
          ? `rgba(127, 233, 255, ${0.14 * flicker})`
          : `rgba(255, 207, 92, ${0.18 * flicker})`;
      ctx.fillRect(hl.x - 1, horizonY + 4, 2, 10 + flicker * 8);
    }

    // 16. Multi-layered animated ocean swells & crest highlights
    for (let row = 0; row < 12; row++) {
      const yBase = horizonY + 12 + row * 21;
      const amp = 1.8 + row * 0.52;
      const freq = 0.017 - row * 0.0005;
      const speed = 0.95 + row * 0.17;
      const dir = row % 2 === 0 ? 1 : -1;

      if (row > 2) {
        ctx.beginPath();
        ctx.moveTo(0, CANVAS_H);
        for (let x = 0; x <= CANVAS_W; x += 28) {
          const y =
            yBase +
            Math.sin(x * freq + t * speed * dir + row * 1.45) * amp +
            Math.cos(x * freq * 1.8 - t * speed * 0.6) * (amp * 0.35);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(CANVAS_W, CANVAS_H);
        ctx.closePath();
        ctx.fillStyle = `rgba(2, 12, 26, ${0.14 + row * 0.016})`;
        ctx.fill();
      }

      ctx.beginPath();
      for (let x = 0; x <= CANVAS_W; x += 24) {
        const y =
          yBase +
          Math.sin(x * freq + t * speed * dir + row * 1.45) * amp +
          Math.cos(x * freq * 1.8 - t * speed * 0.6) * (amp * 0.35);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      const glintBoost = ln.intensity * 0.18;
      ctx.strokeStyle =
        row % 3 === 0
          ? `rgba(110, 224, 252, ${0.12 + row * 0.01 + glintBoost})`
          : row % 3 === 1
            ? `rgba(255, 214, 132, ${0.065 + row * 0.007 + glintBoost * 0.3})`
            : `rgba(74, 178, 228, ${0.09 + row * 0.008 + glintBoost * 0.7})`;
      ctx.lineWidth = 1.1 + row * 0.1;
      ctx.stroke();
    }

    // 17. Distant blinking navigation buoy in open bay channel
    const buoyX = 958;
    const buoyY = 492 + Math.sin(t * 2.2) * 2.2;
    const buoyPulse = 0.5 + 0.5 * Math.sin(t * 3.8);
    ctx.fillStyle = "#162d42";
    ctx.beginPath();
    ctx.moveTo(buoyX - 5, buoyY + 4);
    ctx.lineTo(buoyX, buoyY - 9);
    ctx.lineTo(buoyX + 5, buoyY + 4);
    ctx.closePath();
    ctx.fill();
    const bGlow = ctx.createRadialGradient(buoyX, buoyY - 10, 0, buoyX, buoyY - 10, 14);
    bGlow.addColorStop(0, `rgba(56, 232, 255, ${0.88 * buoyPulse})`);
    bGlow.addColorStop(1, "rgba(56, 232, 255, 0)");
    ctx.fillStyle = bGlow;
    ctx.beginPath();
    ctx.arc(buoyX, buoyY - 10, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(195, 250, 255, ${0.5 + 0.5 * buoyPulse})`;
    ctx.beginPath();
    ctx.arc(buoyX, buoyY - 10, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(56, 232, 255, ${0.28 * buoyPulse})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(buoyX, buoyY + 6, 8 + Math.sin(t * 2.6) * 2, 1.6, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 18. Distant left offshore rock shoal with subtle foam
    drawCoastalRockCluster(rockClusters[rockClusters.length - 1], t, 0.72);
  }

  function drawCoastalRockCluster(rock, t, opacity = 1) {
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.translate(rock.cx, rock.cy);

    ctx.beginPath();
    rock.peaks.forEach(([px, py], i) => {
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    const rg = ctx.createLinearGradient(-rock.w * 0.4, -rock.h * 0.6, rock.w * 0.4, rock.h * 0.4);
    rg.addColorStop(0, "#1c3852");
    rg.addColorStop(0.45, "#0d2034");
    rg.addColorStop(1, "#050f1c");
    ctx.fillStyle = rg;
    ctx.fill();

    // Faceted rock bevel highlight on moonlit/left slopes
    ctx.beginPath();
    ctx.moveTo(rock.peaks[0][0], rock.peaks[0][1]);
    const midIdx = Math.floor(rock.peaks.length / 2);
    for (let i = 1; i <= midIdx; i++) {
      ctx.lineTo(rock.peaks[i][0], rock.peaks[i][1]);
    }
    ctx.lineTo(rock.peaks[midIdx][0] * 0.3, rock.peaks[0][1] - 2);
    ctx.closePath();
    ctx.fillStyle = "rgba(88, 168, 214, 0.18)";
    ctx.fill();

    // Crisp rim light along upper ridge
    ctx.strokeStyle = "rgba(130, 214, 248, 0.28)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i < rock.peaks.length - 1; i++) {
      const [px, py] = rock.peaks[i];
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Animated white-cyan sea foam / surf lapping at rock base
    const baseY = rock.peaks[0][1];
    const surge = Math.sin(t * 2.1 + rock.cx * 0.04) * 3.5;
    ctx.strokeStyle = `rgba(175, 240, 255, ${0.26 + 0.14 * Math.sin(t * 2.4 + rock.cy)})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-rock.w * 0.56 - surge * 0.5, baseY + 1);
    ctx.quadraticCurveTo(0, baseY + 6 + Math.sin(t * 3 + rock.cx) * 2.5, rock.w * 0.56 + surge * 0.5, baseY + 1);
    ctx.stroke();

    ctx.strokeStyle = `rgba(255, 255, 255, ${0.14 + 0.08 * Math.cos(t * 2.8 + rock.cx)})`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.ellipse(0, baseY + 4, rock.w * 0.62 + surge, 3.6, 0, 0, Math.PI);
    ctx.stroke();

    ctx.restore();
  }

  // Draws one volumetric golden Fresnel light shaft rotating in 3D perspective
  function drawVolumetricBeam(lx, lanternY, angleRad, length, halfSpread, alphaScale) {
    if (alphaScale <= 0.01 || length < 20) return;

    ctx.save();
    ctx.translate(lx, lanternY);
    ctx.rotate(angleRad);
    ctx.globalCompositeOperation = "lighter";

    // Outer diffuse atmospheric golden scatter cone
    const outer = ctx.createLinearGradient(0, 0, length, 0);
    outer.addColorStop(0, `rgba(255, 224, 128, ${0.22 * alphaScale})`);
    outer.addColorStop(0.35, `rgba(255, 200, 78, ${0.11 * alphaScale})`);
    outer.addColorStop(0.72, `rgba(255, 186, 60, ${0.04 * alphaScale})`);
    outer.addColorStop(1, "rgba(255, 180, 50, 0)");
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(length, -halfSpread);
    ctx.lineTo(length, halfSpread);
    ctx.lineTo(0, 14);
    ctx.closePath();
    ctx.fill();

    // Mid Fresnel lens column
    const mid = ctx.createLinearGradient(0, 0, length * 0.88, 0);
    mid.addColorStop(0, `rgba(255, 240, 174, ${0.3 * alphaScale})`);
    mid.addColorStop(0.45, `rgba(255, 214, 108, ${0.14 * alphaScale})`);
    mid.addColorStop(1, "rgba(255, 204, 88, 0)");
    ctx.fillStyle = mid;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(length * 0.88, -halfSpread * 0.56);
    ctx.lineTo(length * 0.88, halfSpread * 0.56);
    ctx.lineTo(0, 9);
    ctx.closePath();
    ctx.fill();

    // Bright ivory-gold optical core shaft
    const core = ctx.createLinearGradient(0, 0, length * 0.64, 0);
    core.addColorStop(0, `rgba(255, 253, 232, ${0.46 * alphaScale})`);
    core.addColorStop(0.4, `rgba(255, 232, 148, ${0.18 * alphaScale})`);
    core.addColorStop(1, "rgba(255, 224, 128, 0)");
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.moveTo(0, -4.5);
    ctx.lineTo(length * 0.64, -halfSpread * 0.24);
    ctx.lineTo(length * 0.64, halfSpread * 0.24);
    ctx.lineTo(0, 4.5);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  function drawRotatingBeams(lx, lanternY, t) {
    const rot = t * 0.42;

    // Opposing primary Fresnel turret beams rotating smoothly across sky and ocean
    [0, Math.PI].forEach((offset) => {
      const phi = rot + offset;
      const cosP = Math.cos(phi); // -1 = full left over bay, +1 = full right over sea
      const sinP = Math.sin(phi); // +1 = pointing toward viewer

      const dir = cosP >= 0 ? 0 : Math.PI;
      const tilt = cosP >= 0 ? -0.14 + sinP * 0.28 : 0.14 - sinP * 0.26;
      const len = (cosP >= 0 ? 480 : 960) * (0.28 + 0.72 * Math.abs(cosP));
      const spread = 68 + Math.abs(cosP) * 96;
      const strength = 0.36 + 0.72 * Math.pow(Math.abs(cosP), 0.55);

      drawVolumetricBeam(lx, lanternY, dir + tilt, len, spread, strength);
    });

    // Subtle secondary diagonal ocean-skimming beam shaft (adds rich coastal depth)
    const skyDip = 0.08 + Math.sin(t * 0.42 + 1.1) * 0.18;
    drawVolumetricBeam(lx, lanternY, Math.PI - 0.18 - skyDip * 0.45, 760, 88, 0.32);

    // Subtle illuminated mist motes catching golden beam scatter in the night air
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const m of mistMotes) {
      const mx = ((m.x - t * m.speed) % 900 + 900) % 900 + 380;
      const my = m.y + Math.sin(t * 0.8 + m.phase) * 8;
      const dist = Math.hypot(mx - lx, my - lanternY);
      const beamProx = Math.max(0, 1 - Math.abs(my - (lanternY + (lx - mx) * 0.18)) / 130);
      const alpha = beamProx * Math.max(0, 1 - dist / 820) * (0.22 + 0.16 * Math.sin(t * 2 + m.phase));
      if (alpha > 0.02) {
        ctx.fillStyle = `rgba(255, 232, 152, ${alpha})`;
        ctx.beginPath();
        ctx.arc(mx, my, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function drawLanternFlare(lx, lanternY, t) {
    const rot = t * 0.42;
    // Viewer-facing Fresnel flash intensity peaks twice per full rotation
    const facing = Math.pow(Math.max(0, Math.abs(Math.sin(rot))), 2.2);
    const pulse = 1 + 0.09 * Math.sin(t * 6.5);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Volumetric layered golden aura around lantern room
    const outer = ctx.createRadialGradient(lx, lanternY, 6, lx, lanternY, 125 + facing * 55);
    outer.addColorStop(0, `rgba(255, 252, 224, ${0.86 + facing * 0.14})`);
    outer.addColorStop(0.18, `rgba(255, 218, 112, ${0.62 + facing * 0.2})`);
    outer.addColorStop(0.45, `rgba(255, 190, 62, ${0.22 + facing * 0.16})`);
    outer.addColorStop(1, "rgba(255, 170, 32, 0)");
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.arc(lx, lanternY, 125 + facing * 55, 0, Math.PI * 2);
    ctx.fill();

    // Soft cinematic horizontal anamorphic lens flare streak
    const streakW = 90 + facing * 130;
    const streak = ctx.createLinearGradient(lx - streakW, lanternY, lx + streakW, lanternY);
    streak.addColorStop(0, "rgba(255, 218, 110, 0)");
    streak.addColorStop(0.42, `rgba(255, 232, 148, ${0.14 + facing * 0.34})`);
    streak.addColorStop(0.5, `rgba(255, 254, 236, ${0.38 + facing * 0.44})`);
    streak.addColorStop(0.58, `rgba(255, 232, 148, ${0.14 + facing * 0.34})`);
    streak.addColorStop(1, "rgba(255, 218, 110, 0)");
    ctx.fillStyle = streak;
    ctx.fillRect(lx - streakW, lanternY - 3 - facing * 2.5, streakW * 2, 6 + facing * 5);

    // Crisp Fresnel cross-star glint when facing camera
    if (facing > 0.12) {
      const vLen = 36 + facing * 42;
      const vGrad = ctx.createLinearGradient(lx, lanternY - vLen, lx, lanternY + vLen);
      vGrad.addColorStop(0, "rgba(255, 232, 152, 0)");
      vGrad.addColorStop(0.5, `rgba(255, 252, 224, ${facing * 0.55})`);
      vGrad.addColorStop(1, "rgba(255, 232, 152, 0)");
      ctx.fillStyle = vGrad;
      ctx.fillRect(lx - 1.5, lanternY - vLen, 3, vLen * 2);
    }

    // Core pulsing lamp heart
    ctx.fillStyle = "#fffef0";
    ctx.beginPath();
    ctx.arc(lx, lanternY, 10.5 * pulse + facing * 2.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawLighthouseAndCliff(def, prismB) {
    const t = state.ambientTime;
    const lx = 1138;
    const lanternY = 178;
    const bounce = 0.5 + 0.5 * Math.cos(t * 0.42); // Golden bounce intensity synchronized with rotation

    // 1. Rotating volumetric golden Fresnel beams across ocean and sky
    drawRotatingBeams(lx, lanternY, t);

    // 2. Sculpted rocky headland cliff supporting the lighthouse
    const cliffGrad = ctx.createLinearGradient(960, 480, 1280, 720);
    cliffGrad.addColorStop(0, "#122a42");
    cliffGrad.addColorStop(0.35, "#0a1b2e");
    cliffGrad.addColorStop(1, "#040d18");
    ctx.fillStyle = cliffGrad;
    ctx.beginPath();
    ctx.moveTo(942, 720);
    ctx.lineTo(968, 616);
    ctx.lineTo(996, 558);
    ctx.lineTo(1038, 512);
    ctx.lineTo(1082, 492);
    ctx.lineTo(1148, 486);
    ctx.lineTo(1214, 494);
    ctx.lineTo(1280, 488);
    ctx.lineTo(1280, 720);
    ctx.closePath();
    ctx.fill();

    // Cliff strata facets (moonlit blue-slate faces)
    ctx.fillStyle = "rgba(38, 86, 126, 0.22)";
    ctx.beginPath();
    ctx.moveTo(996, 558);
    ctx.lineTo(1038, 512);
    ctx.lineTo(1082, 492);
    ctx.lineTo(1070, 560);
    ctx.lineTo(1018, 610);
    ctx.closePath();
    ctx.fill();

    // Synchronized warm golden bounce light brushing the headland top ridge
    ctx.fillStyle = `rgba(255, 207, 92, ${0.05 + bounce * 0.08})`;
    ctx.beginPath();
    ctx.moveTo(1082, 492);
    ctx.lineTo(1148, 486);
    ctx.lineTo(1214, 494);
    ctx.lineTo(1188, 534);
    ctx.lineTo(1108, 532);
    ctx.closePath();
    ctx.fill();

    // Diagonal rock crack highlights & golden ridge rim
    ctx.strokeStyle = `rgba(145, 208, 240, ${0.2 + bounce * 0.1})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(1038, 512);
    ctx.lineTo(1082, 492);
    ctx.lineTo(1148, 486);
    ctx.lineTo(1214, 494);
    ctx.lineTo(1280, 488);
    ctx.stroke();

    ctx.strokeStyle = "rgba(95, 168, 212, 0.14)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(1058, 520);
    ctx.lineTo(1034, 594);
    ctx.moveTo(1122, 504);
    ctx.lineTo(1104, 586);
    ctx.moveTo(1196, 514);
    ctx.lineTo(1228, 580);
    ctx.stroke();

    // Wind-bent coastal pine silhouettes beside the headland ridge
    [
      { x: 1054, y: 500, s: 1.0 },
      { x: 1069, y: 496, s: 0.78 },
      { x: 1252, y: 490, s: 1.12 },
      { x: 1268, y: 490, s: 0.84 },
    ].forEach((tr) => {
      ctx.save();
      ctx.translate(tr.x, tr.y);
      ctx.scale(tr.s, tr.s);
      ctx.fillStyle = "#081c2c";
      ctx.fillRect(-1.5, -6, 3, 10);
      ctx.fillStyle = "#0a2a3f";
      ctx.beginPath();
      ctx.moveTo(0, -28);
      ctx.lineTo(-9, -10);
      ctx.lineTo(9, -10);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, -20);
      ctx.lineTo(-11, -3);
      ctx.lineTo(11, -3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });

    // 3. Cozy keeper's cottage nestled beside the lighthouse base
    const cotX = 1184;
    const cotY = 468;
    ctx.fillStyle = "#162a3f";
    ctx.fillRect(cotX, cotY, 54, 24);
    ctx.fillStyle = "#3f222d";
    ctx.beginPath();
    ctx.moveTo(cotX - 5, cotY + 1);
    ctx.lineTo(cotX + 27, cotY - 16);
    ctx.lineTo(cotX + 59, cotY + 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 207, 92, ${0.22 + bounce * 0.2})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cotX - 5, cotY + 1);
    ctx.lineTo(cotX + 27, cotY - 16);
    ctx.lineTo(cotX + 59, cotY + 1);
    ctx.stroke();
    ctx.fillStyle = "#223952";
    ctx.fillRect(cotX + 41, cotY - 17, 7, 13);
    [cotX + 10, cotX + 34].forEach((wx) => {
      ctx.fillStyle = "#ffd97d";
      ctx.shadowColor = "#ffcf5c";
      ctx.shadowBlur = 10;
      ctx.fillRect(wx, cotY + 7, 9, 9);
      ctx.shadowBlur = 0;
    });

    // 4. Lighthouse stone foundation plinth
    ctx.fillStyle = "#14273c";
    ctx.fillRect(lx - 52, 480, 104, 14);
    ctx.strokeStyle = "rgba(130, 185, 224, 0.24)";
    ctx.lineWidth = 1;
    ctx.strokeRect(lx - 52, 480, 104, 14);

    // 5. Tapered lighthouse tower masonry body
    const towerGrad = ctx.createLinearGradient(lx - 48, 0, lx + 48, 0);
    towerGrad.addColorStop(0, "#1d3856");
    towerGrad.addColorStop(0.28, "#3e6288");
    towerGrad.addColorStop(0.55, "#284768");
    towerGrad.addColorStop(0.84, "#15283f");
    towerGrad.addColorStop(1, "#0b1828");
    ctx.fillStyle = towerGrad;
    ctx.beginPath();
    ctx.moveTo(lx - 46, 484);
    ctx.lineTo(lx - 28, 212);
    ctx.lineTo(lx + 28, 212);
    ctx.lineTo(lx + 46, 484);
    ctx.closePath();
    ctx.fill();

    // Classic weathered crimson-bronze bands, stone joints & lighting bounce
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(lx - 46, 484);
    ctx.lineTo(lx - 28, 212);
    ctx.lineTo(lx + 28, 212);
    ctx.lineTo(lx + 46, 484);
    ctx.closePath();
    ctx.clip();

    ctx.fillStyle = "#682834";
    ctx.fillRect(lx - 55, 272, 110, 56);
    ctx.fillRect(lx - 55, 386, 110, 58);

    ctx.strokeStyle = "rgba(6, 16, 28, 0.24)";
    ctx.lineWidth = 0.8;
    for (let my = 228; my < 480; my += 18) {
      ctx.beginPath();
      ctx.moveTo(lx - 50, my);
      ctx.lineTo(lx + 50, my);
      ctx.stroke();
    }

    const rimLeft = ctx.createLinearGradient(lx - 46, 0, lx - 20, 0);
    rimLeft.addColorStop(0, "rgba(120, 224, 255, 0.26)");
    rimLeft.addColorStop(1, "rgba(120, 224, 255, 0)");
    ctx.fillStyle = rimLeft;
    ctx.fillRect(lx - 50, 212, 30, 274);

    // Warm golden spill from lantern onto upper tower wall
    const topSpill = ctx.createLinearGradient(lx, 212, lx, 282);
    topSpill.addColorStop(0, `rgba(255, 218, 120, ${0.2 + bounce * 0.16})`);
    topSpill.addColorStop(1, "rgba(255, 215, 115, 0)");
    ctx.fillStyle = topSpill;
    ctx.fillRect(lx - 34, 212, 68, 70);
    ctx.restore();

    // Glowing arched tower windows
    [248, 344, 434].forEach((wy) => {
      ctx.fillStyle = "#ffd97d";
      ctx.shadowColor = "#ffcf5c";
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(lx, wy, 4.5, Math.PI, 0);
      ctx.lineTo(lx + 4.5, wy + 10);
      ctx.lineTo(lx - 4.5, wy + 10);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#162638";
      ctx.lineWidth = 1;
      ctx.stroke();
    });

    // Ornate corbel collar & gallery balcony deck
    ctx.fillStyle = "#1b2f44";
    ctx.beginPath();
    ctx.moveTo(lx - 30, 216);
    ctx.lineTo(lx - 42, 206);
    ctx.lineTo(lx + 42, 206);
    ctx.lineTo(lx + 30, 216);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#122233";
    ctx.fillRect(lx - 40, 203, 80, 6);
    ctx.strokeStyle = "#95bcd8";
    ctx.lineWidth = 1.4;
    ctx.strokeRect(lx - 38, 192, 76, 11);
    ctx.lineWidth = 1;
    for (let rx = lx - 28; rx <= lx + 28; rx += 9) {
      ctx.beginPath();
      ctx.moveTo(rx, 192);
      ctx.lineTo(rx, 203);
      ctx.stroke();
    }

    // 6. Lantern glass room, mullions & rotating Fresnel optics
    ctx.fillStyle = "rgba(255, 240, 174, 0.95)";
    ctx.fillRect(lx - 21, 158, 42, 36);
    ctx.strokeStyle = "#1d3145";
    ctx.lineWidth = 2;
    ctx.strokeRect(lx - 21, 158, 42, 36);
    ctx.strokeStyle = "rgba(28, 46, 66, 0.52)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(lx - 21, 158);
    ctx.lineTo(lx + 21, 194);
    ctx.moveTo(lx + 21, 158);
    ctx.lineTo(lx - 21, 194);
    ctx.stroke();

    // Glowing Fresnel flare, aura & anamorphic lens streak on top of glass room
    drawLanternFlare(lx, lanternY, t);

    // Patinated teal-copper dome roof + golden finial & lightning rod
    const domeGrad = ctx.createLinearGradient(lx - 25, 134, lx + 25, 160);
    domeGrad.addColorStop(0, "#3d7a80");
    domeGrad.addColorStop(0.55, "#234e54");
    domeGrad.addColorStop(1, "#122a2e");
    ctx.fillStyle = domeGrad;
    ctx.beginPath();
    ctx.arc(lx, 158, 25, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = "#d4a44d";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(lx - 26, 158);
    ctx.lineTo(lx + 26, 158);
    ctx.stroke();

    ctx.fillStyle = "#ffcf5c";
    ctx.beginPath();
    ctx.arc(lx, 132, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#e6bc6a";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(lx, 128);
    ctx.lineTo(lx, 112);
    ctx.stroke();

    // Directional cyan reflection shimmer from active prism B
    if (prismB) {
      const refGlow = ctx.createLinearGradient(lx - 42, lanternY, lx - 10, 360);
      refGlow.addColorStop(0, "rgba(56, 232, 255, 0.16)");
      refGlow.addColorStop(1, "rgba(56, 232, 255, 0)");
      ctx.fillStyle = refGlow;
      ctx.fillRect(lx - 46, 212, 18, 220);
    }

    // 7. Foreground & cliffside coastal rocks with animated lapping foam
    for (let i = 0; i < rockClusters.length - 1; i++) {
      drawCoastalRockCluster(rockClusters[i], t, 1);
    }
  }

  function drawDeckAndWallFrame(def, stage, ratioMatched) {
    // Left brass drafting pier base
    const pier = ctx.createLinearGradient(0, 480, 0, 720);
    pier.addColorStop(0, "#17273a");
    pier.addColorStop(1, "#0a131f");
    ctx.fillStyle = pier;
    ctx.beginPath();
    ctx.moveTo(0, 498);
    ctx.lineTo(395, 498);
    ctx.lineTo(425, 720);
    ctx.lineTo(0, 720);
    ctx.closePath();
    ctx.fill();

    // Brass pier railing & trim
    ctx.strokeStyle = "rgba(212, 164, 77, 0.55)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 498);
    ctx.lineTo(395, 498);
    ctx.stroke();

    // Giant Drawing Wall outer drop shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
    roundRect(ctx, WALL_BOX.x - 10, WALL_BOX.y - 6, WALL_BOX.w + 26, WALL_BOX.h + 24, 14);
    ctx.fill();

    // Giant Drawing Wall stone/slate body
    const wallGrad = ctx.createLinearGradient(WALL_BOX.x, WALL_BOX.y, WALL_BOX.x + WALL_BOX.w, WALL_BOX.y + WALL_BOX.h);
    wallGrad.addColorStop(0, "rgba(8, 25, 44, 0.92)");
    wallGrad.addColorStop(0.5, "rgba(5, 18, 34, 0.94)");
    wallGrad.addColorStop(1, "rgba(9, 26, 46, 0.92)");
    ctx.fillStyle = wallGrad;
    roundRect(ctx, WALL_BOX.x, WALL_BOX.y, WALL_BOX.w, WALL_BOX.h, 12);
    ctx.fill();

    // Subtle architectural grid inside giant wall
    ctx.save();
    roundRect(ctx, WALL_BOX.x, WALL_BOX.y, WALL_BOX.w, WALL_BOX.h, 12);
    ctx.clip();

    ctx.strokeStyle = ratioMatched
      ? "rgba(56, 232, 255, 0.085)"
      : "rgba(255, 185, 85, 0.07)";
    ctx.lineWidth = 1;
    const step = 32;
    for (let x = WALL_BOX.x + step; x < WALL_BOX.x + WALL_BOX.w; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, WALL_BOX.y);
      ctx.lineTo(x, WALL_BOX.y + WALL_BOX.h);
      ctx.stroke();
    }
    for (let y = WALL_BOX.y + step; y < WALL_BOX.y + WALL_BOX.h; y += step) {
      ctx.beginPath();
      ctx.moveTo(WALL_BOX.x, y);
      ctx.lineTo(WALL_BOX.x + WALL_BOX.w, y);
      ctx.stroke();
    }

    // Wall beam lock pulse sheen
    if (state.beamFlash > 0) {
      ctx.fillStyle = ratioMatched
        ? `rgba(56, 232, 255, ${state.beamFlash * 0.16})`
        : `rgba(255, 120, 80, ${state.beamFlash * 0.12})`;
      ctx.fillRect(WALL_BOX.x, WALL_BOX.y, WALL_BOX.w, WALL_BOX.h);
    }
    ctx.restore();

    // Brass mechanical bezel around giant projection wall
    ctx.strokeStyle = ratioMatched ? "#56d6f5" : "#d4a44d";
    ctx.lineWidth = 3;
    roundRect(ctx, WALL_BOX.x, WALL_BOX.y, WALL_BOX.w, WALL_BOX.h, 12);
    ctx.stroke();

    ctx.strokeStyle = "rgba(245, 205, 121, 0.35)";
    ctx.lineWidth = 1;
    roundRect(ctx, WALL_BOX.x - 6, WALL_BOX.y - 6, WALL_BOX.w + 12, WALL_BOX.h + 12, 16);
    ctx.stroke();

    // Corner brass rivets on wall
    [
      [WALL_BOX.x + 12, WALL_BOX.y + 12],
      [WALL_BOX.x + WALL_BOX.w - 12, WALL_BOX.y + 12],
      [WALL_BOX.x + 12, WALL_BOX.y + WALL_BOX.h - 12],
      [WALL_BOX.x + WALL_BOX.w - 12, WALL_BOX.y + WALL_BOX.h - 12],
    ].forEach(([rx, ry]) => drawRivet(rx, ry, 5));

    // Anchor pedestal pillar on far left
    const pedGrad = ctx.createLinearGradient(ANCHOR.x - 28, ANCHOR.y, ANCHOR.x + 28, ANCHOR.y);
    pedGrad.addColorStop(0, "#102032");
    pedGrad.addColorStop(0.5, "#253e59");
    pedGrad.addColorStop(1, "#0d1a29");
    ctx.fillStyle = pedGrad;
    ctx.fillRect(ANCHOR.x - 22, ANCHOR.y, 44, 152);
    ctx.strokeStyle = "#b88b3b";
    ctx.lineWidth = 2;
    ctx.strokeRect(ANCHOR.x - 22, ANCHOR.y, 44, 152);

    // Label header embedded along top of giant wall (auto-sized to text!)
    const wallLabel = `GIANT PRISM WALL • ${stage.label.toUpperCase()}`;
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const wallPillW = Math.ceil(ctx.measureText(wallLabel).width) + 22;
    ctx.fillStyle = "rgba(5, 16, 30, 0.84)";
    roundRect(ctx, WALL_BOX.x + 18, WALL_BOX.y - 14, wallPillW, 24, 6);
    ctx.fill();
    ctx.strokeStyle = ratioMatched ? "rgba(56, 232, 255, 0.6)" : "rgba(245, 205, 121, 0.6)";
    ctx.lineWidth = 1.2;
    roundRect(ctx, WALL_BOX.x + 18, WALL_BOX.y - 14, wallPillW, 24, 6);
    ctx.stroke();

    ctx.fillStyle = ratioMatched ? "#8df3ff" : "#ffcf5c";
    ctx.textAlign = "left";
    ctx.fillText(wallLabel, WALL_BOX.x + 29, WALL_BOX.y + 2);

    if (!ratioMatched && state.mode === "playing") {
      ctx.fillStyle = "rgba(255, 79, 109, 0.9)";
      ctx.font = "800 12px ui-monospace, monospace";
      ctx.textAlign = "right";
      ctx.fillText(
        `SCALE MISMATCH: ${state.ratio.toFixed(1)}× ≠ ${stage.targetRatio.toFixed(1)}×`,
        WALL_BOX.x + WALL_BOX.w - 18,
        WALL_BOX.y + 20
      );
    }
    ctx.textAlign = "left";
  }

  function drawBlueprintTable(stage, ratioMatched) {
    const pct = Math.round((stage.tracedSamples / Math.max(1, stage.totalSamples)) * 100);

    // Table outer drop shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
    roundRect(ctx, BP_BOX.x - 16, BP_BOX.y - 12, BP_BOX.w + 36, BP_BOX.h + 36, 14);
    ctx.fill();

    // Brass outer drafting frame casing
    const casing = ctx.createLinearGradient(BP_BOX.x - 12, BP_BOX.y - 12, BP_BOX.x + BP_BOX.w + 12, BP_BOX.y + BP_BOX.h + 12);
    casing.addColorStop(0, "#75521d");
    casing.addColorStop(0.5, "#e0b052");
    casing.addColorStop(1, "#5c3f14");
    ctx.fillStyle = casing;
    roundRect(ctx, BP_BOX.x - 10, BP_BOX.y - 10, BP_BOX.w + 20, BP_BOX.h + 20, 12);
    ctx.fill();

    // Backlit cyanotype blueprint surface
    const surface = ctx.createRadialGradient(BP_CENTER.x, BP_CENTER.y, 8, BP_CENTER.x, BP_CENTER.y, 132);
    surface.addColorStop(0, "#0b3d64");
    surface.addColorStop(0.65, "#062542");
    surface.addColorStop(1, "#031426");
    ctx.fillStyle = surface;
    roundRect(ctx, BP_BOX.x, BP_BOX.y, BP_BOX.w, BP_BOX.h, 8);
    ctx.fill();

    // Architectural blueprint graph grid, crosshair axes, compass ring & ruler ticks
    ctx.save();
    roundRect(ctx, BP_BOX.x, BP_BOX.y, BP_BOX.w, BP_BOX.h, 8);
    ctx.clip();

    // Minor cyan drafting grid
    ctx.strokeStyle = "rgba(56, 232, 255, 0.11)";
    ctx.lineWidth = 0.8;
    for (let x = BP_BOX.x + 14; x < BP_BOX.x + BP_BOX.w; x += 14) {
      ctx.beginPath();
      ctx.moveTo(x, BP_BOX.y);
      ctx.lineTo(x, BP_BOX.y + BP_BOX.h);
      ctx.stroke();
    }
    for (let y = BP_BOX.y + 14; y < BP_BOX.y + BP_BOX.h; y += 14) {
      ctx.beginPath();
      ctx.moveTo(BP_BOX.x, y);
      ctx.lineTo(BP_BOX.x + BP_BOX.w, y);
      ctx.stroke();
    }

    // Major drafting gridlines
    ctx.strokeStyle = "rgba(56, 232, 255, 0.2)";
    ctx.lineWidth = 1;
    for (let x = BP_BOX.x + 42; x < BP_BOX.x + BP_BOX.w; x += 42) {
      ctx.beginPath();
      ctx.moveTo(x, BP_BOX.y);
      ctx.lineTo(x, BP_BOX.y + BP_BOX.h);
      ctx.stroke();
    }
    for (let y = BP_BOX.y + 42; y < BP_BOX.y + BP_BOX.h; y += 42) {
      ctx.beginPath();
      ctx.moveTo(BP_BOX.x, y);
      ctx.lineTo(BP_BOX.x + BP_BOX.w, y);
      ctx.stroke();
    }

    // Center symmetry crosshair axis (reference centerline for lighthouse blueprint)
    ctx.strokeStyle = "rgba(110, 238, 255, 0.24)";
    ctx.lineWidth = 0.9;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(BP_CENTER.x, BP_BOX.y + 6);
    ctx.lineTo(BP_CENTER.x, BP_BOX.y + BP_BOX.h - 6);
    ctx.moveTo(BP_BOX.x + 6, BP_CENTER.y);
    ctx.lineTo(BP_BOX.x + BP_BOX.w - 6, BP_CENTER.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Faint circular optical compass watermark centered on lantern
    ctx.strokeStyle = "rgba(56, 232, 255, 0.14)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(BP_CENTER.x, BP_CENTER.y - 20, 44, 0, Math.PI * 2);
    ctx.stroke();

    // Precision ruler ticks along top and left edges
    ctx.strokeStyle = "rgba(128, 240, 255, 0.35)";
    ctx.lineWidth = 1;
    for (let i = 14; i < BP_BOX.w; i += 14) {
      const len = i % 42 === 0 ? 6 : 3.5;
      ctx.beginPath();
      ctx.moveTo(BP_BOX.x + i, BP_BOX.y);
      ctx.lineTo(BP_BOX.x + i, BP_BOX.y + len);
      ctx.moveTo(BP_BOX.x, BP_BOX.y + i);
      ctx.lineTo(BP_BOX.x + len, BP_BOX.y + i);
      ctx.stroke();
    }

    // Crisp corner drafting L-brackets inside table
    ctx.strokeStyle = "rgba(155, 248, 255, 0.45)";
    ctx.lineWidth = 1.4;
    const bLen = 10;
    const bx1 = BP_BOX.x + 4;
    const by1 = BP_BOX.y + 4;
    const bx2 = BP_BOX.x + BP_BOX.w - 4;
    const by2 = BP_BOX.y + BP_BOX.h - 4;
    ctx.beginPath();
    ctx.moveTo(bx1, by1 + bLen); ctx.lineTo(bx1, by1); ctx.lineTo(bx1 + bLen, by1);
    ctx.moveTo(bx2 - bLen, by1); ctx.lineTo(bx2, by1); ctx.lineTo(bx2, by1 + bLen);
    ctx.moveTo(bx1, by2 - bLen); ctx.lineTo(bx1, by2); ctx.lineTo(bx1 + bLen, by2);
    ctx.moveTo(bx2 - bLen, by2); ctx.lineTo(bx2, by2); ctx.lineTo(bx2, by2 - bLen);
    ctx.stroke();

    // Subtle schematic stamp watermark in lower-right corner
    ctx.font = "700 7.5px ui-monospace, monospace";
    ctx.fillStyle = "rgba(120, 234, 255, 0.36)";
    ctx.textAlign = "right";
    ctx.fillText("REF • 1:1", BP_BOX.x + BP_BOX.w - 6, BP_BOX.y + BP_BOX.h - 6);
    ctx.textAlign = "left";

    ctx.restore();

    // Crisp cyan inner border (subtle brighter pulse when Node A hits playable boundary)
    const atEdge = Boolean(state.player.atBoundary && state.mode === "playing");
    ctx.save();
    if (atEdge) {
      ctx.shadowColor = "#ffcf5c";
      ctx.shadowBlur = 12;
    }
    ctx.strokeStyle = atEdge ? "#ffe28a" : ratioMatched ? "#38e8ff" : "#ffcf5c";
    ctx.lineWidth = atEdge ? 2.4 : 1.6;
    roundRect(ctx, BP_BOX.x, BP_BOX.y, BP_BOX.w, BP_BOX.h, 8);
    ctx.stroke();
    ctx.restore();

    // Brass corner rivets
    [
      [BP_BOX.x - 4, BP_BOX.y - 4],
      [BP_BOX.x + BP_BOX.w + 4, BP_BOX.y - 4],
      [BP_BOX.x - 4, BP_BOX.y + BP_BOX.h + 4],
      [BP_BOX.x + BP_BOX.w + 4, BP_BOX.y + BP_BOX.h + 4],
    ].forEach(([rx, ry]) => drawRivet(rx, ry, 3.6));

    // Pill title badge above miniature blueprint reference
    drawPillBadge(
      BP_CENTER.x,
      BP_BOX.y - 24,
      "BLUEPRINT REF • TRACE A",
      ratioMatched ? "rgba(56, 232, 255, 0.72)" : "rgba(255, 207, 92, 0.72)",
      ratioMatched ? "#9df7ff" : "#ffe28a",
      9.2
    );

    // Pill status badge below miniature blueprint showing target ratio & completion %
    drawPillBadge(
      BP_CENTER.x,
      BP_BOX.y + BP_BOX.h + 24,
      `TGT ${stage.targetRatio.toFixed(1)}×  •  ${pct}% DONE`,
      ratioMatched ? "rgba(62, 242, 168, 0.65)" : "rgba(255, 207, 92, 0.65)",
      ratioMatched ? "#3ef2a8" : "#ffcf5c",
      9.2
    );
  }

  function drawBlueprintAndProgress(stage, ratioMatched, def) {
    const t = state.ambientTime;
    const targetR = stage.targetRatio;

    // 1. Guide lines on MINIATURE cyan lighthouse blueprint reference
    for (const seg of stage.segments) {
      // Soft glowing cyan blueprint under-stroke for unmistakable readability
      ctx.strokeStyle = "rgba(56, 232, 255, 0.2)";
      ctx.lineWidth = 5.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(seg.p1.x, seg.p1.y);
      ctx.lineTo(seg.p2.x, seg.p2.y);
      ctx.stroke();

      // Crisp cyan schematic reference line connecting blueprint vertices
      ctx.strokeStyle = "rgba(124, 240, 255, 0.72)";
      ctx.lineWidth = 1.9;
      ctx.setLineDash([4, 3.5]);
      ctx.beginPath();
      ctx.moveTo(seg.p1.x, seg.p1.y);
      ctx.lineTo(seg.p2.x, seg.p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Traced bright glowing cyan line over completed portion
      ctx.strokeStyle = "#4ff0ff";
      ctx.shadowColor = "#38e8ff";
      ctx.shadowBlur = 10;
      ctx.lineWidth = 3.2;
      drawTracedSamples(seg.samples, 1.0, false);
      ctx.shadowBlur = 0;
    }

    // 2. Guide lines on GIANT WALL (always at target scale ratio!)
    for (const seg of stage.segments) {
      const wp1 = projectPoint(seg.p1.x, seg.p1.y, targetR);
      const wp2 = projectPoint(seg.p2.x, seg.p2.y, targetR);

      // Soft blueprint glow underneath
      ctx.strokeStyle = ratioMatched ? "rgba(56, 232, 255, 0.28)" : "rgba(255, 195, 92, 0.24)";
      ctx.lineWidth = 10;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(wp1.x, wp1.y);
      ctx.lineTo(wp2.x, wp2.y);
      ctx.stroke();

      // Dashed cyan guide line
      ctx.strokeStyle = ratioMatched ? "rgba(110, 238, 255, 0.68)" : "rgba(255, 207, 92, 0.55)";
      ctx.lineWidth = 2.6;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(wp1.x, wp1.y);
      ctx.lineTo(wp2.x, wp2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Completed golden molten-light line welded onto the giant wall
      ctx.strokeStyle = "#ffe082";
      ctx.shadowColor = "#ffcf5c";
      ctx.shadowBlur = 14;
      ctx.lineWidth = 5.5;
      drawTracedSamples(seg.samples, targetR, true);
      ctx.shadowBlur = 0;
    }

    // 3. If scale ratio doesn't match, show a translucent preview silhouette at current ratio
    if (!ratioMatched) {
      ctx.save();
      ctx.globalAlpha = 0.22 + 0.08 * Math.sin(t * 7);
      ctx.strokeStyle = "#ff6d87";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      for (const seg of stage.segments) {
        const gp1 = projectPoint(seg.p1.x, seg.p1.y, state.visualRatio);
        const gp2 = projectPoint(seg.p2.x, seg.p2.y, state.visualRatio);
        ctx.beginPath();
        ctx.moveTo(gp1.x, gp1.y);
        ctx.lineTo(gp2.x, gp2.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Connected Reference Points & Energy Waypoint Nodes on both table and wall
    // Find nearest untraced blueprint reference point to give a subtle next-point pulse
    let nearestWp = null;
    let nearestDist = Infinity;
    for (const wp of stage.waypoints) {
      if (!wp.reached) {
        const d = Math.hypot(wp.x - state.player.x, wp.y - state.player.y);
        if (d < nearestDist) {
          nearestDist = d;
          nearestWp = wp;
        }
      }
    }

    for (const wp of stage.waypoints) {
      const pulse = 1 + 0.18 * Math.sin(t * 5 + wp.x);
      const isNearest = wp === nearestWp && state.mode === "playing";

      // Miniature cyan blueprint reference point (ring + glowing center dot)
      if (wp.reached) {
        ctx.fillStyle = "#3ef2a8";
        ctx.shadowColor = "#3ef2a8";
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(wp.x, wp.y, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      } else {
        if (isNearest) {
          ctx.strokeStyle = "rgba(255, 224, 130, 0.75)";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(wp.x, wp.y, 7.2 * pulse, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = "#041a30";
        ctx.strokeStyle = isNearest ? "#ffe28a" : "#38e8ff";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(wp.x, wp.y, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isNearest ? "#ffea9f" : "#c7fbff";
        ctx.beginPath();
        ctx.arc(wp.x, wp.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Wall node
      const wPt = projectPoint(wp.x, wp.y, targetR);
      if (wp.reached) {
        ctx.fillStyle = "#41f2a6";
        ctx.shadowColor = "#41f2a6";
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(wPt.x, wPt.y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      } else {
        ctx.strokeStyle = "rgba(255, 207, 92, 0.78)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(wPt.x, wPt.y, 8 * pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "rgba(255, 224, 130, 0.45)";
        ctx.beginPath();
        ctx.arc(wPt.x, wPt.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Faint sea-fog refraction wobble indicator when in Fog in Level 2
    if (def.fogActive && state.inFog) {
      ctx.save();
      ctx.strokeStyle = "rgba(120, 240, 255, 0.35)";
      ctx.lineWidth = 2;
      const bPt = projectPoint(state.player.x, state.player.y, state.visualRatio);
      const wobX = Math.sin(t * 22) * 10;
      const wobY = Math.cos(t * 17) * 6;
      ctx.beginPath();
      ctx.arc(bPt.x + wobX, bPt.y + wobY, 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawTracedSamples(samples, ratio, onWall) {
    let drawing = false;
    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.traced) {
        const pt = onWall ? projectPoint(s.x, s.y, ratio) : s;
        if (!drawing) {
          ctx.moveTo(pt.x, pt.y);
          drawing = true;
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      } else {
        drawing = false;
      }
    }
    ctx.stroke();
  }

  function drawTrailingShadow(stage) {
    const hist = state.history;
    if (hist.length < 2) return;

    // Draw faded trailing ribbon behind player (both on Blueprint Table and Giant Wall!)
    const maxPts = hist.length;
    ctx.save();
    ctx.lineCap = "round";
    for (let i = 1; i < maxPts; i += 2) {
      const frac = i / maxPts;
      const p0 = hist[i - 1];
      const p1 = hist[i];
      ctx.strokeStyle = `rgba(186, 72, 255, ${frac * 0.42})`;
      ctx.lineWidth = 1.5 + frac * 3;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();

      // Faint wall echo ribbon
      const w0 = projectPoint(p0.x, p0.y, stage.targetRatio);
      const w1 = projectPoint(p1.x, p1.y, stage.targetRatio);
      ctx.strokeStyle = `rgba(170, 62, 240, ${frac * 0.25})`;
      ctx.lineWidth = 2 + frac * 4;
      ctx.beginPath();
      ctx.moveTo(w0.x, w0.y);
      ctx.lineTo(w1.x, w1.y);
      ctx.stroke();
    }
    ctx.restore();

    const sx = state.shadow.x;
    const sy = state.shadow.y;
    const sb = projectPoint(sx, sy, stage.targetRatio);
    const t = state.ambientTime;

    if (!state.shadow.armed) {
      // Countdown ring before shadow arms at exactly 3.000s
      const frac = Math.min(1, state.gameTimeMs / SHADOW_DELAY_MS);
      const rem = Math.max(0, (SHADOW_DELAY_MS - state.gameTimeMs) / 1000);
      ctx.save();
      ctx.strokeStyle = "rgba(255, 102, 138, 0.85)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx, sy, 18 * (1 - frac * 0.45), -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      ctx.stroke();
      ctx.font = "800 10px ui-monospace, monospace";
      ctx.fillStyle = "#ff99ad";
      ctx.textAlign = "center";
      ctx.fillText(`-${rem.toFixed(1)}s`, sx, sy - 20);
      ctx.restore();
      return;
    }

    // Armed & lethal trailing shadow hazard (Blueprint Node A')
    const glow = ctx.createRadialGradient(sx, sy, 2, sx, sy, 28);
    glow.addColorStop(0, "rgba(255, 65, 110, 0.95)");
    glow.addColorStop(0.45, "rgba(148, 38, 224, 0.6)");
    glow.addColorStop(1, "rgba(40, 0, 70, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sx, sy, 28, 0, Math.PI * 2);
    ctx.fill();

    // Jagged rotating refraction ring
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(t * 3.8);
    ctx.strokeStyle = "#ff5b7e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const r = i % 2 === 0 ? 12 : 7;
      if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#160324";
    ctx.beginPath();
    ctx.arc(0, 0, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.font = "800 9px ui-monospace, monospace";
    ctx.fillStyle = "#ff8fa3";
    ctx.textAlign = "center";
    ctx.fillText("−3.0s", sx, sy - 16);

    // Projected giant wall shadow echo (B')
    const wallGlow = ctx.createRadialGradient(sb.x, sb.y, 4, sb.x, sb.y, 44);
    wallGlow.addColorStop(0, "rgba(255, 60, 108, 0.72)");
    wallGlow.addColorStop(0.5, "rgba(128, 28, 204, 0.4)");
    wallGlow.addColorStop(1, "rgba(30, 0, 60, 0)");
    ctx.fillStyle = wallGlow;
    ctx.beginPath();
    ctx.arc(sb.x, sb.y, 44, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#1a042b";
    ctx.strokeStyle = "#ff5b7e";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(sb.x, sb.y, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = "left";
  }

  function drawBeaconBeamToPrism(prismB, ratioMatched) {
    const lx = 1138;
    const lanternY = 178;
    const t = state.ambientTime;
    const onPath = state.player.onPath;

    const dx = prismB.x - lx;
    const dy = prismB.y - lanternY;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // 1. Wide outer atmospheric collector beam from lantern to Prism B
    const outerGrad = ctx.createLinearGradient(lx, lanternY, prismB.x, prismB.y);
    outerGrad.addColorStop(0, "rgba(255, 232, 150, 0.34)");
    outerGrad.addColorStop(
      0.55,
      onPath
        ? "rgba(255, 214, 102, 0.24)"
        : ratioMatched
          ? "rgba(56, 232, 255, 0.16)"
          : "rgba(255, 110, 128, 0.16)"
    );
    outerGrad.addColorStop(
      1,
      onPath
        ? "rgba(255, 224, 124, 0.44)"
        : ratioMatched
          ? "rgba(56, 232, 255, 0.34)"
          : "rgba(255, 92, 118, 0.26)"
    );
    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    ctx.moveTo(lx + nx * 13, lanternY + ny * 13);
    ctx.lineTo(prismB.x + nx * 24, prismB.y + ny * 24);
    ctx.lineTo(prismB.x - nx * 24, prismB.y - ny * 24);
    ctx.lineTo(lx - nx * 13, lanternY - ny * 13);
    ctx.closePath();
    ctx.fill();

    // 2. Focused optical core shaft connecting lantern directly into the prism crystal
    const coreGrad = ctx.createLinearGradient(lx, lanternY, prismB.x, prismB.y);
    coreGrad.addColorStop(0, "rgba(255, 252, 224, 0.72)");
    coreGrad.addColorStop(0.5, onPath ? "rgba(255, 232, 138, 0.48)" : ratioMatched ? "rgba(128, 240, 255, 0.42)" : "rgba(255, 148, 165, 0.36)");
    coreGrad.addColorStop(1, "rgba(255, 255, 255, 0.78)");
    ctx.strokeStyle = coreGrad;
    ctx.lineWidth = onPath ? 3.4 : 2.2;
    ctx.beginPath();
    ctx.moveTo(lx, lanternY);
    ctx.lineTo(prismB.x, prismB.y);
    ctx.stroke();

    // 3. Traveling luminous photon pulses streaming from the lighthouse to Prism B
    const pulseCount = onPath ? 5 : 3;
    for (let i = 0; i < pulseCount; i++) {
      const u = ((t * (onPath ? 0.95 : 0.6) + i / pulseCount) % 1);
      const px = lx + dx * u;
      const py = lanternY + dy * u;
      const pr = (onPath ? 4.2 : 3.0) * (0.7 + 0.3 * Math.sin(u * Math.PI));
      const pGrad = ctx.createRadialGradient(px, py, 0, px, py, pr * 3);
      pGrad.addColorStop(0, onPath ? "rgba(255, 250, 212, 0.85)" : ratioMatched ? "rgba(145, 245, 255, 0.7)" : "rgba(255, 135, 152, 0.65)");
      pGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = pGrad;
      ctx.beginPath();
      ctx.arc(px, py, pr * 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Prism receptor flare ring on entry side of Prism B
    const entryX = prismB.x - (dx / len) * 18;
    const entryY = prismB.y - (dy / len) * 18;
    ctx.strokeStyle = ratioMatched ? "rgba(145, 245, 255, 0.55)" : "rgba(255, 135, 152, 0.45)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(entryX + nx * 10, entryY + ny * 10);
    ctx.lineTo(entryX - nx * 10, entryY - ny * 10);
    ctx.stroke();

    ctx.restore();
  }

  function drawPillBadge(x, y, text, borderColor, textColor, fontSize = 9.5) {
    ctx.save();
    ctx.font = `800 ${fontSize}px ui-monospace, "Cascadia Code", Consolas, monospace`;
    const w = Math.ceil(ctx.measureText(text).width) + 12;
    const h = fontSize + 7;
    const rx = Math.max(6, Math.min(CANVAS_W - w - 6, x - w / 2));
    const ry = Math.max(6, Math.min(CANVAS_H - h - 6, y - h / 2));

    ctx.fillStyle = "rgba(4, 14, 28, 0.9)";
    roundRect(ctx, rx, ry, w, h, 5);
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1.1;
    roundRect(ctx, rx, ry, w, h, 5);
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, rx + w / 2, ry + h / 2 + 0.5);
    ctx.restore();
  }

  function drawPantographMechanism(j, ratioMatched) {
    const t = state.ambientTime;
    const ocAng = Math.atan2(j.C.y - j.O.y, j.C.x - j.O.x);
    const cbAng = Math.atan2(j.B.y - j.C.y, j.B.x - j.C.x);

    // 1. Subtle parallelogram linkage interior tint (C - D - A - E) for instant geometric clarity
    ctx.save();
    ctx.fillStyle = ratioMatched
      ? "rgba(56, 232, 255, 0.055)"
      : "rgba(255, 207, 92, 0.048)";
    ctx.beginPath();
    ctx.moveTo(j.C.x, j.C.y);
    ctx.lineTo(j.D.x, j.D.y);
    ctx.lineTo(j.A.x, j.A.y);
    ctx.lineTo(j.E.x, j.E.y);
    ctx.closePath();
    ctx.fill();

    // Fine glowing inner outline emphasizing the parallelogram symmetry
    ctx.strokeStyle = ratioMatched
      ? "rgba(56, 232, 255, 0.2)"
      : "rgba(255, 207, 92, 0.18)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // 2. Ground-projected collinear scaling ray from Anchor O -> Node A -> Prism B
    ctx.save();
    ctx.strokeStyle = ratioMatched
      ? "rgba(56, 232, 255, 0.34)"
      : "rgba(255, 207, 92, 0.28)";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.moveTo(j.O.x, j.O.y);
    ctx.lineTo(j.B.x, j.B.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Crisp traveling alignment chevrons along the ray O -> A -> B
    const rayDx = j.B.x - j.O.x;
    const rayDy = j.B.y - j.O.y;
    const rayAng = Math.atan2(rayDy, rayDx);
    [0.36, 0.68].forEach((frac, idx) => {
      const u = (frac + (t * 0.14)) % 0.92;
      if (u < 0.08) return;
      const cx = j.O.x + rayDx * u;
      const cy = j.O.y + rayDy * u;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rayAng);
      ctx.strokeStyle = ratioMatched
        ? `rgba(110, 240, 255, ${0.42 - idx * 0.08})`
        : `rgba(255, 212, 118, ${0.38 - idx * 0.08})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-4, -4);
      ctx.lineTo(2, 0);
      ctx.lineTo(-4, 4);
      ctx.stroke();
      ctx.restore();
    });
    ctx.restore();

    // 3. Layered mechanical arm drop shadows
    const drawShadowBar = (p1, p2, w) => {
      ctx.save();
      ctx.strokeStyle = "rgba(0, 0, 0, 0.44)";
      ctx.lineWidth = w;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(p1.x + 5, p1.y + 9);
      ctx.lineTo(p2.x + 5, p2.y + 9);
      ctx.stroke();
      ctx.restore();
    };
    drawShadowBar(j.O, j.C, 16);
    drawShadowBar(j.C, j.B, 16);
    drawShadowBar(j.D, j.A, 11);
    drawShadowBar(j.E, j.A, 11);

    // 4. Inner parallelogram struts (machined steel + cyan highlight edge)
    drawMechanicalBar(j.D, j.A, 9, "#4f728f", "#c9ebff", "steel");
    drawMechanicalBar(j.E, j.A, 9, "#4f728f", "#c9ebff", "steel");

    // 5. Primary long outer pantograph brass truss arms (O -> C -> B)
    drawMechanicalBar(j.O, j.C, 14, "#9d6e22", "#ffe296", "brass");
    drawMechanicalBar(j.C, j.B, 14, "#9d6e22", "#ffe296", "brass");

    // 6. Scale calibration notch detents (2.0×, 2.5×, 3.0×) etched along arms O->C and C->B
    SCALE_RATIOS.forEach((r) => {
      const inv = 1 / r;
      const isSelected = Math.abs(state.ratio - r) < 0.01;
      const isTarget = Math.abs(getTargetRatio() - r) < 0.01;
      const dotColor = isSelected ? "#3ef2a8" : isTarget ? "#38e8ff" : "rgba(255, 224, 148, 0.55)";

      const dPt = { x: j.O.x + inv * (j.C.x - j.O.x), y: j.O.y + inv * (j.C.y - j.O.y) };
      const ePt = { x: j.C.x + inv * (j.B.x - j.C.x), y: j.C.y + inv * (j.B.y - j.C.y) };
      [dPt, ePt].forEach((pt, idx) => {
        const ang = idx === 0 ? ocAng : cbAng;
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(ang);
        ctx.strokeStyle = dotColor;
        ctx.lineWidth = isSelected || isTarget ? 2.2 : 1.3;
        ctx.beginPath();
        ctx.moveTo(0, -8.5);
        ctx.lineTo(0, 8.5);
        ctx.stroke();
        ctx.restore();
      });
    });

    // 7. Fixed Anchor Pivot O (bolted octagonal pedestal mount + brass gear bearing)
    drawAnchorMount(j.O.x, j.O.y);
    drawJointHub(j.O.x, j.O.y, 16, "#e3b256", "#fff4c9", true);
    drawPillBadge(j.O.x + 2, j.O.y - 34, "ANCHOR O", "rgba(255, 207, 92, 0.65)", "#ffdf85");

    // 8. Upper Articulated Elbow Pivot C (heavy dual-flange brass gear hinge)
    drawJointHub(j.C.x, j.C.y, 13, "#d4a145", "#ffe9a8", true);
    drawPillBadge(j.C.x, Math.max(20, j.C.y - 26), "PIVOT C", "rgba(255, 207, 92, 0.55)", "#ffe399", 9);

    // 9. Machined Sliding Ratio Collars D & E oriented cleanly along their parent arms
    drawSlidingCollar(j.D.x, j.D.y, ocAng, ratioMatched, "D");
    drawSlidingCollar(j.E.x, j.E.y, cbAng, ratioMatched, "E");

    // 10. Live Scale Ratio indicator badge cleanly docked beside collar D
    const badgeColor = ratioMatched ? "#3ef2a8" : "#ffcf5c";
    const badgeText = ratioMatched
      ? `SCALE ${state.visualRatio.toFixed(1)}× ✓`
      : `SCALE ${state.visualRatio.toFixed(1)}×`;
    drawPillBadge(j.D.x, Math.max(20, j.D.y - 28), badgeText, badgeColor, badgeColor, 9.5);
  }

  function drawAnchorMount(x, y) {
    ctx.save();
    ctx.translate(x, y);
    // Heavy bolted octagonal mounting flange
    ctx.fillStyle = "#102135";
    ctx.strokeStyle = "#b88a36";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const r = 24;
      if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Four anchor corner mounting bolts
    [0, 1, 2, 3].forEach((i) => {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      drawRivet(Math.cos(a) * 18.5, Math.sin(a) * 18.5, 2.5);
    });
    ctx.restore();
  }

  function drawSlidingCollar(x, y, armAngle, ratioMatched, label) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(armAngle);

    // Outer drop shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
    roundRect(ctx, -14, -10, 30, 24, 5);
    ctx.fill();

    // Machined clamp sleeve straddling the brass arm
    const sleeveGrad = ctx.createLinearGradient(0, -11, 0, 11);
    sleeveGrad.addColorStop(0, "#1c4a6b");
    sleeveGrad.addColorStop(0.5, "#0d2942");
    sleeveGrad.addColorStop(1, "#081929");
    ctx.fillStyle = sleeveGrad;
    roundRect(ctx, -15, -11, 30, 22, 4);
    ctx.fill();
    ctx.strokeStyle = ratioMatched ? "#38e8ff" : "#ffcf5c";
    ctx.lineWidth = 1.6;
    roundRect(ctx, -15, -11, 30, 22, 4);
    ctx.stroke();

    // Clamping side flanges + brass thumbscrew caps
    ctx.fillStyle = "#d9a94c";
    ctx.fillRect(-10, -14, 20, 3);
    ctx.fillRect(-10, 11, 20, 3);

    // Glowing cyan vernier center window + pin hub
    ctx.fillStyle = ratioMatched ? "#3ef2a8" : "#38e8ff";
    ctx.shadowColor = ratioMatched ? "#3ef2a8" : "#38e8ff";
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.arc(0, 0, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(0, 0, 1.8, 0, Math.PI * 2);
    ctx.fill();

    // Keep sleeve label upright
    ctx.rotate(-armAngle);
    ctx.font = "800 8px ui-monospace, monospace";
    ctx.fillStyle = "#bfefff";
    ctx.textAlign = "center";
    ctx.fillText(label, 0, 21);
    ctx.restore();
  }

  function drawMechanicalBar(p1, p2, width, baseColor, hiColor, style = "brass") {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ang = Math.atan2(dy, dx);

    ctx.save();
    ctx.translate(p1.x, p1.y);
    ctx.rotate(ang);

    // 1. Dark outer machined flange outline
    ctx.fillStyle = style === "brass" ? "#1d1407" : "#0b1a29";
    roundRect(ctx, -width * 0.5, -width * 0.5 - 1.5, len + width, width + 3, width * 0.55);
    ctx.fill();

    // 2. Cylindrical metallic gradient arm body
    const bodyGrad = ctx.createLinearGradient(0, -width * 0.5, 0, width * 0.5);
    if (style === "brass") {
      bodyGrad.addColorStop(0, hiColor);
      bodyGrad.addColorStop(0.28, "#d4a145");
      bodyGrad.addColorStop(0.7, baseColor);
      bodyGrad.addColorStop(1, "#5c3d11");
    } else {
      bodyGrad.addColorStop(0, hiColor);
      bodyGrad.addColorStop(0.32, "#7ca5c4");
      bodyGrad.addColorStop(0.72, baseColor);
      bodyGrad.addColorStop(1, "#274159");
    }
    ctx.fillStyle = bodyGrad;
    roundRect(ctx, -width * 0.42, -width * 0.46, len + width * 0.84, width * 0.92, width * 0.45);
    ctx.fill();

    // 3. Recessed machined truss slot channel down the middle of the arm
    const slotPad = Math.min(26, len * 0.16);
    if (len > slotPad * 2 + 12) {
      const slotH = Math.max(2.6, width * 0.34);
      ctx.fillStyle = style === "brass" ? "rgba(38, 24, 6, 0.72)" : "rgba(7, 22, 38, 0.75)";
      roundRect(ctx, slotPad, -slotH / 2, len - slotPad * 2, slotH, slotH / 2);
      ctx.fill();

      // Subtle glowing inner optical track line inside the slot
      ctx.strokeStyle = style === "brass" ? "rgba(255, 224, 138, 0.35)" : "rgba(56, 232, 255, 0.45)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(slotPad + 4, 0);
      ctx.lineTo(len - slotPad - 4, 0);
      ctx.stroke();

      // Machined truss rivets evenly spaced along arm flanges
      const step = style === "brass" ? 56 : 44;
      for (let rx = slotPad; rx <= len - slotPad; rx += step) {
        ctx.fillStyle = style === "brass" ? "#ffeaab" : "#d4f3ff";
        ctx.beginPath();
        ctx.arc(rx, -width * 0.3, 1.0, 0, Math.PI * 2);
        ctx.arc(rx, width * 0.3, 1.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Crisp specular top-edge highlight reflection
    ctx.strokeStyle = hiColor;
    ctx.lineWidth = Math.max(1.1, width * 0.14);
    ctx.globalAlpha = 0.72;
    ctx.beginPath();
    ctx.moveTo(4, -width * 0.33);
    ctx.lineTo(len - 4, -width * 0.33);
    ctx.stroke();

    ctx.restore();
  }

  function drawJointHub(x, y, r, rim, core, withGear = false) {
    ctx.save();
    ctx.translate(x, y);

    // Subtle dark drop shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.beginPath();
    ctx.arc(2, 4, r + 3, 0, Math.PI * 2);
    ctx.fill();

    // Optional outer machined gear teeth ring for major structural pivots
    if (withGear) {
      ctx.fillStyle = "#261b0b";
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1.4;
      const teeth = 12;
      ctx.beginPath();
      for (let i = 0; i < teeth * 2; i++) {
        const a = (i / (teeth * 2)) * Math.PI * 2;
        const rad = i % 2 === 0 ? r + 3.2 : r + 0.6;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Outer dark gunmetal housing ring
    ctx.fillStyle = "#101b29";
    ctx.beginPath();
    ctx.arc(0, 0, r + 1.5, 0, Math.PI * 2);
    ctx.fill();

    // Brushed metallic bevel rim
    const rimGrad = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.15, 0, 0, r);
    rimGrad.addColorStop(0, core);
    rimGrad.addColorStop(0.55, rim);
    rimGrad.addColorStop(1, "#4a3310");
    ctx.fillStyle = rimGrad;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    // Recessed inner bearing race ring
    ctx.strokeStyle = "rgba(10, 18, 28, 0.68)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.66, 0, Math.PI * 2);
    ctx.stroke();

    // Luminous pivot center pin
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.38, 0, Math.PI * 2);
    ctx.fill();

    // Crisp micro specular glint on hub pin
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(-r * 0.12, -r * 0.12, Math.max(1.2, r * 0.13), 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawRivet(x, y, r) {
    ctx.fillStyle = "#3f2e12";
    ctx.beginPath();
    ctx.arc(x, y, r + 0.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f2c970";
    ctx.beginPath();
    ctx.arc(x, y, r * 0.75, 0, Math.PI * 2);
    ctx.fill();
  }

  function pushScaledTrailPoint(ptA, ptB) {
    const lastA = state.trailA[state.trailA.length - 1];
    if (!lastA || Math.hypot(ptA.x - lastA.x, ptA.y - lastA.y) >= 2.2) {
      state.trailA.push({ x: ptA.x, y: ptA.y, life: 1.0 });
      state.trailB.push({ x: ptB.x, y: ptB.y, life: 1.0 });
      if (state.trailA.length > 26) state.trailA.shift();
      if (state.trailB.length > 26) state.trailB.shift();
    }
  }

  function drawScaledMotionTrails(ratioMatched) {
    const drawRibbon = (pts, rgb, baseWidth) => {
      if (pts.length < 2) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const frac = i / pts.length;
        const alpha = Math.max(0, Math.min(1, p1.life * frac * 0.72));
        ctx.strokeStyle = `rgba(${rgb}, ${alpha})`;
        ctx.lineWidth = Math.max(1.2, baseWidth * frac);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
    };

    // Miniature Node A cyan trail + simultaneously enlarged Prism B golden/cyan trail
    drawRibbon(state.trailA, ratioMatched ? "56, 232, 255" : "255, 196, 92", 4.0);
    drawRibbon(
      state.trailB,
      state.player.onPath ? "255, 214, 98" : ratioMatched ? "62, 242, 168" : "255, 110, 128",
      7.2
    );
  }

  function drawNodes(j, ratioMatched) {
    const t = state.ambientTime;
    const onPath = state.player.onPath;

    // --- NODE A: Precision Tracing Stylus ---
    const aAccent = onPath ? "#3ef2a8" : ratioMatched ? "#38e8ff" : "#ff637e";
    const aGlowColor = onPath
      ? "rgba(62, 242, 168, 0.88)"
      : ratioMatched
        ? "rgba(56, 232, 255, 0.82)"
        : "rgba(255, 85, 110, 0.82)";

    const aGlow = ctx.createRadialGradient(j.A.x, j.A.y, 2, j.A.x, j.A.y, 32);
    aGlow.addColorStop(0, aGlowColor);
    aGlow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = aGlow;
    ctx.beginPath();
    ctx.arc(j.A.x, j.A.y, 32, 0, Math.PI * 2);
    ctx.fill();

    // Brass stylus gimbal ring + pulsing crosshair reticle
    ctx.save();
    ctx.translate(j.A.x, j.A.y);
    ctx.strokeStyle = aAccent;
    ctx.lineWidth = 2;
    const rA = 12 + Math.sin(t * 7) * 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, rA, 0, Math.PI * 2);
    ctx.stroke();

    // Four cardinal precision crosshair ticks
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + t * 0.4;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (rA - 3.5), Math.sin(a) * (rA - 3.5));
      ctx.lineTo(Math.cos(a) * (rA + 4.5), Math.sin(a) * (rA + 4.5));
      ctx.stroke();
    }

    // Inner brass collet collar holding the stylus tip
    ctx.fillStyle = "#162435";
    ctx.strokeStyle = "#f2c970";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Luminous pinpoint tracing stylus core
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // --- NODE B: Gimbaled Optical Prism Emitter ---
    const bAccent = onPath ? "#ffdf7a" : ratioMatched ? "#38e8ff" : "#ff637e";
    const bCoreColor = onPath ? "#fff6c8" : ratioMatched ? "#aaf7ff" : "#ff9fb0";
    const bHaloColor = onPath
      ? "rgba(255, 207, 92, 0.78)"
      : ratioMatched
        ? "rgba(56, 232, 255, 0.58)"
        : "rgba(255, 79, 109, 0.56)";

    const bGlow = ctx.createRadialGradient(j.B.x, j.B.y, 4, j.B.x, j.B.y, onPath ? 54 : 42);
    bGlow.addColorStop(0, bCoreColor);
    bGlow.addColorStop(0.32, bHaloColor);
    bGlow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = bGlow;
    ctx.beginPath();
    ctx.arc(j.B.x, j.B.y, onPath ? 54 : 42, 0, Math.PI * 2);
    ctx.fill();

    // Subtle spectral dispersion fan emerging from Prism B while calibrated on path
    if (onPath) {
      ctx.save();
      ctx.translate(j.B.x, j.B.y);
      ctx.globalCompositeOperation = "lighter";
      ["rgba(56,232,255,0.22)", "rgba(255,224,130,0.24)", "rgba(62,242,168,0.18)"].forEach((col, i) => {
        ctx.rotate(0.28 + t * 0.6 + i * 2.09);
        ctx.strokeStyle = col;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(36, 0);
        ctx.stroke();
      });
      ctx.restore();
    }

    // Outer brass gimbal cradle mounting ring connected cleanly to arm C->B
    ctx.save();
    ctx.translate(j.B.x, j.B.y);
    ctx.strokeStyle = "#d9a94c";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(0, 0, 21.5, 0, Math.PI * 2);
    ctx.stroke();

    // Four machined cradle mounting brackets
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      ctx.strokeStyle = "#8a621c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 18.5, Math.sin(a) * 18.5);
      ctx.lineTo(Math.cos(a) * 25.5, Math.sin(a) * 25.5);
      ctx.stroke();
    }
    ctx.restore();

    // Rotating faceted triangular Fresnel glass prism inside cradle
    ctx.save();
    ctx.translate(j.B.x, j.B.y);
    ctx.rotate(t * (onPath ? 2.4 : 0.95));

    const triPts = [0, 1, 2].map((i) => {
      const a = (i / 3) * Math.PI * 2 - Math.PI / 2;
      return [Math.cos(a) * 16.5, Math.sin(a) * 16.5];
    });

    const pGrad = ctx.createLinearGradient(-16, -16, 16, 16);
    pGrad.addColorStop(0, "rgba(220, 252, 255, 0.56)");
    pGrad.addColorStop(0.5, onPath ? "rgba(255, 224, 130, 0.36)" : "rgba(56, 232, 255, 0.32)");
    pGrad.addColorStop(1, "rgba(18, 92, 138, 0.45)");
    ctx.fillStyle = pGrad;
    ctx.strokeStyle = bAccent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(triPts[0][0], triPts[0][1]);
    ctx.lineTo(triPts[1][0], triPts[1][1]);
    ctx.lineTo(triPts[2][0], triPts[2][1]);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Internal optical facet refraction lines from center to vertices
    ctx.strokeStyle = "rgba(255, 255, 255, 0.48)";
    ctx.lineWidth = 1;
    triPts.forEach(([px, py]) => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(px, py);
      ctx.stroke();
    });
    ctx.restore();

    // Circular Prism Energy gauge directly encircling the gimbal ring
    const enFrac = state.energy / 100;
    ctx.strokeStyle = "rgba(6, 22, 40, 0.72)";
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(j.B.x, j.B.y, 26.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = enFrac < 0.3 ? "#ff4f6d" : enFrac < 0.55 ? "#ffcf5c" : "#3ef2a8";
    ctx.lineWidth = 2.8;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(j.B.x, j.B.y, 26.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * enFrac);
    ctx.stroke();

    // Luminous focal emitter core
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(j.B.x, j.B.y, 5.2, 0, Math.PI * 2);
    ctx.fill();

    // Crisp pill labels for crystal-clear two-node identification
    drawPillBadge(j.A.x, j.A.y + 24, "NODE A • TRACE", aAccent, "#edf8ff", 9);
    drawPillBadge(j.B.x, j.B.y + 42, "PRISM B • EMIT", bAccent, "#ffe89e", 9);
    if (state.mode === "playing" && enFrac < 0.3) {
      drawPillBadge(
        j.B.x,
        j.B.y - 40,
        `LOW EN ${Math.round(state.energy)}%`,
        "#ff4f6d",
        "#ffb5c2",
        8.8
      );
    }
  }

  function drawSeaFogBands() {
    const t = state.ambientTime;
    for (const band of state.fogBands) {
      ctx.save();

      // 1. Wide, soft, blur-like feathered blue-grey outer mist halo
      const outerPad = 48;
      const outerGrad = ctx.createLinearGradient(band.x - outerPad, 0, band.x + band.w + outerPad, 0);
      outerGrad.addColorStop(0, "rgba(78, 108, 134, 0)");
      outerGrad.addColorStop(0.24, `rgba(92, 124, 152, ${band.alpha * 0.45})`);
      outerGrad.addColorStop(0.5, `rgba(136, 166, 192, ${band.alpha * 0.72})`);
      outerGrad.addColorStop(0.76, `rgba(92, 124, 152, ${band.alpha * 0.45})`);
      outerGrad.addColorStop(1, "rgba(78, 108, 134, 0)");

      ctx.fillStyle = outerGrad;
      ctx.beginPath();
      ctx.moveTo(band.x - outerPad - band.skew, 0);
      ctx.lineTo(band.x + band.w + outerPad - band.skew, 0);
      ctx.lineTo(band.x + band.w + outerPad + band.skew, CANVAS_H);
      ctx.lineTo(band.x - outerPad + band.skew, CANVAS_H);
      ctx.closePath();
      ctx.fill();

      // 2. Core blue-grey sea-fog refraction band
      const grad = ctx.createLinearGradient(band.x, 0, band.x + band.w, 0);
      grad.addColorStop(0, "rgba(104, 138, 166, 0)");
      grad.addColorStop(0.25, `rgba(122, 154, 182, ${band.alpha * 0.78})`);
      grad.addColorStop(0.5, `rgba(168, 196, 218, ${band.alpha * 0.92})`);
      grad.addColorStop(0.75, `rgba(116, 148, 176, ${band.alpha * 0.78})`);
      grad.addColorStop(1, "rgba(104, 138, 166, 0)");

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(band.x - band.skew, 0);
      ctx.lineTo(band.x + band.w - band.skew, 0);
      ctx.lineTo(band.x + band.w + band.skew, CANVAS_H);
      ctx.lineTo(band.x + band.skew, CANVAS_H);
      ctx.closePath();
      ctx.fill();

      // 3. Soft drifting mist puffs inside the band for organic blur feel
      for (let i = 0; i < 4; i++) {
        const frac = (i + 0.5) / 4;
        const py = frac * CANVAS_H + Math.sin(t * 1.4 + i + band.phase) * 18;
        const px = band.x + band.w * 0.5 + (frac - 0.5) * band.skew * 2 + Math.cos(t * 1.1 + i) * 10;
        const r = band.w * 0.75;
        const puff = ctx.createRadialGradient(px, py, 4, px, py, r);
        puff.addColorStop(0, `rgba(176, 204, 224, ${band.alpha * 0.36})`);
        puff.addColorStop(1, "rgba(104, 138, 166, 0)");
        ctx.fillStyle = puff;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. Subtle refraction shimmer streak down the band center
      ctx.strokeStyle = `rgba(205, 228, 244, ${0.14 + 0.08 * Math.sin(t * 4.5 + band.phase)})`;
      ctx.lineWidth = 1.6;
      const midTop = band.x + band.w * 0.5 - band.skew;
      const midBot = band.x + band.w * 0.5 + band.skew;
      ctx.beginPath();
      ctx.moveTo(midTop, 0);
      ctx.lineTo(midBot, CANVAS_H);
      ctx.stroke();

      ctx.restore();
    }

    // 5. Blue-grey visibility veil when the player is inside sea fog
    if (state.inFog) {
      ctx.save();
      ctx.fillStyle = "rgba(86, 118, 146, 0.22)";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.restore();
    }
  }

  function drawStormRain() {
    ctx.save();
    ctx.strokeStyle = "rgba(170, 215, 245, 0.18)";
    ctx.lineWidth = 1;
    const advance = state.mode !== "paused";
    const dt = 0.016;
    for (const r of raindrops) {
      if (advance) {
        r.x -= r.speed * 0.24 * dt;
        r.y += r.speed * dt;
        if (r.y > CANVAS_H) {
          r.y = -20;
          r.x = Math.random() * (CANVAS_W + 220);
        }
      }
      ctx.beginPath();
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x - r.len * 0.24, r.y + r.len);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawParticlesAndText() {
    for (const p of state.particles) {
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * alpha + 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    for (const ft of state.floatingTexts) {
      const alpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = "800 13px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(2, 8, 18, 0.85)";
      ctx.fillText(ft.text, ft.x + 1, ft.y + 1);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }
  }

  function drawDiegeticLabels(def, stage, ratioMatched) {
    if (state.mode !== "playing") return;

    // Simple Level 1 inline guidance pill below pier
    if (def.id === 1) {
      ctx.save();
      ctx.fillStyle = "rgba(4, 15, 29, 0.82)";
      roundRect(ctx, 118, 535, 290, 56, 10);
      ctx.fill();
      ctx.strokeStyle = ratioMatched ? "rgba(56, 232, 255, 0.45)" : "rgba(255, 207, 92, 0.7)";
      ctx.lineWidth = 1.4;
      roundRect(ctx, 118, 535, 290, 56, 10);
      ctx.stroke();

      ctx.font = "700 11.5px 'Segoe UI', system-ui, sans-serif";
      ctx.fillStyle = ratioMatched ? "#8df3ff" : "#ffcf5c";
      ctx.fillText(
        ratioMatched
          ? "STEP 2: Trace the cyan lighthouse blueprint!"
          : `STEP 1: Match ${stage.targetRatio.toFixed(1)}× via [E] or slider`,
        134,
        558
      );
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.fillStyle = ratioMatched ? "#a9cbe4" : "#ffe296";
      ctx.fillText(
        ratioMatched
          ? "WASD / Mouse Move  •  Shift = +Energy"
          : "Watch the arms & Prism B scale live!",
        134,
        577
      );
      ctx.restore();
    } else if (def.id === 2) {
      ctx.save();
      ctx.fillStyle = "rgba(18, 6, 30, 0.8)";
      roundRect(ctx, 118, 535, 290, 56, 10);
      ctx.fill();
      ctx.strokeStyle = state.inFog ? "#38e8ff" : "rgba(255, 91, 126, 0.65)";
      ctx.lineWidth = 1.4;
      roundRect(ctx, 118, 535, 290, 56, 10);
      ctx.stroke();

      ctx.font = "700 11.5px 'Segoe UI', system-ui, sans-serif";
      ctx.fillStyle = state.inFog ? "#8df3ff" : "#ff9fb0";
      ctx.fillText(
        state.inFog
          ? "SEA-FOG REFRACTION: Rapid energy drain!"
          : !ratioMatched
            ? `STAGE SHIFT! Press [E] for ${stage.targetRatio.toFixed(1)}×`
            : "Avoid fog bands & your 3.0s trailing shadow!",
        134,
        558
      );
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.fillStyle = "#d3b9e8";
      ctx.fillText(
        `Stage ${state.stageIndex + 1}/${state.stagesData.length}  •  Target ${stage.targetRatio.toFixed(1)}×`,
        134,
        577
      );
      ctx.restore();
    }

    // Live pantograph scaling telemetry strip showing A, B, and active ratio s
    const dxA = state.player.x - ANCHOR.x;
    const dyA = state.player.y - ANCHOR.y;
    const bPt = calculateEnlargedPoint(state.player.x, state.player.y, state.visualRatio);
    ctx.save();
    ctx.fillStyle = "rgba(3, 14, 28, 0.86)";
    roundRect(ctx, 118, 600, 290, 58, 10);
    ctx.fill();
    ctx.strokeStyle = ratioMatched ? "rgba(62, 242, 168, 0.48)" : "rgba(56, 232, 255, 0.36)";
    ctx.lineWidth = 1.2;
    roundRect(ctx, 118, 600, 290, 58, 10);
    ctx.stroke();

    ctx.font = "800 10px ui-monospace, monospace";
    ctx.fillStyle = "#9df7ff";
    ctx.fillText(
      `A  Δ(${dxA.toFixed(0).padStart(3, " ")}, ${dyA.toFixed(0).padStart(3, " ")})`,
      132,
      621
    );
    ctx.fillStyle = ratioMatched ? "#3ef2a8" : "#ffcf5c";
    ctx.fillText(`× s=${state.ratio.toFixed(1)}`, 254, 621);

    ctx.fillStyle = "#ffdf85";
    ctx.fillText(
      `B  (${Math.round(bPt.x)}, ${Math.round(bPt.y)})`,
      132,
      642
    );
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillStyle = "#7fb4d6";
    ctx.fillText("B = O + s·(A − O)", 260, 642);
    ctx.restore();
  }

  function drawDangerVignette(def) {
    let intensity = 0;
    let color = "255, 65, 98";
    if (state.mode === "playing") {
      if (state.energy < 28) {
        intensity = Math.max(intensity, (1 - state.energy / 28) * 0.45);
      }
      if (def.shadowActive && state.shadow.armed && state.shadow.dist < 50) {
        intensity = Math.max(intensity, (1 - state.shadow.dist / 50) * 0.6);
      }
      if (state.inFog) {
        intensity = Math.max(intensity, 0.22);
        color = "60, 210, 240";
      }
    }
    if (intensity <= 0.01) return;
    const vg = ctx.createRadialGradient(
      CANVAS_W / 2,
      CANVAS_H / 2,
      CANVAS_H * 0.34,
      CANVAS_W / 2,
      CANVAS_H / 2,
      CANVAS_W * 0.62
    );
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, `rgba(${color}, ${intensity})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }

  function roundRect(context, x, y, w, h, r) {
    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + w - r, y);
    context.quadraticCurveTo(x + w, y, x + w, y + r);
    context.lineTo(x + w, y + h - r);
    context.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    context.lineTo(x + r, y + h);
    context.quadraticCurveTo(x, y + h, x, y + h - r);
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
  }

  // ==================== INPUT & EVENT LISTENERS ====================
  function canvasCoordsFromEvent(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = CANVAS_W / rect.width;
    const scaleY = CANVAS_H / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  function togglePauseOrStart() {
    sound.unlock();
    if (state.helpOpen) {
      closeHelp();
      return;
    }
    if (state.mode === "menu") {
      loadLevel(0, true);
    } else if (state.mode === "playing") {
      state.mode = "paused";
      updateOverlays();
      updateHud();
    } else if (state.mode === "paused") {
      state.mode = "playing";
      updateOverlays();
      updateHud();
      canvas.focus();
    } else if (state.mode === "won") {
      if (state.levelIndex === 0) loadLevel(1, true);
      else loadLevel(state.levelIndex, true);
    } else if (state.mode === "lost") {
      loadLevel(state.levelIndex, true);
    }
  }

  function openHelp() {
    if (state.helpOpen) return;
    state.helpReturnMode = state.mode === "playing" ? "paused" : state.mode;
    if (state.mode === "playing") state.mode = "paused";
    state.helpOpen = true;
    updateOverlays();
    updateHud();
  }

  function closeHelp() {
    state.helpOpen = false;
    state.mode = state.helpReturnMode;
    updateOverlays();
    updateHud();
  }

  window.addEventListener("keydown", (e) => {
    const code = e.code;
    if (
      ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(code)
    ) {
      e.preventDefault();
    }
    sound.unlock();

    if (code === "Space" && !e.repeat) {
      togglePauseOrStart();
      return;
    }
    if (code === "KeyR" && !e.repeat) {
      if (state.mode !== "menu") loadLevel(state.levelIndex, true);
      return;
    }
    if (code === "KeyM" && !e.repeat) {
      sound.setMuted(!sound.muted);
      dom.btnMuteIcon.textContent = sound.muted ? "🔇" : "🔊";
      return;
    }
    if (code === "KeyH" && !e.repeat) {
      if (state.helpOpen) closeHelp();
      else openHelp();
      return;
    }
    if (code === "Escape" && state.helpOpen) {
      closeHelp();
      return;
    }
    if (state.mode === "playing" && !e.repeat) {
      if (code === "KeyQ") stepScaleRatio(-1);
      if (code === "KeyE") stepScaleRatio(1);
    }
    keys.add(code);
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
  });

  window.addEventListener("blur", () => {
    keys.clear();
    pointer.down = false;
    pointer.active = false;
    pointer.inside = false;
  });

  canvas.addEventListener("pointerdown", (e) => {
    sound.unlock();
    const pt = canvasCoordsFromEvent(e);
    pointer.x = pt.x;
    pointer.y = pt.y;
    pointer.down = true;
    pointer.active = true;
    pointer.inside = true;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener("pointermove", (e) => {
    const pt = canvasCoordsFromEvent(e);
    pointer.x = pt.x;
    pointer.y = pt.y;
    pointer.inside = true;
    pointer.active = true;
  });

  canvas.addEventListener("pointerleave", () => {
    pointer.inside = false;
    if (!pointer.down) pointer.active = false;
  });

  canvas.addEventListener("pointerup", () => {
    pointer.down = false;
  });

  canvas.addEventListener("pointercancel", () => {
    pointer.down = false;
    pointer.active = false;
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      if (state.mode !== "playing") return;
      e.preventDefault();
      stepScaleRatio(e.deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );

  // HUD & Overlay Buttons (blur after click so Space never double-triggers!)
  dom.ratioButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.currentTarget.blur();
      setScaleRatio(parseFloat(btn.dataset.ratio));
      canvas.focus();
    });
  });

  if (dom.ratioSlider) {
    dom.ratioSlider.addEventListener("input", (e) => {
      setScaleRatio(parseFloat(e.currentTarget.value), true);
    });
    dom.ratioSlider.addEventListener("change", (e) => {
      e.currentTarget.blur();
      canvas.focus();
    });
  }

  dom.btnPause.addEventListener("click", (e) => {
    e.currentTarget.blur();
    togglePauseOrStart();
  });
  dom.btnRestart.addEventListener("click", (e) => {
    e.currentTarget.blur();
    loadLevel(state.levelIndex, true);
  });
  dom.btnMute.addEventListener("click", (e) => {
    e.currentTarget.blur();
    sound.unlock();
    sound.setMuted(!sound.muted);
    dom.btnMuteIcon.textContent = sound.muted ? "🔇" : "🔊";
  });
  dom.btnHelp.addEventListener("click", (e) => {
    e.currentTarget.blur();
    openHelp();
  });
  dom.btnCloseHelp.addEventListener("click", (e) => {
    e.currentTarget.blur();
    closeHelp();
  });

  dom.btnStartL1.addEventListener("click", () => loadLevel(0, true));
  dom.btnStartL2.addEventListener("click", () => {
    if (level2Unlocked) loadLevel(1, true);
  });
  if (dom.btnTitleHelp) {
    dom.btnTitleHelp.addEventListener("click", (e) => {
      e.currentTarget.blur();
      openHelp();
    });
  }
  if (dom.btnTitleRestart) {
    dom.btnTitleRestart.addEventListener("click", (e) => {
      e.currentTarget.blur();
      loadLevel(state.levelIndex, true);
    });
  }

  dom.btnResume.addEventListener("click", togglePauseOrStart);
  dom.btnPauseRestart.addEventListener("click", () => loadLevel(state.levelIndex, true));
  dom.btnPauseMenu.addEventListener("click", () => loadLevel(state.levelIndex, false));

  dom.btnNextLevel.addEventListener("click", () => loadLevel(1, true));
  dom.btnWinReplay.addEventListener("click", () => loadLevel(state.levelIndex, true));
  dom.btnWinMenu.addEventListener("click", () => loadLevel(0, false));

  dom.btnLoseRestart.addEventListener("click", () => loadLevel(state.levelIndex, true));
  dom.btnLoseMenu.addEventListener("click", () => loadLevel(state.levelIndex, false));

  // Responsive Hi-DPI canvas scaling
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(CANVAS_W * dpr);
    canvas.height = Math.round(CANVAS_H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener("resize", resizeCanvas);
  resizeCanvas();

  // ==================== MAIN GAME LOOP ====================
  let lastFrameTime = performance.now();
  let hudAccumulator = 0;

  function gameLoop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    update(dt);
    render();

    hudAccumulator += dt;
    if (hudAccumulator >= 0.05) {
      hudAccumulator = 0;
      updateHud();
    }

    requestAnimationFrame(gameLoop);
  }

  // Boot cleanly on menu with live animated coastal lighthouse background
  loadLevel(0, false);
  requestAnimationFrame(gameLoop);
})();
