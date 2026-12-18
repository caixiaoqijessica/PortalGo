import { NextResponse } from "next/server";
import { hasAdminBearer } from "@/lib/admin-auth";
import { fetchVideoContext, toExtractionDebug } from "@/lib/video-context";
import { isZhipuConfigured } from "@/lib/zhipu";
import { safeVideoUrl } from "@/lib/url-utils";

export const maxDuration = 300;

/**
 * Test caption + vision extraction only (no GLM place extraction).
 * POST { "videoUrl": "https://www.tiktok.com/..." }
 */
export async function POST(request: Request) {
  // This runs yt-dlp, ffmpeg and paid vision calls for whoever calls it, so it is never
  // public in production: it needs `Authorization: Bearer <ADMIN_TOKEN>` and otherwise
  // looks like it doesn't exist. Local development stays open.
  if (process.env.NODE_ENV === "production" && !hasAdminBearer(request)) {
    return new Response("Not found", { status: 404 });
  }

  try {
    const body = await request.json();
    const videoUrl = body?.videoUrl as string | undefined;

    if (!videoUrl || typeof videoUrl !== "string") {
      return NextResponse.json(
        { error: "videoUrl is required" },
        { status: 400 }
      );
    }

    // Same rule as /api/generate: this runs yt-dlp and fetches the link, so only supported video
    // sites are allowed even here (local development included).
    const normalizedUrl = safeVideoUrl(videoUrl);
    if (!normalizedUrl) {
      return NextResponse.json(
        { error: "videoUrl must be a TikTok, Instagram or YouTube link" },
        { status: 400 }
      );
    }
    const logs: string[] = [];

    const onProgress = (event: {
      step: string;
      message: string;
      detail?: string;
    }) => {
      const line = `[${event.step}] ${event.message}${event.detail ? ` — ${event.detail}` : ""}`;
      logs.push(line);
      if (process.env.NODE_ENV === "development") {
        console.log("[extract-debug]", line);
      }
    };

    if (!isZhipuConfigured()) {
      return NextResponse.json({
        ok: false,
        error: "ZHIPU_API_KEY is not set in .env.local",
        zhipuConfigured: false,
      });
    }

    const context = await fetchVideoContext(normalizedUrl, onProgress);
    const debug = toExtractionDebug(context);

    if (process.env.NODE_ENV === "development") {
      console.log("[extract-debug] caption:", debug.caption?.slice(0, 200));
      console.log("[extract-debug] on-screen:", debug.onScreenText?.slice(0, 500));
      console.log("[extract-debug] source length:", debug.sourceText.length);
    }

    return NextResponse.json({
      ok: true,
      zhipuConfigured: true,
      debug,
      logs,
      hints: {
        hasCaption: Boolean(debug.caption?.trim()),
        hasOnScreenText: debug.hasOnScreenText,
        onScreenTextLength: debug.onScreenText?.length ?? 0,
        sourceTextLength: debug.sourceText.length,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Debug extract failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
