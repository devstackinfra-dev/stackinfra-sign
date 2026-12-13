import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "StackSign — Assinaturas Digitais",
  description: "Plataforma modular de assinatura eletrônica e gestão documental da StackInfra.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
