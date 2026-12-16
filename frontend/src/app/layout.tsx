import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Nav } from "@/components/Nav";
import { Providers } from "./providers";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "FinCore (test mode)",
  description: "Simulated digital wallet and ledger. No real money.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col bg-gray-50 text-gray-900">
        <Providers>
          <div role="note" className="bg-amber-100 px-4 py-1 text-center text-xs font-medium text-amber-900">
            SIMULATED - TEST MODE. Balances and payments are not real money.
          </div>
          <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-white px-4 py-3">
            <span className="text-lg font-semibold">FinCore</span>
            <Nav />
          </header>
          <main className="mx-auto w-full max-w-4xl flex-1 p-4">{children}</main>
        </Providers>
      </body>
    </html>
  );
}