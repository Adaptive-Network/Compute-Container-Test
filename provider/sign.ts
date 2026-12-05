import { createHmac, timingSafeEqual } from "node:crypto";

export const sign = (key: string, id: string, exp: number) => createHmac("sha256", key).update(`${id}.${exp}`).digest("hex");

/** True when `sig` is a valid, unexpired signature for this script id. */
export function verify(key: string, id: string, exp: string | undefined, sig: string | undefined, nowSec = Date.now() / 1000) {
  if (!exp || !sig || !/^\d+$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Number(exp) < nowSec) return false;
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(sign(key, id, Number(exp)), "hex"));
}
