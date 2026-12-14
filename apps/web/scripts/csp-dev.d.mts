// Type declaration for the dependency-free csp-dev.mjs (#1285), imported by
// vite.config.ts and its jest test.

export declare function inlineScriptHashes(html: string): string[];

export declare function isDocumentRequest(request: {
  method?: string;
  url?: string;
  accept?: string;
}): boolean;
