import Link from "next/link";
import { GENRES, SITE_URL, filmUrl, posterUrl, type SeoRow } from "./seoCatalog";

type FaqItem = { q: string; a: string };

export default function SeoLanding({
  title,
  h1,
  intro,
  canonicalPath,
  breadcrumbName,
  parentCrumb,
  items,
  faqs,
}: {
  title: string;
  h1: string;
  intro: string;
  canonicalPath: string;
  breadcrumbName: string;
  parentCrumb?: { name: string; path: string };
  items: SeoRow[];
  faqs: FaqItem[];
}) {
  const crumbs = [
    { "@type": "ListItem", position: 1, name: "Главная", item: `${SITE_URL}/` },
    ...(parentCrumb
      ? [{ "@type": "ListItem", position: 2, name: parentCrumb.name, item: `${SITE_URL}${parentCrumb.path}` }]
      : []),
    {
      "@type": "ListItem",
      position: parentCrumb ? 3 : 2,
      name: breadcrumbName,
      item: `${SITE_URL}${canonicalPath}`,
    },
  ];

  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "BreadcrumbList", itemListElement: crumbs },
      {
        "@type": "CollectionPage",
        name: title,
        url: `${SITE_URL}${canonicalPath}`,
        description: intro,
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: items.length,
          itemListElement: items.slice(0, 24).map((r, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: `${SITE_URL}${filmUrl(r)}`,
            name: r[1],
          })),
        },
      },
      ...(faqs.length
        ? [
            {
              "@type": "FAQPage",
              mainEntity: faqs.map(f => ({
                "@type": "Question",
                name: f.q,
                acceptedAnswer: { "@type": "Answer", text: f.a },
              })),
            },
          ]
        : []),
    ],
  };

  return (
    <main style={{ maxWidth: 1120, margin: "0 auto", padding: "28px 20px 64px", color: "#f4f4f8" }}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <nav aria-label="Хлебные крошки" style={{ fontSize: "0.9rem", color: "#9da5b4", marginBottom: 16 }}>
        <Link href="/" style={{ color: "#9da5b4", textDecoration: "none" }}>Главная</Link>
        {parentCrumb && (
          <>
            {" / "}
            <Link href={parentCrumb.path} style={{ color: "#9da5b4", textDecoration: "none" }}>
              {parentCrumb.name}
            </Link>
          </>
        )}
        {" / "}
        <span style={{ color: "#e6ebf4" }}>{breadcrumbName}</span>
      </nav>

      <h1 style={{ fontSize: "2rem", margin: "0 0 10px", lineHeight: 1.2 }}>{h1}</h1>
      <p style={{ color: "#c9d0dc", maxWidth: 780, margin: "0 0 22px", lineHeight: 1.6 }}>{intro}</p>

      <nav aria-label="Разделы каталога" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 26 }}>
        {[
          { href: "/movies", label: "Фильмы" },
          { href: "/series", label: "Сериалы" },
          { href: "/anime", label: "Аниме" },
          { href: "/doramas", label: "Дорамы" },
        ].map(cat => (
          <Link
            key={cat.href}
            href={cat.href}
            style={{
              padding: "7px 14px",
              borderRadius: 999,
              background: canonicalPath === cat.href ? "#e50914" : "rgba(255,255,255,0.08)",
              color: "#fff",
              textDecoration: "none",
              fontSize: "0.9rem",
              fontWeight: 600,
            }}
          >
            {cat.label}
          </Link>
        ))}
      </nav>

      <section aria-label="Список каталога">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(155px, 1fr))",
            gap: 18,
          }}
        >
          {items.map(row => {
            const img = posterUrl(row[7], "w342");
            return (
              <Link
                key={row[0]}
                href={filmUrl(row)}
                style={{ textDecoration: "none", color: "inherit", display: "block" }}
              >
                <div style={{ aspectRatio: "2 / 3", borderRadius: 12, overflow: "hidden", background: "#171722", marginBottom: 8 }}>
                  {img && (
                    <img
                      src={img}
                      alt={`${row[1]} (${row[4]}) — постер`}
                      loading="lazy"
                      decoding="async"
                      width={200}
                      height={300}
                      style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                    />
                  )}
                </div>
                <div style={{ fontWeight: 700, fontSize: "0.94rem", lineHeight: 1.3 }}>{row[1]}</div>
                <div style={{ fontSize: "0.82rem", color: "#9da5b4", marginTop: 2 }}>
                  {row[4] || "—"} {row[6] ? `· ★ ${row[6].toFixed(1)}` : ""}
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {faqs.length > 0 && (
        <section style={{ marginTop: 48, borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 28 }}>
          <h2 style={{ fontSize: "1.3rem", margin: "0 0 16px" }}>Частые вопросы</h2>
          <div style={{ display: "grid", gap: 14 }}>
            {faqs.map(f => (
              <div key={f.q} style={{ background: "rgba(255,255,255,0.04)", padding: "14px 18px", borderRadius: 12 }}>
                <h3 style={{ fontSize: "1rem", margin: "0 0 6px" }}>{f.q}</h3>
                <p style={{ margin: 0, color: "#c9d0dc", lineHeight: 1.55, fontSize: "0.94rem" }}>{f.a}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      <footer style={{ marginTop: 48, borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 24 }}>
        <h2 style={{ fontSize: "1.05rem", margin: "0 0 12px", color: "#cfd6e4" }}>Жанры на WCinema</h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {GENRES.map(g => (
            <Link
              key={g.slug}
              href={`/genre/${g.slug}`}
              style={{ color: "#9da5b4", textDecoration: "none", fontSize: "0.9rem" }}
            >
              {g.name}
            </Link>
          ))}
        </div>
      </footer>
    </main>
  );
}
