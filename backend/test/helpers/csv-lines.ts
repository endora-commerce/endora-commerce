/**
 * The lines of a CSV file the application answered, without the byte order mark in front of the
 * first one (`csvDownload`) and without the empty line at the end. The mark is part of a downloaded
 * file, and left on it becomes part of the first column's name.
 *
 * For a test that reads columns by name. One that is about the mark reads the body itself, and one
 * that imports an exported file sends it as it came.
 */
export function csvLines(body: string): string[] {
  return body
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line !== '');
}
