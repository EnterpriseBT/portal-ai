import { INVALID_DATE } from "@portalai/core/ui";
import { compareDecimals, parseDecimal } from "@portalai/core/utils";
import { RECORD_REQUIRED_FIELD_MISSING_ERROR } from "@portalai/core/contracts";
import type { ResolvedColumn } from "@portalai/core/contracts";
import type { EntityRecord } from "@portalai/core/models";

const GEOJSON_GEOMETRY_TYPES = [
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
];

/**
 * Why a parsed value isn't a GeoJSON geometry, or null when it is (#757).
 * Mirrors the shape the API's geometry audit accepts, so the field error
 * shows before the request rather than as a 400 after it. PostGIS still has
 * the last word on the coordinates themselves.
 */
export function geoJsonGeometryError(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "Value must be a GeoJSON geometry object";
  }
  const { type } = value as { type?: unknown };
  if (typeof type !== "string" || !GEOJSON_GEOMETRY_TYPES.includes(type)) {
    return `GeoJSON "type" must be one of ${GEOJSON_GEOMETRY_TYPES.join(", ")}`;
  }
  const member = type === "GeometryCollection" ? "geometries" : "coordinates";
  if (!Array.isArray((value as Record<string, unknown>)[member])) {
    return `A GeoJSON ${type} needs a "${member}" array`;
  }
  // #1470: JSON.parse reads 1e999 as Infinity, which would be sent as null
  // and stored as 0.
  if (!hasFiniteCoordinates(value)) {
    return "GeoJSON coordinates must be finite numbers";
  }
  return null;
}

/** Every longitude and latitude under `coordinates`, and under each member of
 *  a `geometries` list, is finite. The API drops the height after them, so an
 *  empty one is no reason to refuse the shape (#1514). */
function hasFiniteCoordinates(geometry: unknown): boolean {
  if (geometry === null || typeof geometry !== "object") return true;
  const { coordinates, geometries } = geometry as {
    coordinates?: unknown;
    geometries?: unknown;
  };
  const finite = (node: unknown): boolean =>
    Array.isArray(node)
      ? (Array.isArray(node[0]) ? node : node.slice(0, 2)).every(finite)
      : typeof node === "number" && Number.isFinite(node);
  if (coordinates !== undefined && !finite(coordinates)) return false;
  return Array.isArray(geometries)
    ? geometries.every(hasFiniteCoordinates)
    : true;
}

/**
 * Serialize form values into normalizedData for API submission.
 * Returns { data, errors } — errors is non-empty if fields are invalid.
 */
export function serializeRecordFields(
  columns: ResolvedColumn[],
  values: Record<string, unknown>
): { data: Record<string, unknown>; errors: Record<string, string> } {
  const data: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const col of columns) {
    const raw = values[col.normalizedKey];

    switch (col.type) {
      case "string":
      case "reference":
      case "enum": {
        const str = String(raw ?? "");
        data[col.normalizedKey] = str === "" ? null : str;
        break;
      }

      // #1398: the date fields report an incomplete or impossible entry as
      // INVALID_DATE, which is refused rather than sent or dropped.
      case "date":
      case "datetime": {
        const str = String(raw ?? "");
        if (str === INVALID_DATE) {
          errors[col.normalizedKey] =
            col.type === "date" ? "Enter a date" : "Enter a date and time";
          break;
        }
        data[col.normalizedKey] = str === "" ? null : str;
        break;
      }

      // #1349: the value stays the exact decimal string the user typed; a
      // JS number would round anything past ~15 digits. The API rounds it
      // to the column's decimal places.
      case "number": {
        const str = String(raw ?? "").trim();
        if (str === "") {
          data[col.normalizedKey] = null;
        } else if (parseDecimal(str) === null) {
          errors[col.normalizedKey] = "Must be a valid number";
          data[col.normalizedKey] = null;
        } else {
          data[col.normalizedKey] = str;
        }
        break;
      }

      case "boolean": {
        data[col.normalizedKey] = raw;
        break;
      }

      case "json": {
        const str = String(raw ?? "");
        if (str === "") {
          data[col.normalizedKey] = null;
        } else {
          try {
            data[col.normalizedKey] = JSON.parse(str);
          } catch (e) {
            errors[col.normalizedKey] = `Invalid JSON: ${(e as Error).message}`;
            data[col.normalizedKey] = null;
          }
        }
        break;
      }

      case "array": {
        const str = String(raw ?? "");
        if (str === "") {
          data[col.normalizedKey] = null;
        } else {
          try {
            const parsed = JSON.parse(str);
            if (!Array.isArray(parsed)) {
              errors[col.normalizedKey] = "Value must be a JSON array";
              data[col.normalizedKey] = null;
            } else {
              data[col.normalizedKey] = parsed;
            }
          } catch (e) {
            errors[col.normalizedKey] = `Invalid JSON: ${(e as Error).message}`;
            data[col.normalizedKey] = null;
          }
        }
        break;
      }

      case "geometry": {
        // #757: the API stores a GeoJSON geometry object or null. Raw text
        // (including "") is refused there, so parse and check it here.
        const str = String(raw ?? "");
        data[col.normalizedKey] = null;
        if (str === "") break;
        try {
          const parsed = JSON.parse(str);
          const problem = geoJsonGeometryError(parsed);
          if (problem) errors[col.normalizedKey] = problem;
          else data[col.normalizedKey] = parsed;
        } catch (e) {
          errors[col.normalizedKey] =
            `Invalid GeoJSON: ${(e as Error).message}`;
        }
        break;
      }

      case "reference-array": {
        const str = String(raw ?? "");
        if (str === "") {
          data[col.normalizedKey] = null;
        } else {
          data[col.normalizedKey] = str
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        }
        break;
      }

      default:
        data[col.normalizedKey] = raw;
    }
  }

  return { data, errors };
}

