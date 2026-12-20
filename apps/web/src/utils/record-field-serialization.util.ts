import { INVALID_DATE } from "@portalai/core/ui";
import type { ResolvedColumn } from "@portalai/core/contracts";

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
  return null;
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

      case "number": {
        const str = String(raw ?? "");
        if (str === "") {
          data[col.normalizedKey] = null;
        } else {
          const num = Number(str);
          if (isNaN(num)) {
            errors[col.normalizedKey] = "Must be a valid number";
            data[col.normalizedKey] = null;
          } else {
            data[col.normalizedKey] = num;
          }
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
