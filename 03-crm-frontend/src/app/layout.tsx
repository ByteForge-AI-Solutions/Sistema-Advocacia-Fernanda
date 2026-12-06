import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AuthProvider } from "@/components/auth-provider";
import { LogSeguro } from "@/components/log-seguro";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "CRM Jurídico · Dias e Fernandes Advocacia",
  description: "Gestão das fichas de triagem do escritório Dias e Fernandes Advocacia.",
  robots: { index: false, follow: false },
  // Monograma "dF" do logotipo oficial. O favicon.ico (16/32/48) fica em src/app/ (convenção do
  // Next, link gerado automaticamente); aqui entram o SVG, o PNG 512 e o ícone do iPhone/iPad.
  icons: {
    icon: [
      { url: "/logo-df-simbolo.svg", type: "image/svg+xml" },
      { url: "/icon.png", type: "image/png", sizes: "512x512" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="pt-BR"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-dvh flex-col bg-slate-50 font-sans text-slate-900">
        <LogSeguro />
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
