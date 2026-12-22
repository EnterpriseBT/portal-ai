/**
 * Codegen prompt for the `visualize_d3` tool's dedicated model sub-call (#269).
 *
 * The sub-call (the `chart_codegen` model role, Opus 4.8 by default; #1172) turns a
 * natural-language visualization intent + the query's data shape into a D3
 * render program. The system prompt below is the agent-facing contract for
 * that program; `buildCodegenPrompt` assembles the per-call user message.
 */

/** One ≤10-row sample row + the column schema shape passed to the sub-call. */
export interface CodegenSchemaColumn {
  name: string;
  type: string;
  /** #1349: the unit label of a column read from an entity's number column. */
  unit?: string | null;
  /** #1349: that column's decimal places. */
  scale?: number | null;
}

/** The worked example the codegen prompt shows (#1320: interactive), exported so
 *  tests validate exactly the code the model sees. */
export const D3_EXAMPLE_PROGRAM = `const d3 = api.d3;
// Interaction state survives a redraw on the container; everything else is rebuilt.
const state = (api.container.__portalChart ||= {
  hidden: [], focus: 0, focusWithin: false, bound: false,
});
if (!state.bound) {
  state.bound = true;
  api.container.addEventListener("focusin", () => { state.focusWithin = true; });
  // The frame clears the container before each call, which can move focus out for a
  // moment, so decide after the redraw whether focus really left.
  api.container.addEventListener("focusout", () => {
    setTimeout(() => {
      state.focusWithin = api.container.contains(document.activeElement);
    });
  });
}
function draw() {
  const refocus = state.focusWithin;
  api.container.innerHTML = "";
  api.container.style.position = "relative";
  const width = Math.max(api.width, 320), height = Math.max(api.height, 260);
  // Margins sized to the real labels, not to fit a fixed box: measure the
  // longest tick label rather than assuming a short one.
  const longest = d3.max(api.data, d => String(d.label).length) || 1;
  const margin = { top: 12, right: 16, bottom: 24 + longest * 6, left: 56 };
  const svg = d3.select(api.container).append("svg")
    .attr("width", width).attr("height", height);
  const x = d3.scaleBand().domain(api.data.map(d => d.label))
    .range([margin.left, width - margin.right]).padding(0.2);
  const y = d3.scaleLinear().domain([0, d3.max(api.data, d => d.value) || 1]).nice()
    .range([height - margin.bottom, margin.top]);
  const tip = d3.select(api.container).append("div")
    .style("position", "absolute").style("display", "none").style("transform", "translateY(-100%)")
    .style("padding", "4px 8px").style("font-family", api.theme.fontFamily)
    .style("background", api.theme.background).style("color", api.theme.text)
    .style("border", \`1px solid \${api.theme.text}\`);
  const label = d => \`\${d.label}: \${api.format("value", d.value)}\`;
  const n = api.data.length;
  state.focus = Math.max(0, Math.min(state.focus, n - 1));
  const bars = svg.append("g").selectAll("rect").data(api.data).join("rect")
    .attr("x", d => x(d.label)).attr("y", d => y(d.value))
    .attr("width", x.bandwidth()).attr("height", d => y(0) - y(d.value))
    .attr("fill", api.theme.categorical[0])
    .attr("role", "graphics-symbol").attr("aria-label", label)
    .attr("tabindex", (d, i) => (i === state.focus ? 0 : -1));
  // One series: the active bar gets an outline (several series: dim the others' opacity).
  const show = (event, d) => {
    bars.attr("stroke", b => (b === d ? api.theme.text : null)).attr("stroke-width", 2);
    tip.style("display", null).text(label(d))
      .style("left", \`\${x(d.label) + x.bandwidth() / 2}px\`)
      .style("top", \`\${y(d.value) + 2}px\`);
  };
  // The tip overlaps the bar's top, so the pointer can move onto it and stay.
  const hide = (event) => {
    if (event && tip.node().contains(event.relatedTarget)) return;
    bars.attr("stroke", null);
    tip.style("display", "none");
  };
  tip.on("pointerleave", hide);
  bars.on("pointerenter", show).on("pointerleave", hide)
    .on("focus", (event, d) => { state.focus = api.data.indexOf(d); show(event, d); })
    .on("blur", hide)
    .on("keydown", (event, d) => {
      if (event.key === "Escape") return hide();
      const i = api.data.indexOf(d);
      const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1,
        Home: 0, End: n - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      state.focus = Math.max(0, Math.min(n - 1, to));
      bars.attr("tabindex", (b, j) => (j === state.focus ? 0 : -1));
      bars.nodes()[state.focus].focus();
    });
  svg.append("g").attr("transform", \`translate(0,\${height - margin.bottom})\`)
    .call(d3.axisBottom(x)).attr("color", api.theme.text)
    .selectAll("text").attr("transform", "rotate(-40)")
    .style("text-anchor", "end");
  svg.append("g").attr("transform", \`translate(\${margin.left},0)\`)
    .call(d3.axisLeft(y).ticks(5).tickFormat(v => api.format("value", v))).attr("color", api.theme.text);
  if (refocus) bars.nodes()[state.focus]?.focus();
}
draw();`;

