/** Calls the app's server. Throws an Error with a message that is fit to show. */
export async function api<T = void>(method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: unknown, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      ...(signal && { signal }),
      ...(body !== undefined && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    throw new Error("Can't reach the app's server. Check that it's still running in the terminal.");
  }
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(error ?? "Something went wrong. Try again.");
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
