import { EnvHttpProxyAgent, fetch as proxyFetch } from "undici";
const dispatcher = new EnvHttpProxyAgent();
export function remote(
  url: string,
  options: {
    method?: string;
    headers: Record<string, string>;
    body?: string;
    redirect: "error";
    signal: AbortSignal;
    cache?: "no-store";
    next?: { revalidate: number };
  },
) {
  if (!process.env.HTTPS_PROXY && !process.env.https_proxy)
    return fetch(url, options);
  return proxyFetch(url, { ...options, dispatcher });
}