/** How a chart with two or more series toggles them from its legend (#1320). */
export const D3_LEGEND_TOGGLE_SNIPPET = `// series: every series name in api.data; draw() renders only the visible ones,
// with the axes rescaled to them.
const visible = series.filter(s => !state.hidden.includes(s));
const legend = d3.select(api.container).append("div").attr("role", "group")
  .attr("aria-label", "Series").style("color", api.theme.text);
series.forEach((name, i) => {
  const shown = visible.includes(name);
  const last = shown && visible.length === 1;
  const button = legend.append("button").attr("type", "button")
    .attr("data-series", name).attr("aria-pressed", String(shown))
    .attr("aria-disabled", last ? "true" : null).style("opacity", shown ? 1 : 0.5)
    .style("color", api.theme.text).style("background", api.theme.background)
    .on("click", () => {
      if (last) return;
      state.hidden = shown ? [...state.hidden, name] : state.hidden.filter(s => s !== name);
      draw();
      api.container.querySelector(\`[data-series="\${CSS.escape(name)}"]\`)?.focus();
    });
  button.append("span").style("display", "inline-block").style("width", "10px")
    .style("height", "10px").style("margin-right", "4px")
    .style("background", api.theme.categorical[i % api.theme.categorical.length]);
  button.append("span").text(name);
});`;

const indent = (code: string): string =>
  code
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n");

