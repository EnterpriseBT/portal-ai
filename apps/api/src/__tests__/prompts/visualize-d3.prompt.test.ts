import { describe, it, expect } from "@jest/globals";

import {
  D3_EXAMPLE_PROGRAM,
  D3_LEGEND_TOGGLE_SNIPPET,
  VISUALIZE_D3_CODEGEN_SYSTEM,
  buildCodegenPrompt,
} from "../../prompts/visualize-d3.prompt.js";
import { validateProgram } from "../../tools/visualize-d3.validate.js";

describe("VISUALIZE_D3_CODEGEN_SYSTEM (#269)", () => {
  it("states the runtime contract, idempotence rule, output shape, and a worked example", () => {
    const s = VISUALIZE_D3_CODEGEN_SYSTEM;
    // The api object the sandbox exposes.
    expect(s).toMatch(/api\.data/);
    expect(s).toMatch(/api\.theme/);
    expect(s).toMatch(/api\.container/);
    // Executed as new Function — the program is a function body.
    expect(s).toMatch(/new Function/);
    expect(s.toLowerCase()).toMatch(/function body/);
    // Progressive-render idempotence.
    expect(s.toLowerCase()).toMatch(/idempotent|re-?invoked|clear|redraw/);
    // A worked example (svg/append).
    expect(s.toLowerCase()).toMatch(/example/);
    expect(s).toMatch(/svg|append/);
  });
});

// #278: the two axes are NOT symmetric. `api.width` is a layout constraint
// the program should respect; `api.height` carries no budget, because the
// widget always grows to fit whatever is painted and never scrolls
// vertically. The old wording steered straight into the clipping bug.
describe("VISUALIZE_D3_CODEGEN_SYSTEM sizing semantics (#278)", () => {
  const s = VISUALIZE_D3_CODEGEN_SYSTEM;

  it("describes width as the available width and height as exceedable", () => {
    expect(s).toMatch(/api\.width\s+.*available width/);
    // The height line must say it may be exceeded / is only a starting point.
    expect(s).toMatch(/api\.height\s+.*(exceed|starting|suggested)/i);
    expect(s.toLowerCase()).toMatch(
      /grows to fit|grow to fit|fits? (the )?whole/
    );
  });

  it("tells the program to give labels and legends the room they need", () => {
    expect(s.toLowerCase()).toMatch(/label|legend/);
    expect(s.toLowerCase()).toMatch(
      /never (compress|clip|shrink)|do not (compress|clip)/
    );
  });

  it('no longer instructs the program to "stay bounded" by the height', () => {
    // The exact instruction that produced clipped axes and legends.
    expect(s).not.toMatch(/stay bounded/i);
  });

  it("derives the example's height from api.height rather than hardcoding it", () => {
    expect(s).not.toMatch(/height\s*=\s*260/);
    // The example still shows an explicit height, sourced from the api.
    expect(s).toMatch(/height\s*=\s*[^;\n]*api\.height/);
  });
});

describe("buildCodegenPrompt (#269)", () => {
  const schema = [
    { name: "month", type: "text" },
    { name: "revenue", type: "numeric" },
  ];
  const samplePeek = [{ month: "Jan", revenue: 10 }];

  it("interpolates the instruction, schema columns, and sample", () => {
    const p = buildCodegenPrompt({
      instruction: "bar chart of revenue by month",
      schema,
      samplePeek,
    });
    expect(p).toMatch(/bar chart of revenue by month/);
    expect(p).toMatch(/month/);
    expect(p).toMatch(/revenue/);
    expect(p).toMatch(/Jan/);
  });

  it("includes the prior error on a retry", () => {
    const p = buildCodegenPrompt({
      instruction: "x",
      schema,
      samplePeek,
      lastError: "Unexpected token )",
    });
    expect(p).toMatch(/Unexpected token \)/);
  });

  it("says a retry's error was a rejection, not only a compile failure (#1022)", () => {
    const p = buildCodegenPrompt({
      instruction: "x",
      schema,
      samplePeek,
      lastError:
        'Colour "red" on line 3: take series colours from api.theme.categorical, …',
    });
    expect(p).toMatch(/was rejected/);
    expect(p).not.toMatch(/failed to compile/);
  });
});

// #1022: series colours come only from the theme, and two or more series
// differ by more than colour.
describe("VISUALIZE_D3_CODEGEN_SYSTEM colour and labelling (#1022)", () => {
  const s = VISUALIZE_D3_CODEGEN_SYSTEM;

  it("documents the theme fields a program may use", () => {
    for (const field of ["background", "categorical", "dashes", "symbols"]) {
      expect(s).toContain(`api.theme.${field}`);
    }
  });

  it("forbids colour literals and d3 colour schemes", () => {
    expect(s).toMatch(/never write a colou?r literal/i);
    expect(s).toMatch(/d3\.scheme/);
    expect(s).toMatch(/rejected/i);
  });

  it("requires a second cue and a text legend from two series up", () => {
    expect(s).toMatch(/two or more series/i);
    expect(s).toMatch(/label each series directly/i);
    expect(s).toMatch(/api\.theme\.dashes/);
    expect(s).toMatch(/api\.theme\.symbols/);
    expect(s).toMatch(/text legend/i);
  });

  it("its worked example passes the colour check", () => {
    const example = s.slice(s.indexOf("EXAMPLE"));
    const body = example.slice(
      example.indexOf("\n", example.indexOf("Given data")) + 1
    );
    expect(validateProgram(body)).toEqual({ ok: true });
  });
});

