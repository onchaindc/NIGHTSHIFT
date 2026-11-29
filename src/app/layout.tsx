import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import "./globals.css";
import { AppPrivyProvider } from "@/components/privy-provider";

import { SITE_DESCRIPTION, SITE_URL } from "@/lib/site";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

/** Editorial display voice for heroes and page statements. */
const instrumentSerif = Instrument_Serif({
  variable: "--font-instrument",
  weight: "400",
  style: ["normal", "italic"],
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "NIGHTSHIFT — see who answers, know what it costs",
    template: "%s · NIGHTSHIFT",
  },
  description: SITE_DESCRIPTION,
  applicationName: "NIGHTSHIFT",
  openGraph: {
    type: "website",
    siteName: "NIGHTSHIFT",
    title: "See who answers. Know what it costs.",
    description: SITE_DESCRIPTION,
    url: "/",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "See who answers. Know what it costs.",
    description: SITE_DESCRIPTION,
  },
  // iOS home-screen installs: iOS still reads these meta tags (not the web
  // manifest) to decide whether Add to Home Screen opens standalone. The
  // black-translucent status bar keeps the paper/night surfaces flowing under
  // the system chrome instead of a hard white strip.
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "NIGHTSHIFT",
  },
};

// The browser's own chrome (status bar, tab strip on iOS/Android) follows the
// active theme instead of flashing the platform default over the paper/night
// surfaces. interactiveWidget resizes the viewport when the on-screen
// keyboard opens, so the terminal's compose box and the fixed tab bar rise
// above the keyboard instead of being covered by it.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f6f2" },
    { media: "(prefers-color-scheme: dark)", color: "#14120f" },
  ],
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} ${instrumentSerif.variable} h-full antialiased`}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("nightshift-theme");var d=t==="dark"||(!t&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);}catch(e){}`,
          }}
        />
      </head>
      <body className="min-h-full">
        {/* Keyboard users land here first and can jump straight past the chrome
            into the page's <main id="main">. Invisible until focused. */}
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[100] focus:rounded-lg focus:border focus:border-teal focus:bg-panel focus:px-3 focus:py-2 focus:text-[12.5px] focus:font-medium focus:text-ink"
        >
          Skip to content
        </a>
        <AppPrivyProvider appId={process.env.PRIVY_APP_ID}>{children}</AppPrivyProvider>
      </body>
    </html>
  );
}
