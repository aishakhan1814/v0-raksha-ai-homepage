import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { ChatWidget } from "@/components/raksha/chat-widget";
import { LanguageProvider } from "@/context/LanguageContext";
import AuthGate from "@/components/raksha/auth-gate";
import "./globals.css";

export const metadata: Metadata = {
  title: "Raksha AI — Blood Intelligence & Care Coordination for Thalassemia Patients",
  description:
    "Raksha AI connects voluntary blood donors with Thalassemia patients across India through compatibility matching, automated scheduling, and care that never stops.",
  icons: {
    icon: [
      { url: "/icon-light-32x32.png", media: "(prefers-color-scheme: light)" },
      { url: "/icon-dark-32x32.png", media: "(prefers-color-scheme: dark)" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="font-sans antialiased bg-raksha-deep text-raksha-white">
        <LanguageProvider>
          <AuthGate>
            <main>{children}</main>
            <ChatWidget />
            <Analytics />
          </AuthGate>
        </LanguageProvider>
      </body>
    </html>
  );
}
