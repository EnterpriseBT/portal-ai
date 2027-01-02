import type { ResolvedColumn } from "@portalai/core/contracts";

import {
  serializeRecordFields,
  validateRequiredFields,
  initializeRecordFields,
  unreadableFieldHint,
  unreadableFieldKeys,
} from "../utils/record-field-serialization.util";

// ── Helpers ──────────────────────────────────────────────────────────

function col(
  key: string,
  type: ResolvedColumn["type"],
  overrides?: Partial<ResolvedColumn>
): ResolvedColumn {
  return {
    key,
    normalizedKey: key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    type,
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
    ...overrides,
  };
}

describe("serializeRecordFields", () => {
  it("serializes string field", () => {
    const { data, errors } = serializeRecordFields([col("name", "string")], {
      name: "Alice",
    });
    expect(data.name).toBe("Alice");
    expect(errors).toEqual({});
  });

  it("serializes empty string to null", () => {
    const { data, errors } = serializeRecordFields([col("name", "string")], {
      name: "",
    });
    expect(data.name).toBeNull();
    expect(errors).toEqual({});
  });

  it("serializes number field", () => {
    const { data, errors } = serializeRecordFields([col("age", "number")], {
      age: "25",
    });
    expect(data.age).toBe("25");
    expect(errors).toEqual({});
  });

  // #1349: the typed decimal is sent as written, never through a float.
  it.each([
    ["0.1", "0.1"],
    [" 12.50 ", "12.50"],
    ["12345678901234567890.123456789012", "12345678901234567890.123456789012"],
    ["-3e2", "-3e2"],
  ])("keeps the number %p exact as %p", (input, expected) => {
    const { data, errors } = serializeRecordFields([col("amount", "number")], {
      amount: input,
    });
    expect(data.amount).toBe(expected);
    expect(errors).toEqual({});
  });

  it.each(["1,234", "10 HP", "1.2.3", "Infinity"])(
    "refuses %p as a number",
    (input) => {
      const { data, errors } = serializeRecordFields(
        [col("amount", "number")],
        { amount: input }
      );
      expect(errors.amount).toBe("Must be a valid number");
      expect(data.amount).toBeNull();
    }
  );

  it("returns error for non-numeric number field", () => {
    const { errors } = serializeRecordFields([col("age", "number")], {
      age: "abc",
    });
    expect(errors.age).toBe("Must be a valid number");
  });

  it("serializes empty number to null", () => {
    const { data, errors } = serializeRecordFields([col("age", "number")], {
      age: "",
    });
    expect(data.age).toBeNull();
    expect(errors).toEqual({});
  });

  it("serializes boolean true", () => {
    const { data, errors } = serializeRecordFields([col("active", "boolean")], {
      active: true,
    });
    expect(data.active).toBe(true);
    expect(errors).toEqual({});
  });

  it("serializes boolean false", () => {
    const { data, errors } = serializeRecordFields([col("active", "boolean")], {
      active: false,
    });
    expect(data.active).toBe(false);
    expect(errors).toEqual({});
  });

  it("serializes date field as string", () => {
    const { data, errors } = serializeRecordFields([col("dob", "date")], {
      dob: "2024-01-15",
    });
    expect(data.dob).toBe("2024-01-15");
    expect(errors).toEqual({});
  });

  it("refuses an incomplete date, naming what to enter (#1398)", () => {
    const { data, errors } = serializeRecordFields(
      [col("dob", "date"), col("seen", "datetime")],
      { dob: "invalid", seen: "invalid" }
    );
    expect(errors).toEqual({
      dob: "Enter a date",
      seen: "Enter a date and time",
    });
    expect(data).not.toHaveProperty("dob");
    expect(data).not.toHaveProperty("seen");
  });

  it("serializes an empty date or date-time as null (#1398)", () => {
    const { data, errors } = serializeRecordFields(
      [col("dob", "date"), col("seen", "datetime")],
      { dob: "", seen: "" }
    );
    expect(data).toEqual({ dob: null, seen: null });
    expect(errors).toEqual({});
  });

  it("sends a typed date-time as entered (#1398)", () => {
    const { data } = serializeRecordFields([col("seen", "datetime")], {
      seen: "2025-02-01T14:30",
    });
    expect(data.seen).toBe("2025-02-01T14:30");
  });

  it("resends an untouched stored date-time unchanged (#1398)", () => {
    const { data } = serializeRecordFields([col("seen", "datetime")], {
      seen: "2025-02-01T14:30:00.000+00:00",
    });
    expect(data.seen).toBe("2025-02-01T14:30:00.000+00:00");
  });

  it("serializes json field", () => {
    const { data, errors } = serializeRecordFields([col("meta", "json")], {
      meta: '{"a":1}',
    });
    expect(data.meta).toEqual({ a: 1 });
    expect(errors).toEqual({});
  });

  it("returns error for invalid json", () => {
    const { errors } = serializeRecordFields([col("meta", "json")], {
      meta: "{bad",
    });
    expect(errors.meta).toMatch(/Invalid JSON:/);
  });

  // #757: the dialog used to send the raw text, so an empty Geometry
  // reached the API as "" and the record saved without a wide-table row.
  it("serializes empty geometry to null", () => {
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: "",
    });
    expect(data.geom).toBeNull();
    expect(errors).toEqual({});
  });

  it("parses geometry text to a GeoJSON object", () => {
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: '{"type":"Point","coordinates":[-122.4,37.8]}',
    });
    expect(data.geom).toEqual({ type: "Point", coordinates: [-122.4, 37.8] });
    expect(errors).toEqual({});
  });

  it("returns error for geometry text that isn't JSON", () => {
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: "not json",
    });
    expect(errors.geom).toMatch(/^Invalid GeoJSON:/);
    expect(data.geom).toBeNull();
  });

  it("returns error for geometry JSON that isn't an object", () => {
    for (const geom of ['"x"', "5", "[1,2]", "null"]) {
      const { errors } = serializeRecordFields([col("geom", "geometry")], {
        geom,
      });
      expect(errors.geom).toBe("Value must be a GeoJSON geometry object");
    }
  });

  it("returns error for a geometry object without a GeoJSON type", () => {
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: '{"lat":1,"lng":2}',
    });
    expect(errors.geom).toMatch(/^GeoJSON "type" must be one of Point,/);
    expect(data.geom).toBeNull();
  });

  it("returns error for a GeoJSON geometry missing its coordinates", () => {
    const { errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: '{"type":"Point"}',
    });
    expect(errors.geom).toBe('A GeoJSON Point needs a "coordinates" array');
  });

  // #1470: JSON.parse reads 1e999 as Infinity, which would be sent as null.
  it.each([
    ["an infinite coordinate", '{"type":"Point","coordinates":[1e999,0]}'],
    [
      "a negative infinite coordinate",
      '{"type":"Point","coordinates":[0,-1e999]}',
    ],
    [
      "an infinite coordinate deep in a polygon",
      '{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1e999],[0,0]]]}',
    ],
    [
      "an infinite coordinate in a collection member",
      '{"type":"GeometryCollection","geometries":[{"type":"LineString","coordinates":[[0,0],[1e999,1]]}]}',
    ],
    [
      "a coordinate that isn't a number",
      '{"type":"Point","coordinates":["1",0]}',
    ],
  ])("returns error for a geometry with %s", (_label, geom) => {
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom,
    });
    expect(errors.geom).toBe("GeoJSON coordinates must be finite numbers");
    expect(data.geom).toBeNull();
  });

  // #1514: the API drops a height, so an imported record with an empty one
  // must still be editable here.
  it.each([
    ["a height", '{"type":"Point","coordinates":[1,2,3]}'],
    ["a null height", '{"type":"Point","coordinates":[1,2,null]}'],
    [
      "null heights in a collection member",
      '{"type":"GeometryCollection","geometries":[{"type":"LineString","coordinates":[[0,0,null],[1,1,null]]}]}',
    ],
  ])("accepts a geometry with %s", (_label, geom) => {
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom,
    });
    expect(errors).toEqual({});
    expect(data.geom).toEqual(JSON.parse(geom));
  });

  it("accepts finite coordinates far outside the map's range", () => {
    const geom = {
      type: "LineString",
      coordinates: [
        [1e300, 0],
        [-1e300, 5],
      ],
    };
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: JSON.stringify(geom),
    });
    expect(errors).toEqual({});
    expect(data.geom).toEqual(geom);
  });

  it("accepts a GeometryCollection with geometries", () => {
    const geom = {
      type: "GeometryCollection",
      geometries: [{ type: "Point", coordinates: [1, 2] }],
    };
    const { data, errors } = serializeRecordFields([col("geom", "geometry")], {
      geom: JSON.stringify(geom),
    });
    expect(errors).toEqual({});
    expect(data.geom).toEqual(geom);
  });

  it("serializes array field", () => {
    const { data, errors } = serializeRecordFields([col("tags", "array")], {
      tags: '["a","b"]',
    });
    expect(data.tags).toEqual(["a", "b"]);
    expect(errors).toEqual({});
  });

  it("returns error for non-array json in array field", () => {
    const { errors } = serializeRecordFields([col("tags", "array")], {
      tags: '{"a":1}',
    });
    expect(errors.tags).toBe("Value must be a JSON array");
  });

  it("serializes reference-array", () => {
    const { data, errors } = serializeRecordFields(
      [col("ids", "reference-array")],
      { ids: "a, b, c" }
    );
    expect(data.ids).toEqual(["a", "b", "c"]);
    expect(errors).toEqual({});
  });

  it("serializes empty reference-array to null", () => {
    const { data, errors } = serializeRecordFields(
      [col("ids", "reference-array")],
      { ids: "" }
    );
    expect(data.ids).toBeNull();
    expect(errors).toEqual({});
  });

  it("serializes enum field as string", () => {
    const { data, errors } = serializeRecordFields([col("status", "enum")], {
      status: "active",
    });
    expect(data.status).toBe("active");
    expect(errors).toEqual({});
  });

  it("serializes empty enum to null", () => {
    const { data, errors } = serializeRecordFields([col("status", "enum")], {
      status: "",
    });
    expect(data.status).toBeNull();
    expect(errors).toEqual({});
  });
});

