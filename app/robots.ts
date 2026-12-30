import type { MetadataRoute } from "next";

/** Search engines may list the home and privacy pages; everything else is somebody's own page. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/admin", "/account", "/trips", "/join/", "/places/", "/signin"] },
  };
}
