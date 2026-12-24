// story 5228 — the reading side (chat · documents screen) only needs this helper; it lives apart from the editor's file block so that reading a document never loads the editor's library.
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