describe("validateRequiredFields", () => {
  it("returns error for empty required string", () => {
    const errors = validateRequiredFields(
      [col("name", "string", { required: true })],
      { name: "" }
    );
    expect(errors.name).toBe("Name is required");
  });

  it("returns error for null required field", () => {
    const errors = validateRequiredFields(
      [col("name", "string", { required: true })],
      { name: null }
    );
    expect(errors.name).toBe("Name is required");
  });

  it("passes for non-empty required field", () => {
    const errors = validateRequiredFields(
      [col("name", "string", { required: true })],
      { name: "Alice" }
    );
    expect(errors).toEqual({});
  });

  it("passes for non-required empty field", () => {
    const errors = validateRequiredFields(
      [col("name", "string", { required: false })],
      { name: "" }
    );
    expect(errors).toEqual({});
  });

  it("boolean required fields always pass", () => {
    const errors = validateRequiredFields(
      [col("active", "boolean", { required: true })],
      { active: false }
    );
    expect(errors).toEqual({});
  });
});

describe("initializeRecordFields", () => {
  it("initializes string with defaultValue", () => {
    const values = initializeRecordFields([
      col("name", "string", { defaultValue: "hello" }),
    ]);
    expect(values.name).toBe("hello");
  });

  it("initializes string without default to empty string", () => {
    const values = initializeRecordFields([col("name", "string")]);
    expect(values.name).toBe("");
  });

  it("initializes boolean as false", () => {
    const values = initializeRecordFields([col("active", "boolean")]);
    expect(values.active).toBe(false);
  });

  it("initializes json as empty string", () => {
    const values = initializeRecordFields([col("meta", "json")]);
    expect(values.meta).toBe("");
  });

  it("deserializes existing json object to pretty-printed string", () => {
    const values = initializeRecordFields([col("meta", "json")], {
      meta: { a: 1 },
    });
    expect(values.meta).toBe('{\n  "a": 1\n}');
  });

  it("initializes geometry as empty string", () => {
    const values = initializeRecordFields([col("geom", "geometry")]);
    expect(values.geom).toBe("");
  });

  it("deserializes existing geometry object to pretty-printed JSON", () => {
    const values = initializeRecordFields([col("geom", "geometry")], {
      geom: { type: "Point", coordinates: [1, 2] },
    });
    expect(values.geom).toBe(
      JSON.stringify({ type: "Point", coordinates: [1, 2] }, null, 2)
    );
  });

  it("deserializes existing null geometry to empty string", () => {
    const values = initializeRecordFields([col("geom", "geometry")], {
      geom: null,
    });
    expect(values.geom).toBe("");
  });

  it("deserializes existing number to string", () => {
    const values = initializeRecordFields([col("age", "number")], { age: 25 });
    expect(values.age).toBe("25");
  });

  it("keeps a stored decimal string as written (#1349)", () => {
    const values = initializeRecordFields([col("rent", "number")], {
      rent: "12.50",
    });
    expect(values.rent).toBe("12.50");
  });

  it("deserializes existing boolean — pass through", () => {
    const values = initializeRecordFields([col("active", "boolean")], {
      active: true,
    });
    expect(values.active).toBe(true);
  });

  it("passes through existing string", () => {
    const values = initializeRecordFields([col("name", "string")], {
      name: "Alice",
    });
    expect(values.name).toBe("Alice");
  });
});

