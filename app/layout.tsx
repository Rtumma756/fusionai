import type { Metadata } from "next";
import "bootstrap/dist/css/bootstrap.min.css";
import "./globals.css";

export const metadata: Metadata = {
  // Standing rule: every product is labelled Beta (Dec 21 audit —
  // the label was missing from title/landing/app).
  title: "FusionAI (Beta) — Free AI Chat & Document Studio",
  description:
    "Beta: compare free-tier AI models side by side, or edit documents with a preview-first, token-saving workflow.",
  applicationName: "FusionAI (Beta)",
  icons: { icon: "/favicon.svg" },
  openGraph: {
    title: "FusionAI (Beta) — Free AI Chat & Document Studio",
    description:
      "Beta: compare free-tier AI models side by side, or edit documents with a preview-first, token-saving workflow.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
