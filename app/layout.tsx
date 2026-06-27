import type { Metadata } from "next";
import { Outfit } from "next/font/google";
import { FloatingDecor } from "@/components/FloatingDecor";
import "./globals.css";

const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "PortalGo — Turn travel videos into itineraries",
  description:
    "Paste a TikTok, Instagram Reel, or YouTube Shorts link. PortalGo finds the places, builds the route, and helps you open it in Google Maps.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${outfit.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col portal-gradient">
        <FloatingDecor />
        {children}
      </body>
    </html>
  );
}
