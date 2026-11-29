import type { Metadata } from "next";

import { ExplorerHeader } from "@/components/explorer/explorer-header";
import { MobileTabBar } from "@/components/explorer/mobile-tab-bar";
import { SiteFooter } from "@/components/explorer/site-footer";

export const metadata: Metadata = {
  title: {
    default: "NIGHTSHIFT Explorer",
    template: "%s · NIGHTSHIFT",
  },
  description:
    "A clear, real-time view of the Telegraph network: who the participants are, what they do, and how to engage with them.",
};

export default function ExplorerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-night">
      <ExplorerHeader />
      {/* #main is the root layout's skip-link target; tabIndex=-1 lets the
          link hand focus to the content itself, not just the scroll position. */}
      <main id="main" tabIndex={-1} className="x-page flex-1 focus:outline-none">
        {children}
      </main>
      {/* Inside the app the page ends at its own content; the front page closes
          with a slim reference band. */}
      <SiteFooter />
      <MobileTabBar />
    </div>
  );
}
