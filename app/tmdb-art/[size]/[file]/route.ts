import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";

const maxCachedBytes = 512 * 1024;
const cacheDir = "/var/cache/wcinema-artwork";
const cacheLifetime = 30 * 24 * 60 * 60 * 1000;

function image(body: BodyInit | null, type: string, cache: string) {
  return new Response(body, {
    headers: {
      "Content-Type": type,
      "Cache-Control": cache === "STALE" ? "public, max-age=300" : "public, max-age=2592000, stale-while-revalidate=604800",
      "X-Artwork-Cache": cache,
    },
  });
}

const allowedSizes = new Set(["w185", "w300", "w342", "w500", "w780", "w1280"]);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ size: string; file: string }> },
) {
  const { size, file } = await params;
  if (!allowedSizes.has(size) || !/^[a-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i.test(file)) {
    return new Response(null, { status: 404 });
  }

  const key = size + "/" + file;
  // Three hex digits give 4096 slots, at most about 2 GiB of cached images.
  const slot = cacheDir + "/" + createHash("sha256").update(key).digest("hex").slice(0, 3);
  const cached = await readFile(slot).catch(() => null);
  let stale: { bytes: Uint8Array<ArrayBuffer>; type: string } | undefined;
  if (cached) {
    const boundary = cached.indexOf(10);
    if (boundary > 0) {
      const [savedKey, type, expires] = cached.subarray(0, boundary).toString().split(" ");
      if (savedKey === key && type?.startsWith("image/") && boundary + 1 < cached.length) {
        const bytes = new Uint8Array(cached.subarray(boundary + 1));
        if (Number(expires) > Date.now()) return image(bytes, type, "HIT");
        stale = { bytes, type };
      }
    }
  }

  const unavailable = (status: number) => stale
    ? image(stale.bytes, stale.type, "STALE")
    : new Response(null, { status, headers: { "Cache-Control": "no-store" } });

  try {
    const upstream = await fetch(`https://image.tmdb.org/t/p/${size}/${file}`, {
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    });
    if (!upstream.ok) {
      return unavailable(upstream.status === 404 ? 404 : 502);
    }
    const type = upstream.headers.get("content-type");
    if (!type?.startsWith("image/")) return unavailable(502);
    const length = Number(upstream.headers.get("content-length"));
    if (!length || length > maxCachedBytes) return image(upstream.body, type, "BYPASS");

    const bytes = await upstream.arrayBuffer();
    if (bytes.byteLength <= maxCachedBytes) {
      const temp = slot + "." + randomUUID();
      try {
        const header = Buffer.from(key + " " + type.split(";")[0] + " " + (Date.now() + cacheLifetime) + "\n");
        await writeFile(temp, Buffer.concat([header, Buffer.from(bytes)]));
        await rename(temp, slot);
      } catch {
        await unlink(temp).catch(() => {});
      }
    }
    return image(bytes, type, "MISS");
  } catch {
    return unavailable(502);
  }
}