/**
 * Validate required fields. Returns errors for required columns with empty/null values.
 *
 * Deliberately stricter than the API (#615): the API accepts a record with a
 * missing required field and records it as a soft `validationErrors` entry
 * ("Required field is missing", apps/api/src/utils/field-validation.util.ts),
 * because synced data arrives incomplete. A person filling in the form can
 * supply the value, so the form blocks instead.
 */
export function validateRequiredFields(
  columns: ResolvedColumn[],
  values: Record<string, unknown>
): Record<string, string> {
  const errors: Record<string, string> = {};

  for (const col of columns) {
    if (!col.required) continue;
    // Boolean fields always pass — no empty state
    if (col.type === "boolean") continue;

    const val = values[col.normalizedKey];
    if (val === null || val === undefined || val === "") {
      errors[col.normalizedKey] = `${col.label} is required`;
    }
  }

  return errors;
}

/**
 * Build initial form values from column definitions.
 * Used by CreateEntityRecordDialog for default values.
 * Used by EditEntityRecordDialog to deserialize existing normalizedData.
 */
export function initializeRecordFields(
  columns: ResolvedColumn[],
  existingData?: Record<string, unknown>
): Record<string, unknown> {
  const values: Record<string, unknown> = {};

  for (const col of columns) {
    if (existingData && col.normalizedKey in existingData) {
      const val = existingData[col.normalizedKey];

      switch (col.type) {
        case "json":
        case "array":
        case "geometry":
          // Deserialize objects/arrays to pretty-printed JSON string
          values[col.normalizedKey] =
            val !== null && typeof val === "object"
              ? JSON.stringify(val, null, 2)
              : val !== null && val !== undefined
                ? String(val)
                : "";
          break;

        case "number":
          values[col.normalizedKey] =
            val !== null && val !== undefined ? String(val) : "";
          break;

        case "boolean":
          values[col.normalizedKey] = val;
          break;

        default:
          values[col.normalizedKey] = val ?? "";
          break;
      }
    } else {
      // Create mode — use defaults
      switch (col.type) {
        case "boolean":
          values[col.normalizedKey] = false;
          break;

        default:
          values[col.normalizedKey] = col.defaultValue ?? "";
          break;
      }
    }
  }

  return values;
}

/**
 * The fields whose stored value the column can't read (#1410): null in
 * `normalizedData` and carrying a validation error. A required field that is
 * simply empty also reads null with an error, so that error is excluded; an
 * enum or pattern error keeps its value and is never null here.
 */
export function unreadableFieldKeys(
  columns: ResolvedColumn[],
  normalizedData: Record<string, unknown>,
  validationErrors: EntityRecord["validationErrors"] | undefined
): Set<string> {
  const keys = new Set<string>();
  if (!validationErrors || validationErrors.length === 0) return keys;
  for (const col of columns) {
    const key = col.normalizedKey;
    if (!(key in normalizedData) || normalizedData[key] !== null) continue;
    const unreadable = validationErrors.some(
      (e) => e.field === key && e.error !== RECORD_REQUIRED_FIELD_MISSING_ERROR
    );
    if (unreadable) keys.add(key);
  }
  return keys;
}

const UNREADABLE_TYPE_NOUN: Partial<
  Record<ResolvedColumn["type"], { as: string; enter: string }>
> = {
  date: { as: "a date", enter: "Enter a date" },
  datetime: { as: "a date and time", enter: "Enter a date and time" },
  number: { as: "a number", enter: "Enter a number" },
  boolean: { as: "true or false", enter: "Tick or untick the box" },
  json: { as: "JSON", enter: "Enter JSON" },
  array: { as: "a JSON array", enter: "Enter a JSON array" },
  geometry: { as: "a GeoJSON geometry", enter: "Enter a GeoJSON geometry" },
};

/**
 * The helper text under a field whose stored value can't be read (#1410).
 * It names the column's type, never the stored text. An optional field
 * offers to clear it; once cleared, it says the value goes on Save, and that
 * a column with a default takes the default in its place (the API fills an
 * empty value from it).
 */
export function unreadableFieldHint(
  column: ResolvedColumn,
  cleared: boolean
): string {
  if (cleared) {
    return column.defaultValue != null && column.defaultValue !== ""
      ? `The stored value will be replaced with the default, ${column.defaultValue}, when you save.`
      : "The stored value will be cleared when you save.";
  }
  const noun = UNREADABLE_TYPE_NOUN[column.type] ?? {
    as: "this field's type",
    enter: "Enter a value",
  };
  const action = column.required
    ? `${noun.enter}.`
    : `${noun.enter}, or clear it.`;
  return `The stored value couldn't be read as ${noun.as}. ${action}`;
}

/**
 * Whether two serialized field values are the same value (#1408). A number
 * compares by its exact decimal (#1349), so "25.0" and "25" are equal; every
 * other type compares by its JSON.
 */
export function sameFieldValue(
  type: ResolvedColumn["type"],
  a: unknown,
  b: unknown
): boolean {
  if (type === "number" && a !== null && b !== null) {
    const x = parseDecimal(String(a));
    const y = parseDecimal(String(b));
    if (x !== null && y !== null) return compareDecimals(x, y) === 0;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}
