import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["youtube-dl-exec", "@ffmpeg-installer/ffmpeg"],
};

export default nextConfig;
