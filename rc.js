// RageCheck report page: decoding and maths. Loaded by index.html as a plain script (so the
// page works from a file with no server) and by tests/web_check.js under Node.
//
// The fit is the addon's fits() (addon/RageCheck/RageCheck.lua), computed from the exported
// buckets instead of raw samples. Buckets hold the running sums X'X, X'y, y'y and n of the
// clean samples, with y already corrected for Anger Management and truncation, so the
// least-squares answer is the same. See docs/SPEC.md sections 3 to 5.
(function (root) {
  "use strict";

  var XX_KEYS = ["aa", "ab", "atk", "bb", "btk", "tktk"];
  var CLASSES = { WARRIOR: true, DRUID: true };
  var COUNTER_KEYS = ["combat", "gained", "spent", "hit", "crit", "glance", "miss", "dodge",
    "parry", "block", "other", "taken", "energize"];
  var SWING_KEYS = ["hit", "crit", "glance", "miss", "dodge", "parry", "block", "other"];
  var MAX_CHARS = 256 * 1024;

  function isNum(x) { return typeof x === "number" && isFinite(x); }
  function isObj(x) { return x !== null && typeof x === "object" && !Array.isArray(x); }

  // ---------------------------------------------------------------------------------
  // Decoding and validation (SPEC section 5). Returns { data } or { errors: [...] }.

  function decode(text) {
    if (typeof text !== "string") return { errors: ["Nothing to read."] };
    var t = text.trim();
    if (t === "") return { errors: ["The box is empty. In game, type /ragecheck export, press Ctrl+C, then paste here."] };
    var m = /^RC(\d+)/.exec(t);
    if (!m) {
      if (t.charAt(0) === "{") return { errors: ["The text is missing the RC1 at the start. Copy the whole export box, including RC1."] };
      return { errors: ["This is not a RageCheck export. It should start with RC1. In game, type /ragecheck export and copy all of it."] };
    }
    if (m[1] !== "1") {
      return { errors: ["This export is format RC" + m[1] + ", made by a newer addon. This page reads RC1 only. Check for a newer version of this page."] };
    }
    if (t.length > MAX_CHARS) {
      return { errors: ["The export is " + Math.round(t.length / 1024) + " KB, over the 256 KB limit. That is far more than a leveling career should make; it may be pasted twice."] };
    }
    var data;
    try {
      data = JSON.parse(t.slice(m[0].length));
    } catch (err) {
      return { errors: ["The text after RC1 is not complete. It may have been cut off while copying: copy the whole box again. (" + err.message + ")"] };
    }
    var errors = validate(data);
    return errors.length ? { errors: errors } : { data: data };
  }

  function validate(d) {
    var e = [];
    if (!isObj(d)) return ["The export does not contain a data object."];
    if (typeof d.v !== "string") e.push("Missing the addon version (v).");
    if (typeof d.id !== "string") e.push("Missing the install ID (id).");
    if (!CLASSES[d.class]) e.push("Class must be WARRIOR or DRUID, got " + JSON.stringify(d.class) + ".");
    if (d.realm !== undefined && typeof d.realm !== "string") e.push("Realm must be text.");
    ["snaps", "counters", "outcomes", "buckets"].forEach(function (k) {
      if (!Array.isArray(d[k])) e.push("Missing the " + k + " list.");
    });
    if (e.length) return e;

    var ns = d.snaps.length;
    if (d.counters.length !== ns) e.push("There are " + ns + " snapshots but " + d.counters.length + " counter sets; they must match.");
    if (d.outcomes.length !== ns) e.push("There are " + ns + " snapshots but " + d.outcomes.length + " outcome sets; they must match.");
    d.snaps.forEach(function (s, i) {
      if (!isObj(s)) { e.push("Snapshot " + (i + 1) + " is not an object."); return; }
      if (!isNum(s.lvl)) e.push("Snapshot " + (i + 1) + " has no level.");
      if (s.spdMH !== undefined && !isNum(s.spdMH)) e.push("Snapshot " + (i + 1) + " has a bad main hand speed.");
      if (s.spdOH !== undefined && !isNum(s.spdOH)) e.push("Snapshot " + (i + 1) + " has a bad off hand speed.");
      if (s.tEnd !== undefined && !isNum(s.tEnd)) e.push("Snapshot " + (i + 1) + " has a bad end time (tEnd).");
      if (s.build !== undefined && typeof s.build !== "string") e.push("Snapshot " + (i + 1) + " has a bad client build.");
    });
    d.counters.forEach(function (c, i) {
      // An empty table exports as [] from the addon's JSON writer.
      if (Array.isArray(c) && c.length === 0) return;
      if (!isObj(c)) { e.push("Counter set " + (i + 1) + " is not an object."); return; }
      COUNTER_KEYS.forEach(function (k) {
        if (c[k] !== undefined && !(isNum(c[k]) && c[k] >= 0)) e.push("Counter set " + (i + 1) + ": " + k + " must be a number of zero or more.");
      });
    });
    d.outcomes.forEach(function (o, i) {
      if (Array.isArray(o) && o.length === 0) return;
      if (!isObj(o)) e.push("Outcome set " + (i + 1) + " is not an object.");
    });
    d.buckets.forEach(function (b, i) {
      var name = "Bucket " + (i + 1);
      if (!isObj(b)) { e.push(name + " is not an object."); return; }
      if (!(Number.isInteger(b.snap) && b.snap >= 1 && b.snap <= ns)) e.push(name + " points at snapshot " + JSON.stringify(b.snap) + ", which does not exist.");
      if (b.inst !== undefined && typeof b.inst !== "string") e.push(name + " has a bad instance type.");
      if (!(Number.isInteger(b.n) && b.n >= 0)) e.push(name + " has a bad sample count (n).");
      if (!(Array.isArray(b.xx) && b.xx.length === 6 && b.xx.every(isNum))) e.push(name + " needs xx as 6 numbers.");
      if (!(Array.isArray(b.xy) && b.xy.length === 3 && b.xy.every(isNum))) e.push(name + " needs xy as 3 numbers.");
      if (!isNum(b.yy) || b.yy < 0) e.push(name + " has a bad yy.");
    });
    if (d.hands !== undefined) {
      if (!isObj(d.hands) || !isNum(d.hands.agree || 0) || !isNum(d.hands.disagree || 0)) e.push("The hands check is malformed.");
    }
    return e;
  }

  // ---------------------------------------------------------------------------------
  // Least squares without intercept from sufficient statistics. Same Gauss-Jordan with
  // partial pivoting as ols() in the addon. xtx is p x p, xty has p entries.

  function olsStats(xtx, xty, yy, n) {
    var p = xty.length, r, c, col;
    var m = [];
    for (r = 0; r < p; r++) {
      m[r] = [];
      for (c = 0; c < p; c++) m[r][c] = xtx[r][c];
      for (c = 0; c < p; c++) m[r][p + c] = r === c ? 1 : 0;
    }
    for (col = 0; col < p; col++) {
      var piv = col;
      for (r = col + 1; r < p; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
      if (Math.abs(m[piv][col]) < 1e-12) return null;
      var tmp = m[col]; m[col] = m[piv]; m[piv] = tmp;
      var dv = m[col][col];
      for (c = 0; c < 2 * p; c++) m[col][c] = m[col][c] / dv;
      for (r = 0; r < p; r++) {
        if (r !== col) {
          var f = m[r][col];
          for (c = 0; c < 2 * p; c++) m[r][c] = m[r][c] - f * m[col][c];
        }
      }
    }
    var beta = [];
    for (r = 0; r < p; r++) {
      beta[r] = 0;
      for (c = 0; c < p; c++) beta[r] += m[r][p + c] * xty[c];
    }
    if (n <= p) return null;
    // Residual sum of squares: y'y - 2 b'X'y + b'X'X b, the same number the addon gets by
    // summing squared residuals row by row.
    var rss = yy;
    for (r = 0; r < p; r++) {
      rss -= 2 * beta[r] * xty[r];
      for (c = 0; c < p; c++) rss += beta[r] * xtx[r][c] * beta[c];
    }
    if (rss < 0) rss = 0;   // rounding in the export can push a near-perfect fit below zero
    var sigma2 = rss / (n - p);
    var se = [];
    for (r = 0; r < p; r++) se[r] = Math.sqrt(sigma2 * m[r][p + r]);
    return { beta: beta, se: se, n: n, rss: rss };
  }

  // Sums buckets into one set of statistics with named entries.
  function sumBuckets(buckets) {
    var s = { aa: 0, ab: 0, atk: 0, bb: 0, btk: 0, tktk: 0, ya: 0, yb: 0, ytk: 0, yy: 0, n: 0 };
    buckets.forEach(function (b) {
      for (var i = 0; i < 6; i++) s[XX_KEYS[i]] += b.xx[i];
      s.ya += b.xy[0]; s.yb += b.xy[1]; s.ytk += b.xy[2];
      s.yy += b.yy; s.n += b.n;
    });
    return s;
  }

  // The addon's fits(): use only the columns that have data. Dealt is the combined column
  // d = a + b, so d'd = aa + 2ab + bb, d'tk = atk + btk and d'y = a'y + b'y.
  function fits(buckets) {
    var s = sumBuckets(buckets);
    var dd = s.aa + 2 * s.ab + s.bb, dtk = s.atk + s.btk, dy = s.ya + s.yb;
    var hasDealt = dd > 0, hasTaken = s.tktk > 0;
    var out = { n: null, cols: hasDealt && hasTaken ? "both" : hasDealt ? "dealt" : hasTaken ? "taken" : "none", stats: s };
    var f;
    if (hasDealt && hasTaken) {
      f = olsStats([[dd, dtk], [dtk, s.tktk]], [dy, s.ytk], s.yy, s.n);
      if (f) { out.dealt = f.beta[0]; out.dealtSe = f.se[0]; out.taken = f.beta[1]; out.takenSe = f.se[1]; out.n = f.n; }
      f = olsStats([[s.aa, s.ab, s.atk], [s.ab, s.bb, s.btk], [s.atk, s.btk, s.tktk]], [s.ya, s.yb, s.ytk], s.yy, s.n);
      if (f) { out.k1 = f.beta[0]; out.k1Se = f.se[0]; out.k2 = f.beta[1]; out.k2Se = f.se[1]; }
    } else if (hasDealt) {
      f = olsStats([[dd]], [dy], s.yy, s.n);
      if (f) { out.dealt = f.beta[0]; out.dealtSe = f.se[0]; out.n = f.n; }
      f = olsStats([[s.aa, s.ab], [s.ab, s.bb]], [s.ya, s.yb], s.yy, s.n);
      if (f) { out.k1 = f.beta[0]; out.k1Se = f.se[0]; out.k2 = f.beta[1]; out.k2Se = f.se[1]; }
    } else if (hasTaken) {
      f = olsStats([[s.tktk]], [s.ytk], s.yy, s.n);
      if (f) { out.taken = f.beta[0]; out.takenSe = f.se[0]; out.n = f.n; }
    }
    return out;
  }

  // ---------------------------------------------------------------------------------
  // Counters: rage per combat minute and swing outcome rates, per snapshot and in total.

  function rates(c) {
    c = Array.isArray(c) ? {} : (c || {});
    var swings = 0;
    SWING_KEYS.forEach(function (k) { swings += c[k] || 0; });
    var minutes = (c.combat || 0) / 60;
    var r = {
      minutes: minutes, swings: swings,
      gainedPerMin: minutes > 0 ? (c.gained || 0) / minutes : null,
      spentPerMin: minutes > 0 ? (c.spent || 0) / minutes : null,
      takenPerMin: minutes > 0 ? (c.taken || 0) / minutes : null,
      energize: c.energize || 0
    };
    SWING_KEYS.forEach(function (k) { r[k] = swings > 0 ? (c[k] || 0) / swings : null; });
    return r;
  }

  function totalCounters(list) {
    var t = {};
    COUNTER_KEYS.forEach(function (k) { t[k] = 0; });
    list.forEach(function (c) {
      if (Array.isArray(c)) return;
      COUNTER_KEYS.forEach(function (k) { t[k] += c[k] || 0; });
    });
    return t;
  }

  // ---------------------------------------------------------------------------------
  // Intake rules: what the community intake (worker/) accepts on top of validate(). They
  // bound what gets stored. The page runs them before Submit, so a player sees the same
  // message the intake would send back. Call only on data that passed validate().

  var ID_RE = /^[0-9a-f]{16}$/;
  var SNAP_NUMS = ["lvl", "am", "er", "mh", "oh", "spdMH", "spdOH", "dw", "w2", "skill", "ap", "crit",
    "hit", "haste", "exp", "armor", "def", "dodge", "parry", "block", "t"];
  var SNAP_TEXTS = ["race", "loc", "form", "spdSrc"];
  var LIMITS = { snaps: 1000, buckets: 5000, text: 32 };

  function intakeProblems(d) {
    var e = [];
    if (!ID_RE.test(d.id)) e.push("The install ID (id) should be 16 characters of 0-9 and a-f, as the addon writes it.");
    if (d.v.length > 16) e.push("The addon version (v) is too long.");
    if (d.realm !== undefined && d.realm.length > 64) e.push("The realm name is too long.");
    if (d.snaps.length === 0) e.push("The export has no snapshots yet. Play a while with the addon on, then export again.");
    if (d.snaps.length > LIMITS.snaps) e.push("The export has " + d.snaps.length + " snapshots; the limit is " + LIMITS.snaps + ".");
    if (d.buckets.length > LIMITS.buckets) e.push("The export has " + d.buckets.length + " buckets; the limit is " + LIMITS.buckets + ".");
    d.snaps.forEach(function (s, i) {
      if (!isObj(s)) return;
      var name = "Snapshot " + (i + 1);
      SNAP_NUMS.forEach(function (k) {
        if (s[k] !== undefined && !isNum(s[k])) e.push(name + ": " + k + " must be a number.");
      });
      SNAP_TEXTS.forEach(function (k) {
        if (s[k] !== undefined && !(typeof s[k] === "string" && s[k].length <= LIMITS.text)) e.push(name + ": " + k + " must be short text.");
      });
      if (s.trees !== undefined && !(Array.isArray(s.trees) && s.trees.length <= 5 && s.trees.every(isNum))) e.push(name + ": trees must be a short list of numbers.");
    });
    d.buckets.forEach(function (b, i) {
      if (isObj(b) && typeof b.inst === "string" && b.inst.length > LIMITS.text) e.push("Bucket " + (i + 1) + ": the instance type is too long.");
    });
    d.outcomes.forEach(function (o, i) {
      if (!isObj(o)) return;
      Object.keys(o).forEach(function (k) {
        var name = "Outcome set " + (i + 1) + ", level difference " + k;
        if (!/^-?\d{1,3}$/.test(k)) { e.push(name + ": the key must be a whole number."); return; }
        if (!isObj(o[k])) { e.push(name + " is not an object."); return; }
        SWING_KEYS.forEach(function (sk) {
          if (o[k][sk] !== undefined && !(isNum(o[k][sk]) && o[k][sk] >= 0)) e.push(name + ": " + sk + " must be a number of zero or more.");
        });
      });
    });
    if (d.hands !== undefined && ((d.hands.agree || 0) < 0 || (d.hands.disagree || 0) < 0)) e.push("The hands check has a negative count.");
    return e;
  }

  // Which run of the addon's data an export belongs to. /ragecheck reset clears every
  // snapshot, so the first snapshot's creation time (and level) changes; within one run
  // snapshots are only ever added, so the first one stays. See worker/README.md.
  function generationKey(d) {
    var s = d.snaps[0];
    return s ? String(s.t === undefined ? "" : s.t) + ":" + String(s.lvl) : "none";
  }

  function cleanTotal(buckets) {
    var n = 0;
    buckets.forEach(function (b) { n += b.n; });
    return n;
  }

  // Groups for the community figures (one forest chart each). Shared so the intake builds
  // them and the page can mark the player's own rows. Keys are stable; labels are shown.
  var GROUPS = {
    level: [["1-9", "1 to 9"], ["10-19", "10 to 19"], ["20-29", "20 to 29"], ["30-39", "30 to 39"], ["40-49", "40 to 49"],
      ["50-59", "50 to 59"], ["60-69", "60 to 69"], ["70+", "70 and over"]],
    speed: [["lt2.0", "under 2.0 s"], ["2.0-2.5", "2.0 to 2.5 s"], ["2.6-3.0", "2.6 to 3.0 s"], ["3.1-3.5", "3.1 to 3.5 s"],
      ["gt3.5", "over 3.5 s"], ["offhand", "off hand"]],
    setup: [["oneweapon", "One weapon"], ["dualwield", "Dual wield"], ["bear", "Bear form"]]
  };

  function levelBand(lvl) {
    if (!isNum(lvl) || lvl < 1) return "unknown";
    var b = Math.floor(lvl / 10);
    return b >= 7 ? "70+" : GROUPS.level[b][0];
  }

  // The speed the server uses for the main hand's speed part: the weapon's base speed, or
  // the form's 2.5 s attack time in bear form (SPEC section 2). Dual wield samples mix both
  // hands' speeds, so they form one "offhand" row instead of a main hand band.
  function speedBand(snap) {
    if (!snap) return "unknown";
    if (snap.dw && snap.form !== "bear") return "offhand";
    var spd = snap.form === "bear" ? 2.5 : snap.spdMH;
    if (!isNum(spd) || spd <= 0) return "unknown";
    if (spd < 1.995) return "lt2.0";
    if (spd < 2.555) return "2.0-2.5";
    if (spd < 3.055) return "2.6-3.0";
    if (spd < 3.555) return "3.1-3.5";
    return "gt3.5";
  }

  function setupOf(snap) {
    if (!snap) return "unknown";
    if (snap.form === "bear") return "bear";
    return snap.dw ? "dualwield" : "oneweapon";
  }

  // The Monday (UTC) of the week a snapshot was taken, as YYYY-MM-DD. Samples belong to the
  // snapshot that was current, and a new one starts with every level or gear change, so
  // this is close to the week the fights happened.
  function weekOf(t) {
    if (!isNum(t) || t <= 0) return "unknown";
    var day = Math.floor(t / 86400);
    var monday = day - ((day + 3) % 7);   // 1 January 1970 was a Thursday
    return new Date(monday * 86400000).toISOString().slice(0, 10);
  }

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function weekLabel(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] + " " + m[1] : "time unknown";
  }

  // --- Server patches ------------------------------------------------------------------------

  // A server patch that changes rage splits the data. The 3.3.5 client does not change with a
  // server patch, so each one is listed by the window its live time is known to (unix seconds,
  // UTC; the addon keeps the same list): from = the newest data known to be from before it,
  // to = a time it was surely live. Add new patches at the end.
  var PATCHES = [
    { key: "2026-12", from: 1796714820, to: 1796827200, name: "December 2026 patch", short: "Dec 2026 patch",
      note: "Rage from damage taken for warriors and bear-form druids cut to TBC levels, and TBC melee scaling against lower-level mobs restored.",
      url: "https://project-epoch.org/news/patch-notes-2026-12" }
  ];

  // The era of a snapshot that took data from t to tEnd: 0 before the first patch, i between
  // patch i-1 and patch i, PATCHES.length after the newest. A snapshot that overlaps a patch
  // window, or ends at an unknown time before one, belongs to no era (null). Addon 0.4.0 and
  // later start a new snapshot every day and login, so its snapshots fall on one side.
  function eraOf(t, tEnd) {
    if (!isNum(t) || t <= 0) return null;
    var end = isNum(tEnd) ? Math.max(t, tEnd) : null;
    for (var i = 0; i < PATCHES.length; i++) {
      if (t < PATCHES[i].from) return end !== null && end < PATCHES[i].from ? i : null;
      if (t < PATCHES[i].to) return null;
    }
    return PATCHES.length;
  }
  function eraLabel(i) {
    if (!PATCHES.length) return "All data";
    if (i === PATCHES.length) return "Since the " + PATCHES[i - 1].name;
    if (i === 0) return "Before the " + PATCHES[0].name;
    return "Between the " + PATCHES[i - 1].name + " and the " + PATCHES[i].name;
  }
  function eraShort(i) {
    if (!PATCHES.length) return "All";
    if (i === PATCHES.length) return "Since " + PATCHES[i - 1].short;
    if (i === 0) return "Before " + PATCHES[0].short;
    return PATCHES[i - 1].short + " to " + PATCHES[i].short;
  }

  // --- Reading the community figures in plain words -------------------------------------

  // The TBC formula as the addon uses it (SPEC section 2): the level conversion c, then the
  // rage TBC pays for one hit taken and for one white swing.
  function conversion(level) {
    var c = 0.0091107836 * level * level + 3.225598133 * level + 4.2652911;
    return level > 70 ? c + 13.27 * (level - 70) : c;
  }
  function tbcTaken(level, damage) { return 2.5 * damage / conversion(level); }
  function tbcDealt(level, damage, speed) { return (7.5 * damage / conversion(level) + Math.floor(3.5 * speed + 1e-9)) / 2; }

  // The two things a ratio can be about, with the summary's field names for each.
  var METRICS = {
    dealt: { val: "ratio", se: "se", name: "Dealing damage", short: "dealing" },
    taken: { val: "taken", se: "takenSe", name: "Taking damage", short: "taking" }
  };

  // One plain sentence for a ratio and its likely range (two standard errors).
  function plainVerdict(metric, value, se) {
    var lo = value - 2 * se, hi = value + 2 * se;
    if (lo <= 1 && hi >= 1) return { tone: "good", text: metric === "taken" ? "Getting hit pays the same rage as TBC." : "Pays the same rage as TBC." };
    if (value >= 1.5) {
      return { tone: "bad", text: metric === "taken" ? "Getting hit gives about " + value.toFixed(1) + " times the rage TBC would." :
        "Your swings give about " + value.toFixed(1) + " times the rage TBC would." };
    }
    var off = Math.round(Math.abs(value - 1) * 100);
    return { tone: Math.abs(value - 1) < 0.1 ? "warn" : "bad",
      text: (metric === "taken" ? "Getting hit gives " : "Your swings give ") + "about " + off + "% " + (value < 1 ? "less" : "more") + " rage than TBC." };
  }

  // Breakdown rows that disagree: in each group and for each metric, the highest and lowest
  // rows whose likely ranges do not overlap. Each finding carries its caveats, because a
  // pooled row can be one player, and hits at low levels pay under 1 rage.
  var BREAKDOWN_NAMES = { level: "level band", speed: "weapon speed", setup: "setup", week: "week" };
  function standsOut(summary) {
    var found = [];
    ["dealt", "taken"].forEach(function (metric) {
      var m = METRICS[metric];
      Object.keys(BREAKDOWN_NAMES).forEach(function (group) {
        var rows = ((summary.groups || {})[group] || []).filter(function (r) { return isNum(r[m.val]) && isNum(r[m.se]); });
        if (rows.length < 2) return;
        var top = rows[0], bottom = rows[0];
        rows.forEach(function (r) { if (r[m.val] > top[m.val]) top = r; if (r[m.val] < bottom[m.val]) bottom = r; });
        if (top[m.val] - 2 * top[m.se] <= bottom[m.val] + 2 * bottom[m.se]) return;
        var caveats = [];
        var single = [top, bottom].filter(function (r) { return !(r.players >= 2); });
        if (single.length === 2) caveats.push("each is a single player, so it may be about those players rather than the " + BREAKDOWN_NAMES[group]);
        else if (single.length === 1) caveats.push("\"" + single[0].label + "\" is a single player");
        if (metric === "taken" && group === "level" && (top.key === "1-9" || bottom.key === "1-9")) {
          caveats.push("below level 10 a hit pays under 1 rage, which the addon measures less well");
        }
        found.push({
          metric: metric, group: group, high: top, low: bottom, caveats: caveats,
          text: m.name + " differs by " + BREAKDOWN_NAMES[group] + ": " + top.label + " " + top[m.val].toFixed(2) + " (" +
            (top[m.val] - 2 * top[m.se]).toFixed(2) + " to " + (top[m.val] + 2 * top[m.se]).toFixed(2) + ") against " + bottom.label + " " +
            bottom[m.val].toFixed(2) + " (" + (bottom[m.val] - 2 * bottom[m.se]).toFixed(2) + " to " + (bottom[m.val] + 2 * bottom[m.se]).toFixed(2) +
            "). The likely ranges do not overlap."
        });
      });
    });
    return found;
  }

  var api = {
    conversion: conversion, tbcTaken: tbcTaken, tbcDealt: tbcDealt, METRICS: METRICS,
    plainVerdict: plainVerdict, standsOut: standsOut,
    decode: decode, validate: validate, olsStats: olsStats, sumBuckets: sumBuckets,
    fits: fits, rates: rates, totalCounters: totalCounters, SWING_KEYS: SWING_KEYS,
    COUNTER_KEYS: COUNTER_KEYS, MAX_CHARS: MAX_CHARS,
    intakeProblems: intakeProblems, generationKey: generationKey, cleanTotal: cleanTotal,
    PATCHES: PATCHES, eraOf: eraOf, eraLabel: eraLabel, eraShort: eraShort,
    GROUPS: GROUPS, levelBand: levelBand, speedBand: speedBand, setupOf: setupOf, weekOf: weekOf, weekLabel: weekLabel
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RageCheck = api;
})(this);
