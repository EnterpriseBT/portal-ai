// Imported first by main.tsx, before any schema can parse (#1285).
//
// Zod v4 probes for eval support with a caught `new Function("")` when it
// first compiles an object schema. The app's Content-Security-Policy refuses
// eval, so that probe raised a script-src violation, and a report, on every
// page load while nothing broke. `jitless` skips the probe and the JIT path
// (Zod parses the same, without compiled fast paths).
import { z } from "zod";

z.config({ jitless: true });
