// Reads uploaded definitions from Garage (S3-compatible). The web UI writes them as {ScriptId}.gh or .ghx.
import { AwsClient } from "aws4fetch";

const need = (k: string) => process.env[k] || (() => { throw new Error(`missing env var ${k}`); })();
export const MAX_DEFINITION_BYTES = 100 * 1024 * 1024;

/** The definition's bytes and extension, or null if it isn't in Garage. */
export async function getDefinition(scriptId: string) {
  const s3 = new AwsClient({ accessKeyId: need("GARAGE_READ_KEY_ID"), secretAccessKey: need("GARAGE_READ_SECRET"), service: "s3", region: "garage" });
  const bucket = `${need("GARAGE_ENDPOINT").replace(/\/$/, "")}/${process.env.GARAGE_BUCKET ?? "scripts"}`;
  for (const ext of ["gh", "ghx"] as const) {
    const r = await s3.fetch(`${bucket}/${scriptId}.${ext}`);
    if (r.ok) {
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length > MAX_DEFINITION_BYTES) throw new Error(`${scriptId}.${ext} is over ${MAX_DEFINITION_BYTES} bytes`);
      return { ext, bytes };
    }
    await r.body?.cancel();
    if (r.status !== 404) throw new Error(`garage returned ${r.status} for ${scriptId}.${ext}`);
  }
  return null;
}
