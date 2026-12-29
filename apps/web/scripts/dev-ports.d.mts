// Type declaration for the dependency-free dev-ports.mjs (#1237), imported by
// vite.config.ts and its jest test.

export declare function devPorts(env: Record<string, string | undefined>): {
  webPort: number;
  apiTarget: string;
};
