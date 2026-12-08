import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "GeoSentinel | IoT Geofencing",
  description:
    "Real-time ESP32 + Browser GPS geofencing dashboard backed by Supabase PostGIS and Realtime.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased bg-[#F7F5EE] text-[#1C1917] min-h-screen">
        {children}
      </body>
    </html>
  );
}
