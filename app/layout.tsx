import type { Metadata } from "next";
import { Outfit } from "next/font/google";
import { AccountMenu } from "@/components/auth/AccountMenu";
import { DemoBanner } from "@/components/DemoBanner";
import { FloatingDecor } from "@/components/FloatingDecor";
import { GoogleAnalytics } from "@/components/GoogleAnalytics";
import "./globals.css";

const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "PortalGo — Turn travel videos into Google Maps lists",
  description:
    "Paste a TikTok, Instagram Reel, or YouTube Shorts link. PortalGo finds the places, enriches them with photos and hours, and helps you save them to Google Maps.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${outfit.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col portal-gradient">
        <GoogleAnalytics />
        <DemoBanner />
        <AccountMenu />
        <FloatingDecor />
        {children}
      </body>
    </html>
  );
}
