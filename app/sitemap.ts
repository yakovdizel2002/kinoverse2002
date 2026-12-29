import type { MetadataRoute } from "next";
import { GENRES, SITE_URL, allTitles, filmUrl } from "./seoCatalog";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const items: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, lastModified: now, changeFrequency: "daily", priority: 1 },
    { url: `${SITE_URL}/movies`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/series`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/anime`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/doramas`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    ...GENRES.map(g => ({
      url: `${SITE_URL}/genre/${g.slug}`,
      lastModified: now,
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
  ];
  const seen = new Set<string>();
  for (const row of allTitles) {
    if (!row[0] || seen.has(row[0])) continue;
    seen.add(row[0]);
    items.push({
      url: `${SITE_URL}${filmUrl(row)}`,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.7,
    });
  }
  return items;
}
