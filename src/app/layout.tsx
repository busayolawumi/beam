import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const description = "Send files straight from your browser to someone else's. Nothing is uploaded.";

export const metadata: Metadata = {
  metadataBase: new URL("https://beam.bsyo.dev"),
  title: "Beam",
  description,
  icons: {
    icon: [
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    siteName: "Beam",
    title: "Beam",
    description,
    type: "website",
    images: [
      {
        url: "/og-image.png",
        type: "image/png",
        width: 1200,
        height: 630,
        alt: "Beam: files sent straight from your browser to theirs, with nothing uploaded",
      },
    ],
  },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col font-sans">
        <main className="mx-auto flex w-full max-w-2xl min-w-0 flex-1 flex-col px-4 py-10 sm:px-6 sm:py-16">
          {children}
        </main>
      </body>
    </html>
  );
}
