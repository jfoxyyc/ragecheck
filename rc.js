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

  var api = {
    decode: decode, validate: validate, olsStats: olsStats, sumBuckets: sumBuckets,
    fits: fits, rates: rates, totalCounters: totalCounters, SWING_KEYS: SWING_KEYS
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RageCheck = api;
})(this);
