// Writes uploads to Garage (S3-compatible) with the `ui` key. The API reads them back with its read-only key.
import { AwsClient } from "aws4fetch";

let client: AwsClient | undefined;

export async function putScript(key: string, body: Uint8Array) {
  const { garageEndpoint, garageBucket, garageKeyId, garageSecret } = useRuntimeConfig();
  if (!garageKeyId || !garageSecret) throw createError({ statusCode: 500, statusMessage: "GARAGE_UI_KEY_ID / GARAGE_UI_SECRET are not set" });
  client ??= new AwsClient({ accessKeyId: garageKeyId, secretAccessKey: garageSecret, service: "s3", region: "garage" });
  const res = await client.fetch(`${garageEndpoint.replace(/\/$/, "")}/${garageBucket}/${key}`, {
    method: "PUT",
    body,
    headers: { "content-type": "application/octet-stream" },
  });
  if (!res.ok) throw createError({ statusCode: 502, statusMessage: `Garage returned ${res.status}: ${(await res.text()).slice(0, 300)}` });
}
