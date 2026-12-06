// Checks an uploaded definition before it's stored. Pure (no Nuxt imports), so server/upload.test.ts runs it directly.
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // the same cap the API applies when copying into a sandbox

export function checkUpload(name: string | undefined, size: number): { fileName: string; ext: "gh" | "ghx" } | { error: string } {
  const fileName = (name ?? "").split(/[\\/]/).pop()!.trim();
  const ext = /\.(ghx?)$/i.exec(fileName)?.[1]?.toLowerCase() as "gh" | "ghx" | undefined;
  if (!ext) return { error: "only .gh and .ghx files can be uploaded" };
  if (fileName.length > 200) return { error: "file name is longer than 200 characters" };
  if (/[\u0000-\u001f\u007f]/.test(fileName)) return { error: "file name has control characters" };
  if (size === 0) return { error: "file is empty" };
  if (size > MAX_UPLOAD_BYTES) return { error: `file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` };
  return { fileName, ext };
}
