import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

/**
 * OPTIONAL: serve Firebase's sign-in helper pages from our own domain.
 *
 * Safari and Firefox block the third-party storage that Firebase's redirect and popup sign-in use
 * when the helper pages live on `<project>.firebaseapp.com`. Firebase's documented fix is to serve
 * `/__/auth/*` from the site's own domain and set `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` to that domain.
 * Off unless FIREBASE_AUTH_PROXY=true at build time. See docs/accounts.md before turning it on.
 */
function authProxyRewrites() {
  const project = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ?? "";
  // A project id is lower-case letters, digits and hyphens: refuse anything that could redirect the proxy elsewhere.
  if (process.env.FIREBASE_AUTH_PROXY !== "true" || !/^[a-z0-9-]{4,40}$/.test(project)) return [];
  const origin = `https://${project}.firebaseapp.com`;
  return [
    { source: "/__/auth/:path*", destination: `${origin}/__/auth/:path*` },
    { source: "/__/firebase/init.json", destination: `${origin}/__/firebase/init.json` },
  ];
}

const nextConfig: NextConfig = {
  serverExternalPackages: ["youtube-dl-exec", "@ffmpeg-installer/ffmpeg"],
  async rewrites() {
    return authProxyRewrites();
  },
};

// Compiles the background runner (workflows/).
export default withWorkflow(nextConfig);
