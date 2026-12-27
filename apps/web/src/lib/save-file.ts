/** Hands a file the app fetched to the browser to save, under the name given. */
export function saveFile(blob: globalThis.Blob, fileName: string): void {
  const url = globalThis.URL.createObjectURL(blob);
  const link = globalThis.document.createElement('a');
  link.href = url;
  link.download = fileName;
  globalThis.document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => globalThis.URL.revokeObjectURL(url), 10_000);
}