// #1320: charts are interactive unless the instruction says otherwise.
describe("VISUALIZE_D3_CODEGEN_SYSTEM interactivity (#1320)", () => {
  const s = VISUALIZE_D3_CODEGEN_SYSTEM;
  const section = s.slice(
    s.indexOf("INTERACTIVITY (DEFAULT)"),
    s.indexOf("EXAMPLE (")
  );

  it("sits between colour and the example, and yields to the instruction", () => {
    const at = s.indexOf("INTERACTIVITY (DEFAULT)");
    expect(at).toBeGreaterThan(s.indexOf("COLOUR AND LABELLING"));
    expect(at).toBeLessThan(s.indexOf("EXAMPLE ("));
    expect(section).toMatch(/unless the instruction/i);
  });

  it("keeps interaction state only on api.container.__portalChart", () => {
    expect(section).toContain("api.container.__portalChart");
    for (const field of ["hidden", "focus", "focusWithin"]) {
      expect(section).toContain(field);
    }
  });

  it("names every mark and moves focus with a roving tabindex", () => {
    expect(section).toContain('role="graphics-symbol"');
    expect(section).toContain("aria-label");
    expect(section).toMatch(/tabindex/);
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End", "Escape"]) {
      expect(section).toContain(key);
    }
  });

  it("toggles series with aria-pressed buttons, never hiding the last", () => {
    expect(section).toContain("aria-pressed");
    expect(section).toContain("aria-disabled");
    expect(section).toMatch(/rescale/i);
  });

  it("highlights by opacity and colours the tooltip from the theme", () => {
    expect(section).toMatch(/opacity/);
    expect(section).toContain("api.theme.background");
    expect(section).toContain("api.theme.text");
    expect(section).toMatch(/never append to document\.body/i);
  });

  it("keeps a tooltip open while the pointer is over it (WCAG 1.4.13)", () => {
    expect(section).toMatch(/move\s+onto the tooltip without it closing/);
    expect(D3_EXAMPLE_PROGRAM).not.toContain("pointer-events");
    expect(D3_EXAMPLE_PROGRAM).toMatch(/tip\.on\("pointerleave"/);
  });

  it("names the one exception to the no-globals rule", () => {
    const rules = s.slice(s.indexOf("OUTPUT RULES"), s.indexOf("PROGRESSIVE"));
    expect(rules).toContain("api.container.__portalChart");
  });

  it("shows the example and the legend pattern verbatim", () => {
    expect(s).toContain(D3_EXAMPLE_PROGRAM.split("\n")[0]);
    expect(section).toContain(D3_LEGEND_TOGGLE_SNIPPET.split("\n")[0]);
  });

  it("its example is interactive and passes validation", () => {
    expect(validateProgram(D3_EXAMPLE_PROGRAM)).toEqual({ ok: true });
    for (const part of [
      "__portalChart",
      "graphics-symbol",
      "aria-label",
      "tabindex",
      "ArrowRight",
      "focusWithin",
    ]) {
      expect(D3_EXAMPLE_PROGRAM).toContain(part);
    }
  });

  // Code review: the frame empties the container before calling the program,
  // so a focusout then mustn't count as the user leaving.
  it("decides after the redraw whether focus left the chart", () => {
    expect(section).toMatch(/setTimeout/);
    expect(section).toContain("document.activeElement");
    expect(D3_EXAMPLE_PROGRAM).toMatch(
      /setTimeout\(\(\) => \{\s*state\.focusWithin = api\.container\.contains\(document\.activeElement\)/
    );
  });

  it("its legend pattern passes validation", () => {
    expect(validateProgram(D3_LEGEND_TOGGLE_SNIPPET)).toEqual({ ok: true });
    expect(D3_LEGEND_TOGGLE_SNIPPET).toContain("aria-pressed");
    expect(D3_LEGEND_TOGGLE_SNIPPET).toContain("aria-disabled");
  });
});

describe("number formatting in charts (#1349)", () => {
  it("offers api.format and the example uses it for its axis and labels", () => {
    expect(VISUALIZE_D3_CODEGEN_SYSTEM).toMatch(/api\.format\(column, value\)/);
    expect(D3_EXAMPLE_PROGRAM).toContain(
      'tickFormat(v => api.format("value", v))'
    );
    expect(D3_EXAMPLE_PROGRAM).toContain('api.format("value", d.value)');
    expect(validateProgram(D3_EXAMPLE_PROGRAM)).toEqual({ ok: true });
  });

  it("names a column's unit and decimal places, and nothing for one without", () => {
    const p = buildCodegenPrompt({
      instruction: "x",
      schema: [
        { name: "rent", type: "number", unit: "USD / sq ft", scale: 2 },
        { name: "n", type: "number", unit: null, scale: null },
      ],
      samplePeek: [],
    });
    expect(p).toContain("  - rent (number, USD / sq ft, 2 decimal places)");
    expect(p).toContain("  - n (number)\n");
  });
});
