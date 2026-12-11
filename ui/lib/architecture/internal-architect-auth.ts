import { timingSafeEqual } from "node:crypto";

export function authorizeArchitectWorker(request: Request) {
  const expected = process.env.OSTYA_ARCHITECT_INTERNAL_TOKEN;
  const provided = request.headers.get("authorization") ?? "";
  if (!expected || expected.length < 32) return false;
  const expectedBytes = Buffer.from(`Bearer ${expected}`);
  const providedBytes = Buffer.from(provided);
  return (
    providedBytes.byteLength === expectedBytes.byteLength &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
}
