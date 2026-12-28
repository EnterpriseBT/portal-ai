/**
 * In-frame bootstrap for the sandboxed D3 runtime (#268).
 *
 * Runs ONLY inside the sandboxed iframe (opaque origin, no-egress CSP —
 * see sandbox-srcdoc.util.ts). vite.config.ts's chartSandbox() inlines it
 * into the served sandbox document (#1285); it is never imported as a
 * module, so it must stay standalone: no import/export, ES5-compatible
 * syntax, browser globals only.
 *
 * Protocol (bridge.util.ts is the parent-side counterpart, v1):
 *   in:  init { nonce, program, params, theme, size, numbers }
 *        data { rows, seq, done } · theme { theme } · resize { size }
 *   out: ready · rendered { height, width, rowCount } · resize { height, width }
 *        error { message, stack }
 *
 * Sizing (#278): the host supplies the available width; this frame reports
 * the PAINTED extent (see measureContent) and the host sizes itself to it —
 * height always, width when the content is wider than the container.
 *
 * Progressive rendering is owned here: data batches accumulate and the
 * (pure, idempotent) program is re-invoked with the FULL accumulated
 * array, coalesced via requestAnimationFrame — the agent's program never
 * sees a streaming API (spec Key decision 4).
 */
(function () {
  "use strict";

  var VERSION = 1;
  var root = document.getElementById("root");

  var nonce = null;
  var render = null;
  var params = {};
  var theme = null;
  var width = 0;
  var height = 0;
  var rows = [];
  /** #1349: { columns, displays } — numeric columns, handed to the program
   *  as numbers, and each unit column's { scale, unit } display. */
  var numbers = { columns: [], displays: {} };
  var rafId = null;
  /** Last size reported to the parent — guards the applyExtent→observer loop. */
  var lastPostedWidth = 0;
  var lastPostedHeight = 0;
  /**
   * The shift currently applied by applyExtent. Measurement compensates for
   * it so that measure→apply is IDEMPOTENT: child rects and
   * scrollWidth/scrollHeight all include the applied padding, so without this
   * each measurement is inflated by the previous shift and the widget
   * oscillates — grow, re-render, collapse, grow — hammering the parent with
   * resizes (and, downstream, the refresh endpoint).
   */
  var appliedOffsetX = 0;
  var appliedOffsetY = 0;

  function post(type, payload) {
    var msg = { v: VERSION, nonce: nonce, type: type };
    if (payload) {
      for (var key in payload) {
        if (Object.prototype.hasOwnProperty.call(payload, key)) {
          msg[key] = payload[key];
        }
      }
    }
    window.parent.postMessage(msg, "*");
  }

  function reportError(err) {
    post("error", {
      message:
        err && err.message !== undefined ? String(err.message) : String(err),
      stack: err && err.stack ? String(err.stack) : undefined,
    });
  }

  /**
   * Grow #root to the painted extent (#278).
   *
   * Measuring is not sufficient on its own: marks that escape the SVG
   * viewport also escape the BODY box, whose height is only the SVG's
   * declared layout height — and the document's `overflow:hidden` clips them
   * there. The frame would grow and the content would still be invisible.
   * Sizing #root to the measurement makes the document box contain what was
   * painted, so nothing clips and no scrollbar can appear in either axis.
   */
  function applyExtent(size) {
    var w = size.width + "px";
    var h = size.height + "px";
    // Shift content painted at negative coordinates into view. Growing the
    // frame cannot reveal it (it lies before #root's origin), so #root is
    // padded by the overshoot and the box grown to match — the standard
    // rotated-tick-label idiom hangs labels down-LEFT and lands there.
    var px = size.offsetX + "px";
    var py = size.offsetY + "px";
    if (root.style.paddingLeft !== px) root.style.paddingLeft = px;
    if (root.style.paddingTop !== py) root.style.paddingTop = py;
    if (root.style.minWidth !== w) root.style.minWidth = w;
    if (root.style.minHeight !== h) root.style.minHeight = h;
    appliedOffsetX = size.offsetX;
    appliedOffsetY = size.offsetY;
  }

  /** Drop the applied extent so a re-render can measure — and shrink — freely. */
  function releaseExtent() {
    root.style.minWidth = "";
    root.style.minHeight = "";
    root.style.paddingLeft = "";
    root.style.paddingTop = "";
    appliedOffsetX = 0;
    appliedOffsetY = 0;
  }

  /**
   * Painted extent of #root's content, in CSS px, relative to #root's
   * origin (#278).
   *
   * `scrollHeight` measures the DOM box, so it misses marks a program draws
   * outside its declared SVG viewport (a force simulation settling past its
   * band, a bottom axis, a legend) — those were painted, clipped, and
   * silently unaccounted for. `getBBox()` returns the union of an SVG's
   * descendants in user units regardless of the viewport, and
   * `getScreenCTM()` converts to CSS px.
   *
   * Cost is O(top-level children of #root), never a walk over every mark,
   * so a 10k-mark chart doesn't pay a measurement tax on each batch.
   *
   * Content painted at NEGATIVE coordinates can't be reached by growing the
   * frame, so its overshoot is reported as `offsetX`/`offsetY` for applyExtent
   * to shift into view.
   */
  function measureContent() {
    // Compensated: scroll* includes any shift already applied.
    var fallback = {
      width: root.scrollWidth - appliedOffsetX,
      height: root.scrollHeight - appliedOffsetY,
      offsetX: 0,
      offsetY: 0,
    };
    try {
      var maxX = 0;
      var maxY = 0;
      // Only negative values matter — content before #root's origin.
      var minX = 0;
      var minY = 0;
      var rootRect = root.getBoundingClientRect();
      var children = root.children;

      for (var i = 0; i < children.length; i++) {
        var el = children[i];
        var rect = el.getBoundingClientRect();
        // The element's own layout box — an SVG sized larger than its
        // content still counts for that much. Positions are relative to
        // #root's border box, so the applied shift is subtracted back out.
        maxX = Math.max(maxX, rect.right - rootRect.left - appliedOffsetX);
        maxY = Math.max(maxY, rect.bottom - rootRect.top - appliedOffsetY);
        minX = Math.min(minX, rect.left - rootRect.left - appliedOffsetX);
        minY = Math.min(minY, rect.top - rootRect.top - appliedOffsetY);

        if (typeof el.getBBox !== "function") continue;

        var box = el.getBBox();
        var ctm = typeof el.getScreenCTM === "function" && el.getScreenCTM();
        var scaleX = ctm && ctm.a ? ctm.a : 1;
        var scaleY = ctm && ctm.d ? ctm.d : 1;
        maxX = Math.max(maxX, (box.x + box.width) * scaleX);
        maxY = Math.max(maxY, (box.y + box.height) * scaleY);
        minX = Math.min(minX, box.x * scaleX);
        minY = Math.min(minY, box.y * scaleY);
      }

      var offsetX = Math.ceil(Math.max(0, -minX));
      var offsetY = Math.ceil(Math.max(0, -minY));
      // The box must hold the shift as well as the content.
      var width = Math.ceil(Math.max(maxX, fallback.width)) + offsetX;
      var height = Math.ceil(Math.max(maxY, fallback.height)) + offsetY;
      if (!isFinite(width) || !isFinite(height) || width <= 0 || height <= 0) {
        return fallback;
      }
      return {
        width: width,
        height: height,
        offsetX: offsetX,
        offsetY: offsetY,
      };
    } catch (err) {
      // Never let a measurement failure blank a chart that would render:
      // fall back to the DOM box (today's behavior) and stay silent — an
      // `error` message would replace the chart with an error card, which
      // is a far worse outcome than a possibly-cropped one.
      void err;
      return fallback;
    }
  }

  // ── Numbers (#1349) ──
  // SQL sends numeric values as exact decimal strings. A chart computes in
  // floats, so a numeric column's values reach the program as numbers.
  function coerceRows(batch) {
    var cols = numbers.columns;
    if (!cols.length) return batch;
    return batch.map(function (row) {
      var out = {};
      for (var key in row) {
        if (Object.prototype.hasOwnProperty.call(row, key)) out[key] = row[key];
      }
      for (var i = 0; i < cols.length; i++) {
        var v = out[cols[i]];
        if (typeof v === "string" && v.trim() !== "") {
          var n = Number(v);
          if (isFinite(n)) out[cols[i]] = n;
        }
      }
      return out;
    });
  }

  var DECIMAL = /^-?\d+(\.\d+)?$/;
  /** A float from a computation (a tick, a mean) shows at most this many
   *  places when its column names none. */
  var MAX_FLOAT_PLACES = 6;

  /**
   * The parent's `formatNumber` rule, in the frame: locale separators, the
   * column's places (half-even), and its unit — "$1,234.50", "1,200 sq ft",
   * "$12.50 / sq ft". A value that isn't a number shows as it came.
   */
  function format(column, value) {
    if (value === null || value === undefined || value === "") return "";
    var text =
      typeof value === "number"
        ? isFinite(value)
          ? String(value)
          : null
        : String(value).trim();
    if (text === null) return String(value);
    if (!DECIMAL.test(text)) {
      var asNumber = Number(text);
      if (!isFinite(asNumber)) return String(value);
      text = asNumber.toFixed(MAX_FLOAT_PLACES).replace(/\.?0+$/, "");
    }
    var display = Object.prototype.hasOwnProperty.call(numbers.displays, column)
      ? numbers.displays[column]
      : { scale: null, unit: null };
    var point = text.indexOf(".");
    var stored = point < 0 ? 0 : text.length - point - 1;
    var scale = typeof display.scale === "number" ? display.scale : null;
    var options = {
      minimumFractionDigits: scale === null ? 0 : scale,
      maximumFractionDigits:
        scale === null
          ? Math.min(stored, typeof value === "number" ? MAX_FLOAT_PLACES : 100)
          : scale,
      roundingMode: "halfEven",
    };
    var unit = display.unit || null;
    if (unit && unit.currency) {
      options.style = "currency";
      options.currency = unit.currency;
    }
    var out;
    try {
      out = new Intl.NumberFormat(undefined, options).format(text);
    } catch (err) {
      void err;
      return String(value);
    }
    var named = unit && unit.named;
    if (!named) return out;
    if (unit.currency) return out + " / " + named.suffix;
    return named.suffix === "%" ? out + "%" : out + "\u00a0" + named.suffix;
  }

  function renderPass() {
    rafId = null;
    if (!render) return;
    try {
      root.innerHTML = "";
      // Release before measuring: otherwise scrollWidth/scrollHeight read
      // back the previously applied extent and a widget could only ever grow.
      releaseExtent();
      render({
        d3: window.d3,
        container: root,
        data: rows,
        params: params,
        theme: theme,
        width: width,
        height: height,
        format: format,
      });
      var size = measureContent();
      applyExtent(size);
      lastPostedWidth = size.width;
      lastPostedHeight = size.height;
      post("rendered", {
        height: size.height,
        width: size.width,
        rowCount: rows.length,
      });
    } catch (err) {
      reportError(err);
    }
  }

  /** Coalesce: several fast-arriving batches cost one repaint. */
  function scheduleRender() {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(renderPass);
  }

  // #1022: the palette is held at 3:1 against the figure's surface, so the
  // frame paints that surface instead of staying transparent.
  var themeDefaults = null;
  var CSS_COLOUR = /^(#[0-9a-f]{3,8}|rgba?\([0-9.,\s%]+\))$/i;
  function paintBackground() {
    if (!theme) return;
    if (theme.background) document.body.style.background = theme.background;
    // #1022 (1.4.3): an SVG label with no fill draws black, which fails on
    // the dark surface. Text without its own fill takes the theme's text
    // colour; a fill attribute or style still wins. Only a plain colour value
    // reaches the stylesheet.
    if (typeof theme.text !== "string" || !CSS_COLOUR.test(theme.text)) return;
    if (!themeDefaults) {
      themeDefaults = document.createElement("style");
      document.head.appendChild(themeDefaults);
    }
    themeDefaults.textContent =
      "svg text:not([fill]) { fill: " + theme.text + "; }";
  }

  window.addEventListener("message", function (event) {
    // Only the frame that embeds this document may drive it (#1285): served
    // from the app's origin, it could otherwise be opened in a window and
    // posted a program by whatever opened it.
    if (window.parent === window || event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || typeof msg !== "object" || msg.v !== VERSION) return;

    if (msg.type === "init" && nonce === null) {
      if (typeof msg.nonce !== "string" || typeof msg.program !== "string") {
        return;
      }
      nonce = msg.nonce;
      params = msg.params || {};
      theme = msg.theme || null;
      if (msg.numbers && typeof msg.numbers === "object") {
        numbers = {
          columns: Array.isArray(msg.numbers.columns)
            ? msg.numbers.columns
            : [],
          displays:
            msg.numbers.displays && typeof msg.numbers.displays === "object"
              ? msg.numbers.displays
              : {},
        };
      }
      paintBackground();
      width = (msg.size && msg.size.width) || 0;
      height = (msg.size && msg.size.height) || 0;
      try {
        render = new Function("api", msg.program);
      } catch (err) {
        reportError(err);
      }
      return;
    }

    // Post-init messages must carry the learned nonce.
    if (nonce === null || msg.nonce !== nonce) return;

    if (msg.type === "data" && Array.isArray(msg.rows)) {
      rows = rows.concat(coerceRows(msg.rows));
      scheduleRender();
    } else if (msg.type === "theme" && msg.theme) {
      theme = msg.theme;
      paintBackground();
      scheduleRender();
    } else if (msg.type === "resize" && msg.size) {
      width = msg.size.width || width;
      height = msg.size.height || height;
      scheduleRender();
    }
  });

  if (typeof window.ResizeObserver === "function") {
    new window.ResizeObserver(function () {
      if (nonce === null) return;
      var size = measureContent();
      applyExtent(size);
      // applyExtent resizes #root, which re-fires this observer — post only on
      // a real change so the frame settles instead of ping-ponging.
      if (
        size.width === lastPostedWidth &&
        size.height === lastPostedHeight
      ) {
        return;
      }
      lastPostedWidth = size.width;
      lastPostedHeight = size.height;
      post("resize", { height: size.height, width: size.width });
    }).observe(root);
  }

  post("ready");
})();
