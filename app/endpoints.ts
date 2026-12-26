const base =
  process.env.NEXT_PUBLIC_FUNCTIONS_URL ||
  "https://syxsczmizpmmafcbxhzu.supabase.co/functions/v1";
export const communityURL = base + "/wc-community";
export const upstream = base + "/wc-tmdb";
export const apiURL =
  process.env.NEXT_PUBLIC_STANDALONE === "1" ? upstream : "/api/catalog";