describe("normalizedKey used as data key (not col.key)", () => {
  it("serializeRecordFields uses normalizedKey for input and output", () => {
    const c = col("first_name", "string", { normalizedKey: "fname" });
    const { data, errors } = serializeRecordFields([c], { fname: "Alice" });
    expect(data.fname).toBe("Alice");
    expect(data).not.toHaveProperty("first_name");
    expect(errors).toEqual({});
  });

  it("validateRequiredFields uses normalizedKey for value lookup and error keys", () => {
    const c = col("first_name", "string", {
      normalizedKey: "fname",
      required: true,
    });
    const errors = validateRequiredFields([c], { fname: "" });
    expect(errors.fname).toBe("First_name is required");
    expect(errors).not.toHaveProperty("first_name");
  });

  it("initializeRecordFields uses normalizedKey for output keys", () => {
    const c = col("first_name", "string", {
      normalizedKey: "fname",
      defaultValue: "hello",
    });
    const values = initializeRecordFields([c]);
    expect(values.fname).toBe("hello");
    expect(values).not.toHaveProperty("first_name");
  });

  it("initializeRecordFields reads existingData by normalizedKey", () => {
    const c = col("first_name", "string", { normalizedKey: "fname" });
    const values = initializeRecordFields([c], { fname: "Bob" });
    expect(values.fname).toBe("Bob");
  });
});

