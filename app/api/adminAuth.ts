import { remote } from "./transport";
import { communityURL } from "../endpoints";

export async function adminAllowed(request: Request): Promise<boolean> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ") || authorization.length > 520)
    return false;
  try {
    const response = await remote(communityURL, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "chat_identity" }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!response.ok) return false;
    const result = (await response.json()) as { me?: { isAdmin?: boolean } };
    return result.me?.isAdmin === true;
  } catch {
    return false;
  }
}
