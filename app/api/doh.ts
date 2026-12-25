import dns from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";

const dohCache = new Map<string, { ip: string; expires: number }>();
const agentCache = new Map<string, Agent>();
const localCache = new Map<string, { ok: boolean; expires: number }>();

async function resolveDoh(host: string) {
  const cached = dohCache.get(host);
  if (cached && cached.expires > Date.now()) return cached.ip;
  const response = await fetch("https://dns.google/resolve?name=" + encodeURIComponent(host) + "&type=A", {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("DoH HTTP " + response.status);
  const data = (await response.json()) as { Answer?: { type?: number; data?: string }[] };
  const ip = data.Answer?.find(item => item.type === 1)?.data;
  if (!ip) throw new Error("DoH returned no address for " + host);
  dohCache.set(host, { ip, expires: Date.now() + 600000 });
  return ip;
}

function dohAgent(host: string, ip: string) {
  const key = host + "|" + ip;
  let agent = agentCache.get(key);
  if (!agent) {
    agent = new Agent({
      connect: {
        lookup: (_hostname, options, callback) => {
          if ((options as { all?: boolean })?.all) {
            (callback as unknown as (err: null, addresses: { address: string; family: number }[]) => void)(null, [
              { address: ip, family: 4 },
            ]);
            return;
          }
          callback(null, ip, 4);
        },
      },
    });
    agentCache.set(key, agent);
  }
  return agent;
}

function localLookupWorks(host: string) {
  const cached = localCache.get(host);
  if (cached && cached.expires > Date.now()) return Promise.resolve(cached.ok);
  return new Promise<boolean>(resolve => {
    const timer = setTimeout(() => {
      localCache.set(host, { ok: false, expires: Date.now() + 120000 });
      resolve(false);
    }, 2500);
    dns.lookup(host, (error, address) => {
      clearTimeout(timer);
      const ok = !error && Boolean(address);
      localCache.set(host, { ok, expires: Date.now() + 600000 });
      resolve(ok);
    });
  });
}

// Some hosts do not resolve through the system resolver. Resolve them over
// DNS-over-HTTPS and connect to the address while keeping TLS SNI intact.
export async function resilientFetch(url: string, init: RequestInit) {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return fetch(url, init);
  }
  if (/^(localhost|127\.|\[?::1)/.test(host)) return fetch(url, init);
  try {
    if (await localLookupWorks(host)) return await fetch(url, init);
  } catch {
    // fall through to DoH
  }
  const ip = await resolveDoh(host);
  return undiciFetch(url, { ...init, dispatcher: dohAgent(host, ip) } as Parameters<typeof undiciFetch>[1]);
}