// ── Unreadable stored values (#1410) ─────────────────────────────────

describe("unreadableFieldKeys", () => {
  const columns = [
    col("due", "date"),
    col("starts", "date", { required: true }),
    col("missing", "string", { required: true }),
    col("status", "enum"),
    col("notes", "string"),
  ];

  it("marks a null field with a cast error, required or not", () => {
    const keys = unreadableFieldKeys(
      columns,
      { due: null, starts: null, missing: "x", status: "x", notes: "" },
      [
        { field: "due", error: "Expected a valid date" },
        { field: "starts", error: "Expected a valid date" },
      ]
    );
    expect([...keys]).toEqual(["due", "starts"]);
  });

  it("skips a required field that is simply missing", () => {
    const keys = unreadableFieldKeys(columns, { missing: null }, [
      { field: "missing", error: "Required field is missing" },
    ]);
    expect(keys.size).toBe(0);
  });

  it("skips a field with an error but a value (enum, pattern)", () => {
    const keys = unreadableFieldKeys(columns, { status: "nope" }, [
      { field: "status", error: "Value must be one of: a, b" },
    ]);
    expect(keys.size).toBe(0);
  });

  it("skips a null field without an error, and handles no errors", () => {
    expect(unreadableFieldKeys(columns, { due: null }, []).size).toBe(0);
    expect(unreadableFieldKeys(columns, { due: null }, null).size).toBe(0);
    expect(unreadableFieldKeys(columns, { due: null }, undefined).size).toBe(0);
  });

  it("skips a column the record doesn't hold", () => {
    const keys = unreadableFieldKeys(columns, {}, [
      { field: "due", error: "Expected a valid date" },
    ]);
    expect(keys.size).toBe(0);
  });
});

describe("unreadableFieldHint", () => {
  it.each([
    ["date", "a date", "Enter a date"],
    ["datetime", "a date and time", "Enter a date and time"],
    ["number", "a number", "Enter a number"],
    ["boolean", "true or false", "Tick or untick the box"],
    ["json", "JSON", "Enter JSON"],
    ["array", "a JSON array", "Enter a JSON array"],
    ["geometry", "a GeoJSON geometry", "Enter a GeoJSON geometry"],
  ] as const)("names the %s type and offers to clear", (type, as, enter) => {
    expect(unreadableFieldHint(col("f", type), false)).toBe(
      `The stored value couldn't be read as ${as}. ${enter}, or clear it.`
    );
  });

  it("doesn't offer to clear a required field", () => {
    expect(
      unreadableFieldHint(col("f", "date", { required: true }), false)
    ).toBe("The stored value couldn't be read as a date. Enter a date.");
  });

  it("falls back for a type without its own wording", () => {
    expect(unreadableFieldHint(col("f", "reference-array"), false)).toBe(
      "The stored value couldn't be read as this field's type. Enter a value, or clear it."
    );
  });

  it("names the default a cleared field takes", () => {
    expect(
      unreadableFieldHint(col("f", "number", { defaultValue: "0" }), true)
    ).toBe(
      "The stored value will be replaced with the default, 0, when you save."
    );
  });

  it("says the value goes on save once cleared", () => {
    expect(unreadableFieldHint(col("f", "number"), true)).toBe(
      "The stored value will be cleared when you save."
    );
  });
});