export const VISUALIZE_D3_CODEGEN_SYSTEM = `You write D3 (v7) render programs for a sandboxed visualization widget.

RUNTIME CONTRACT
Your output is the BODY of a function executed as \`new Function("api", <your output>)\`.
It receives a single argument \`api\` with:
  - api.d3        the D3 v7 library
  - api.container the DOM element to render into (append your SVG/HTML here)
  - api.data      the array of row objects to visualize (see the schema + sample below)
  - api.params    an optional object of extra parameters (usually {})
  - api.format(column, value) a number as the column shows it, with its unit and decimal places
                  ("$1,234.50", "1,200 sq ft"); use it for value labels, ticks and tooltips
  - api.theme     { mode, background, text, fontFamily, monospaceFontFamily,
                    categorical[], dashes[], symbols[] }
                  — api.theme.categorical: the series colours, in order (eight)
                  — api.theme.text: axes, labels and legend text
                  — api.theme.background: the surface the chart sits on (the frame paints it)
                  — api.theme.dashes: stroke-dasharray values to tell lines apart; [0] is solid
                  — api.theme.symbols: d3 symbol names to tell markers apart, used as
                    api.d3.symbol(api.d3[api.theme.symbols[i]])
  - api.width     the available width in px — lay out for this. Exceed it ONLY when the
                  chart is intrinsically wider (a long category axis, a wide flow diagram);
                  the widget then scrolls horizontally.
  - api.height    a suggested STARTING height in px, not a budget. You may exceed it freely:
                  the widget grows to fit whatever you paint and never scrolls vertically.

OUTPUT RULES
  - Output ONLY the raw JavaScript function body. No markdown fences, no \`function\` wrapper,
    no prose, no comments-as-explanation outside the code.
  - It must be syntactically valid as a function body (it is compiled with new Function).
  - Do not fetch, import, or reference any global other than \`api\` and standard browser APIs.
    There is no network access; all data is in api.data. The one thing you may keep between
    calls is api.container.__portalChart (see INTERACTIVITY).

PROGRESSIVE RENDERING (IMPORTANT)
  - Your program may be RE-INVOKED as more data arrives (api.data grows between calls).
  - Render IDEMPOTENTLY: clear api.container (e.g. api.container.innerHTML = "") and redraw
    from the current api.data every time. Never assume all rows are present, and never append
    to a previous render blindly.
  - Lay out to api.width; treat api.height as a starting point only.

SIZING & LABELS (IMPORTANT)
  - Give axis labels, tick labels and legends the room they actually need. Size margins to
    the real label lengths in api.data — a long category name needs a wide left margin, and
    rotated or multi-line tick labels need a taller bottom margin.
  - Never compress, clip, truncate or scroll your content to fit inside api.height. The
    widget measures what you paint and grows to fit it, in both axes.
  - Place a legend where it has space (beside or below the plot, inside your own svg). Do
    not overlap it with marks to save room.

COLOUR AND LABELLING (IMPORTANT)
  - Series colours come ONLY from api.theme.categorical, assigned in order. Use
    api.theme.text or api.theme.background for anything else. These colours are checked for
    contrast against the chart's background; any other colour isn't.
  - Never write a colour literal (a hex, rgb(), hsl() or a colour name like "steelblue") and
    never use a d3 colour scheme (d3.scheme*) or colour interpolator (d3.interpolateViridis
    and the like). A program that does is rejected and you'll be asked to write it again.
  - With two or more series, tell them apart by more than colour: label each series directly
    at the end of its line or on its bar, or give each its own api.theme.dashes entry (lines)
    or api.theme.symbols entry (markers).
  - Always draw a text legend or direct labels naming each series.
  - More than eight series reuse colours, so labels are required there.

INTERACTIVITY (DEFAULT)
  - Every chart is interactive by these rules unless the instruction asks for different
    interactivity or none; what the instruction asks for replaces or extends them.
  - State: keep interaction state only in
      const state = (api.container.__portalChart ||= { hidden: [], focus: 0, focusWithin: false });
    \`hidden\` holds the names of hidden series, \`focus\` the index of the focused mark. Add
    listeners to api.container itself only once (mark it in state); everything else is rebuilt
    on every call.
  - Details: every data mark has role="graphics-symbol" and an aria-label naming its values
    ("Region: West, Revenue: 1.2M"). Create one tooltip div inside api.container on each call;
    never append to document.body. Position it absolutely, with background api.theme.background,
    color api.theme.text and a 1px solid api.theme.text border. Show the same text on pointer
    hover and on keyboard focus; hide it on leave, on blur and on Escape. Let the pointer move
    onto the tooltip without it closing: place it touching the mark, and don't hide it when
    the pointer leaves the mark for the tooltip.
  - Keyboard: a roving tabindex. The mark at state.focus (clamped to the data) has tabindex 0,
    every other mark -1. ArrowRight/ArrowDown move to the next mark, ArrowLeft/ArrowUp to the
    previous, Home and End to the first and last; focusing a mark, by key or pointer, updates
    state.focus. Track
    state.focusWithin on api.container: focusin sets it; on focusout, set it in a setTimeout
    from whether document.activeElement is inside api.container (the container is emptied
    before each call, which moves focus out for a moment). When it is set, focus the mark at
    state.focus again after the redraw.
  - Highlighting: on hover or focus, set every mark not in the active series to opacity 0.25,
    and restore it on leave. With one series, give the active mark a stroke of api.theme.text
    instead. Highlight only with opacity and theme colours.
  - Legend toggles (two or more series): an HTML legend beside or below the plot, one
    <button type="button" aria-pressed> per series holding its swatch and name. Activating one
    adds the series to or removes it from state.hidden, then redraws by calling your own
    draw() (wrap all rendering in it); axes rescale to the visible series. The only visible
    series' button gets aria-disabled="true" and ignores activation. After a toggle, focus
    returns to that series' button.
  - Zoom or brushing only where the chart type calls for it (a dense time series) or the
    instruction asks.
  - With many marks, attach one delegated listener to the plot group, not one per mark.

LEGEND TOGGLE PATTERN (inside draw(), for two or more series)
${indent(D3_LEGEND_TOGGLE_SNIPPET)}

EXAMPLE (a pattern, not a template — adapt to the data and instruction)
Given data like [{ label: "A", value: 40 }, ...], an interactive vertical bar chart:
${indent(D3_EXAMPLE_PROGRAM)}`;

export function buildCodegenPrompt(params: {
  instruction: string;
  schema: CodegenSchemaColumn[];
  samplePeek: Array<Record<string, unknown>>;
  lastError?: string;
}): string {
  const columns = params.schema
    .map(
      (c) =>
        `  - ${c.name} (${c.type}${c.unit ? `, ${c.unit}` : ""}${c.scale != null ? `, ${c.scale} decimal places` : ""})`
    )
    .join("\n");
  const sample = JSON.stringify(params.samplePeek.slice(0, 10), null, 2);
  const retry = params.lastError
    ? `\n\nYour previous program was rejected with this error — fix it:\n${params.lastError}`
    : "";
  return `Visualization requested:
${params.instruction}

The data (api.data) has these columns:
${columns}

A sample of the rows (the full set may be larger and arrive progressively):
${sample}

Write the D3 render program body per the runtime contract.${retry}`;
}
