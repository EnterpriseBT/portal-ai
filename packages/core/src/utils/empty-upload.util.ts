/**
 * #1458: the refusal for an upload with no data, naming each empty file. The
 * web shows it when a zero-byte file is added, and the API's parse job sends
 * it when a file holds no sheet with rows and columns, so both say the same.
 *
 * @keep its callers, the parse job and the upload step, land in later #1458 slices
 */
export function emptyUploadMessage(fileNames: string[]): string {
  const names = fileNames.map((name) => `"${name}"`).join(", ");
  return fileNames.length === 1
    ? `${names} has no data. Add rows to it, or upload a different file.`
    : `${names} have no data. Add rows to them, or upload different files.`;
}
