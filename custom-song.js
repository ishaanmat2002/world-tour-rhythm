/* Custom song: pick an audio file, analyse it in the browser, and play it
   as a chart in Guitar Mode. No audio leaves the device. */
(function () {
  "use strict";

  /* ---------- analysis (pure, testable) ---------- */
  function percentile(sorted, q) {
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))];
  }

  // mono: Float32Array, sr: sample rate. Returns {dur,bpm,beats,charts}.
  function analyseAudio(mono, sr) {
    var dur = mono.length / sr;
    var hop = Math.max(64, Math.round(sr * 0.01)); // 10 ms frames
    var nF = Math.floor(mono.length / hop);
    if (nF < 100) throw new Error("too-short");

    // Three crude bands via one-pole lowpasses: low <200Hz, mid, high >2kHz.
    var aLow = 1 - Math.exp(-2 * Math.PI * 200 / sr);
    var aMid = 1 - Math.exp(-2 * Math.PI * 2000 / sr);
    var lp1 = 0, lp2 = 0;
    var eLow = new Float32Array(nF), eMid = new Float32Array(nF),
        eHigh = new Float32Array(nF), eTot = new Float32Array(nF);
    for (var f = 0; f < nF; f++) {
      var sL = 0, sM = 0, sH = 0, sT = 0, base = f * hop;
      for (var i = 0; i < hop; i++) {
        var x = mono[base + i] || 0;
        lp1 += aLow * (x - lp1);
        lp2 += aMid * (x - lp2);
        var lo = lp1, mid = lp2 - lp1, hi = x - lp2;
        sL += lo * lo; sM += mid * mid; sH += hi * hi; sT += x * x;
      }
      eLow[f] = sL / hop; eMid[f] = sM / hop; eHigh[f] = sH / hop; eTot[f] = sT / hop;
    }

    // Onset envelope: weighted positive log-energy jumps per band.
    var env = new Float32Array(nF);
    var bands = [[eLow, 1.0], [eMid, 1.25], [eHigh, 0.85]];
    for (var b = 0; b < bands.length; b++) {
      var e = bands[b][0], w = bands[b][1], prev = Math.log(e[0] + 1e-9);
      for (var f2 = 1; f2 < nF; f2++) {
        var cur = Math.log(e[f2] + 1e-9);
        if (cur > prev) env[f2] += w * (cur - prev);
        prev = cur;
      }
    }
    // Light smoothing + silence gate.
    var rmsSorted = Array.from(eTot).sort(function (a, c) { return a - c; });
    if (percentile(rmsSorted, 0.95) < 1e-6) throw new Error("no-beat");
    var gate = Math.max(percentile(rmsSorted, 0.35), 1e-7);
    var sm = new Float32Array(nF);
    for (var f3 = 0; f3 < nF; f3++) {
      var v = (env[Math.max(0, f3 - 1)] + 2 * env[f3] + env[Math.min(nF - 1, f3 + 1)]) / 4;
      sm[f3] = eTot[f3] > gate * 0.25 ? v : v * 0.25;
    }
    env = sm;

    // Beat tracking: autocorrelation of the onset envelope, 50-180 BPM.
    var bestLag = 50, bestScore = -1;
    for (var lag = 33; lag <= 120; lag++) {
      var score = 0, cnt = 0;
      for (var f4 = lag; f4 < nF; f4++) { score += env[f4] * env[f4 - lag]; cnt++; }
      score /= Math.max(1, cnt);
      var bpmL = 6000 / lag;
      var prior = Math.exp(-Math.pow(Math.log2(bpmL / 105), 2) * 1.4); // favour ~105
      if (score * prior > bestScore) { bestScore = score * prior; bestLag = lag; }
    }
    var bpm = 6000 / bestLag;
    var bestPhase = 0, bestPhaseScore = -1;
    for (var ph = 0; ph < bestLag; ph++) {
      var ps = 0;
      for (var f5 = ph; f5 < nF; f5 += bestLag) ps += env[f5];
      if (ps > bestPhaseScore) { bestPhaseScore = ps; bestPhase = ph; }
    }
    var beats = [];
    for (var bf = bestPhase; bf < nF; bf += bestLag) beats.push(Math.round(bf * 10));

    // Candidate onsets: local maxima with adaptive strength.
    var envSorted = Array.from(env).sort(function (a, c) { return a - c; });
    var floor = Math.max(percentile(envSorted, 0.82), 0.08);
    var cand = [];
    for (var f6 = 3; f6 < nF - 3; f6++) {
      var v6 = env[f6];
      if (v6 < floor) continue;
      if (v6 >= env[f6 - 1] && v6 >= env[f6 + 1] && v6 >= env[f6 - 3] && v6 >= env[f6 + 3]) {
        cand.push({ f: f6, t: f6 * 0.01, s: v6 });
      }
    }
    // If the track is very smooth, fall back to beats as candidates.
    if (cand.length < dur / 3) {
      beats.forEach(function (ms, i2) {
        if (i2 % 2 === 0) cand.push({ f: Math.round(ms / 10), t: ms / 1000, s: floor });
      });
      cand.sort(function (a, c) { return a.t - c.t; });
    }

    // Pitch class at an onset via Goertzel over 3 octaves (for lane + pluck).
    function pitchClassAt(frame) {
      var start = Math.max(0, frame * hop - 512), N = 2048, bestPc = -1, bestPow = 0;
      for (var pc = 0; pc < 12; pc++) {
        var pow = 0;
        for (var oct = 0; oct < 3; oct++) {
          var freq = 110 * Math.pow(2, pc / 12 + oct);
          var w = 2 * Math.PI * freq / sr, cw = Math.cos(w), coeff = 2 * cw;
          var q0 = 0, q1 = 0, q2 = 0;
          for (var i2 = 0; i2 < N; i2++) {
            var idx = start + i2;
            var x2 = idx < mono.length ? mono[idx] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i2 / N)) : 0;
            q0 = coeff * q1 - q2 + x2; q2 = q1; q1 = q0;
          }
          pow += q1 * q1 + q2 * q2 - coeff * q1 * q2;
        }
        if (pow > bestPow) { bestPow = pow; bestPc = pc; }
      }
      return bestPow > 1e-6 ? bestPc : -1;
    }

    function sustainAt(frame) {
      // Mean energy 0.25-0.75s after the onset vs the onset frame.
      var peak = Math.max(eTot[frame] || 0, 1e-9), sum = 0, n = 0;
      for (var f7 = frame + 25; f7 < Math.min(nF, frame + 75); f7++) { sum += eTot[f7]; n++; }
      return n ? (sum / n) / peak : 0;
    }

    var DIFFS = {
      chill:    { gap: 0.55, rate: 1.15, q: 0.55, chords: 0,   taps: false, holds: 0.30, holdGap: 1.0 },
      rockstar: { gap: 0.36, rate: 2.2,  q: 0.30, chords: 0.5, taps: true,  holds: 0.28, holdGap: 1.25 },
      legend:   { gap: 0.26, rate: 3.2,  q: 0.12, chords: 1,   taps: true,  holds: 0.28, holdGap: 1.4 }
    };
    var candSorted = cand.map(function (c) { return c.s; }).sort(function (a, c) { return a - c; });

    function buildChart(cfg) {
      var thresh = percentile(candSorted, cfg.q);
      var pool = cand.filter(function (c) { return c.s >= thresh && c.t > 2.1 && c.t < dur - 0.4; })
                     .sort(function (a, c) { return c.s - a.s; });
      var maxNotes = Math.floor(dur * cfg.rate), picked = [];
      for (var i3 = 0; i3 < pool.length && picked.length < maxNotes; i3++) {
        var c3 = pool[i3], ok = true;
        for (var j = 0; j < picked.length; j++) {
          if (Math.abs(picked[j].t - c3.t) < cfg.gap) { ok = false; break; }
        }
        if (ok) picked.push(c3);
      }
      picked.sort(function (a, c) { return a.t - c.t; });
      var strong = percentile(candSorted, 0.88);
      var notes = [], prevLane = -1, sameRun = 0;
      picked.forEach(function (c4, idx) {
        var pc = pitchClassAt(c4.f);
        var lane = pc >= 0 ? Math.min(3, Math.floor(pc / 3)) : (idx % 4);
        if (lane === prevLane) { sameRun++; if (sameRun >= 3) lane = (lane + 1 + (idx % 3)) % 4; }
        else sameRun = 0;
        prevLane = lane;
        var mask = 1 << lane, pc2 = -1, pc3 = -1;
        if (cfg.chords && c4.s >= strong) {
          var l2 = lane < 3 ? lane + 1 : lane - 1;
          mask |= 1 << l2; pc2 = (pc + 7) % 12;
          if (cfg.chords >= 1 && c4.s >= percentile(candSorted, 0.96)) {
            var l3 = (lane + 2) % 4; mask |= 1 << l3; pc3 = (pc + 4) % 12;
          }
        }
        var nextT = idx + 1 < picked.length ? picked[idx + 1].t : dur;
        var gapT = nextT - c4.t, len = 0, slideTo = -1, slideAt = 0;
        if (gapT > cfg.holdGap && (sustainAt(c4.f) > cfg.holds || gapT > 1.8)) {
          len = Math.min(gapT * 0.75, 2.2);
          if (cfg.taps && len > 1.1 && idx % 5 === 3) {
            slideTo = lane < 3 ? lane + 1 : lane - 1;
            slideAt = c4.t + len / 2;
          }
        }
        var flags = 0;
        if (cfg.taps && idx > 0 && gapT <= 0.55 && c4.t - picked[idx - 1].t <= 0.55 && idx % 5 === 4) flags |= 1;
        if (idx % 40 >= 32) flags |= 2; // star phrase: 8 of every 40
        notes.push([Math.round(c4.t * 1000), mask, Math.round(len * 1000), flags,
                    slideTo, Math.round(slideAt * 1000), pc, pc2, pc3]);
      });
      return notes;
    }

    return {
      v: 1, id: "custom", dur: dur, bpm: Math.round(bpm * 10) / 10, key: "",
      beats: beats,
      charts: {
        chill: buildChart(DIFFS.chill),
        rockstar: buildChart(DIFFS.rockstar),
        legend: buildChart(DIFFS.legend)
      }
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { analyseAudio: analyseAudio };
    return;
  }

  /* ---------- browser UI + game hookup ---------- */
  // Game internals live inside the main script's IIFE; reach them only
  // through the bridge it exposes. Bare names would be ReferenceErrors.
  var G = window.__gmBridge || {};
  var custom = { url: null, name: "", chart: null };
  window.__customSong = custom;
  window.__customChart = { analyseAudio: analyseAudio };

  function esc(t) {
    return String(t).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function msg(t) { var m = document.querySelector("#gmmsg"); if (m) m.textContent = t; }

  // The analysis builds all three difficulties up front and My() picks
  // charts[Ct.diff] at play time, so only the displayed count needs
  // re-syncing when difficulty or the selected song changes.
  var lastReadyMsg = "";
  function syncCustomMsg() {
    var m = document.querySelector("#gmmsg");
    if (!m || !G.ss || !G.Ct) return;
    var song = G.ss[G.Ct.song];
    if (custom.chart && song && song.id === "custom") {
      var notes = custom.chart.charts[G.Ct.diff] || custom.chart.charts.rockstar;
      lastReadyMsg = "Chart ready: " + notes.length + " notes · " +
        Math.round(custom.chart.bpm) + " BPM. Tap PLAY.";
      m.textContent = lastReadyMsg;
    } else if (lastReadyMsg && m.textContent === lastReadyMsg) {
      m.textContent = ""; // don't leave a stale count on a built-in song
    }
  }

  var input = document.createElement("input");
  input.type = "file";
  input.accept = "audio/*,.mp3,.m4a,.wav,.ogg,.aac,.flac";
  input.style.display = "none";
  input.id = "customfile";
  document.body.appendChild(input);

  var titleBtn = document.createElement("button");
  titleBtn.className = "btn alt"; titleBtn.id = "custombtn";
  titleBtn.textContent = "🎵 PLAY YOUR OWN SONG";
  titleBtn.style.marginTop = "14px";
  var gmBtn = document.querySelector("#gmbtn");
  if (gmBtn && gmBtn.parentNode) gmBtn.parentNode.insertBefore(titleBtn, gmBtn.nextSibling);

  var sideBtn = document.createElement("button");
  sideBtn.className = "btn alt"; sideBtn.id = "gmupload";
  sideBtn.textContent = "🎵 ADD YOUR OWN SONG";
  sideBtn.style.width = "100%"; sideBtn.style.marginTop = "4px";
  var playBtn = document.querySelector("#gmplay");
  if (playBtn && playBtn.parentNode) playBtn.parentNode.insertBefore(sideBtn, playBtn);

  function pick() { input.value = ""; input.click(); }
  titleBtn.onclick = pick;
  sideBtn.onclick = pick;

  input.onchange = function () {
    var file = input.files && input.files[0];
    if (!file) return;
    if (!document.body.classList.contains("gm") && G.Vh) G.Vh(); // land in the picker, feedback visible
    if (file.size > 60 * 1024 * 1024) { msg("That file is over 60 MB. Pick a smaller audio file."); return; }
    sideBtn.disabled = true; sideBtn.textContent = "🎧 LISTENING TO YOUR SONG…";
    msg("Building your chart…");
    setTimeout(function () { process(file); }, 60);
  };

  function done(btnText) { sideBtn.disabled = false; sideBtn.textContent = btnText || "🎵 ADD YOUR OWN SONG"; }

  function process(file) {
    file.arrayBuffer().then(function (buf) {
      if (G.V && G.V.init) { G.V.init(); }
      var ctx = (G.V && G.V.ctx) ||
                new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === "suspended") ctx.resume();
      return ctx.decodeAudioData(buf); // detaches buf; we don't need it after
    }).then(function (audio) {
      if (audio.duration > 600) throw new Error("That song is over 10 minutes. Pick a shorter one.");
      if (audio.duration < 5) throw new Error("That clip is under 5 seconds. Pick a full song.");
      // Downmix in place into channel 0 to avoid a second full-size copy.
      var mono = audio.getChannelData(0);
      for (var ch = 1; ch < audio.numberOfChannels; ch++) {
        var d = audio.getChannelData(ch);
        for (var i = 0; i < d.length; i++) mono[i] += d[i];
      }
      if (audio.numberOfChannels > 1) {
        for (var j = 0; j < mono.length; j++) mono[j] /= audio.numberOfChannels;
      }
      var chart = analyseAudio(mono, audio.sampleRate);
      if (!chart.charts.rockstar.length) throw new Error("Couldn't find a beat in that file. Try another song.");
      if (custom.url) URL.revokeObjectURL(custom.url);
      custom.url = URL.createObjectURL(file);
      custom.name = file.name.replace(/\.[^.]+$/, "");
      custom.chart = chart;
      register(chart);
      done();
      syncCustomMsg(); // count for the difficulty selected right now
    }).catch(function (err) {
      done();
      msg(err && err.message && err.message.length < 120 ? err.message :
          "Couldn't read that audio file. Try an mp3, m4a or wav.");
    });
  }

  function register(chart) {
    var entry = { id: "custom", t: esc(custom.name || "Your song"), a: "Your song", v: 0 };
    var idx = G.ss.findIndex(function (s) { return s.id === "custom"; });
    if (idx < 0) { G.ss.push(entry); idx = G.ss.length - 1; } else G.ss[idx] = entry;
    G.lf.custom = chart.dur;
    G.A.charts.custom = chart;
    G.Ct.song = idx;
    if (G.ls) G.ls();
    if (G.cr) G.cr(); else { if (G.cs) G.cs(); if (G.Gh) G.Gh(0); }
    var sel = document.querySelector("#gmlist .sel");
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "nearest" });
  }

  // Difficulty and song-selection changes: let the game's own handlers
  // run first (they update Ct.diff / Ct.song), then re-sync the count.
  // Song buttons are rebuilt by cs() but #gmlist itself persists, and
  // their clicks bubble up to it after setting Ct.song.
  var diffEl = document.querySelector("#gmdiff");
  if (diffEl) {
    var origDiffClick = diffEl.onclick;
    diffEl.onclick = function (ev) {
      if (origDiffClick) origDiffClick.call(diffEl, ev);
      syncCustomMsg();
    };
  }
  var listEl = document.querySelector("#gmlist");
  if (listEl) {
    var origListClick = listEl.onclick;
    listEl.onclick = function (ev) {
      if (origListClick) origListClick.call(listEl, ev);
      syncCustomMsg();
    };
  }

  // Play the custom file through the existing Guitar Mode machinery.
  var origRa = G.ra;
  G.ra = function () { // setter rebinds ra inside the game IIFE
    var song = G.ss[G.Ct.song];
    if (!song || song.id !== "custom" || !custom.url) return origRa();
    if (!custom.chart || !custom.chart.charts[G.Ct.diff]) {
      msg("That chart isn't ready. Add your song again.");
      return;
    }
    G.A.charts.custom = custom.chart; // My() reads charts[Ct.diff] from this
    if (G.Ri() && G.me) {
      ["#gmsel", "#gmres", "#gmhow"].forEach(function (s) { G.Z(s).classList.remove("show"); });
      G.Z("#gmrot").classList.add("show");
      return;
    }
    ["#gmsel", "#gmres", "#gmrot", "#gmhow"].forEach(function (s) { G.Z(s).classList.remove("show"); });
    msg("");
    G.V.init(); if (G.V.ctx.state !== "running") G.V.ctx.resume();
    G.ta(); G.gl(); G.Sy(); G.Gh(song.v);
    var t = new Audio();
    G.A.el = t; t.preload = "auto"; t.src = custom.url;
    t.defaultPlaybackRate = t.playbackRate = G.Ct.speed;
    t.preservesPitch = t.webkitPreservesPitch = true;
    G.A.state = "load";
    document.body.classList.add("gmplay");
    G.Z("#gmload").classList.add("show");
    G.zh(); G.ul();
    G.Z("#gmk").textContent = "Guitar mode · " + G.os[G.Ct.diff].n +
      (G.Ct.speed < 1 ? " · " + Math.round(G.Ct.speed * 100) + "%" : "");
    G.Z("#gmtitle").textContent = custom.name;
    G.Vt.sub = (custom.name || "YOUR SONG").toUpperCase().slice(0, 22);
    t.onerror = function () { if (G.A.el === t) G.xh("Couldn't play that audio file in this browser."); };
    t.onended = function () { if (G.A.el === t && G.A.state === "play") G.op(); };
    var played = t.play();
    Promise.resolve(played).then(function () {
      if (G.A.el !== t) return;
      G.My(custom.chart);
      G.A.tr = t.currentTime; G.A.last = 0; G.A.state = "play";
      G.Z("#gmload").classList.remove("show");
    }).catch(function () {
      if (G.A.el === t) G.xh("Couldn't play that audio file in this browser.");
    });
  };
  var goBtn = document.querySelector("#gmgo");
  if (goBtn) goBtn.onclick = function () { G.ra(); };

  // A saved selection can point at the custom slot after a reload.
  if (G.Ct && G.ss && G.Ct.song >= G.ss.length) G.Ct.song = 0;
})();
