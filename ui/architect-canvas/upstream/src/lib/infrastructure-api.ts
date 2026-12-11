import { cloudMode, cloudFetch } from "./cloud-client";
export async function infrastructureApi<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await (cloudMode ? cloudFetch : fetch)(path, {
      method: body === undefined ? "GET" : "POST",
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(
      cloudMode ? "The review service could not connect. Check your connection and try again." : "The local infrastructure server is unavailable. Start the project with npm run dev.",
    );
  }
  const value = await response
    .json()
    .catch(() => ({
      error: "The infrastructure server returned an unreadable response.",
    }));
  if (!response.ok)
    throw new Error(
      value.error || "The infrastructure action could not complete.",
    );
  return value as T;
}
