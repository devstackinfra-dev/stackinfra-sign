import Link from "next/link";
import { CheckCircle2, FileSignature, Lock, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

export default function HomePage() {
  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <ShieldCheck className="h-5 w-5 text-slate-900" />
            <span>StackSign</span>
          </div>
          <nav className="flex items-center gap-3 text-sm">
            <Link href="/verify" className="rounded-md px-3 py-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900">
              Verificar Documento
            </Link>
            <Link href="/login" className="rounded-md px-3 py-2 text-slate-700 hover:bg-slate-100">
              Entrar
            </Link>
            <Link
              href="/register"
              className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800"
            >
              Criar Organização
            </Link>
          </nav>
        </div>
      </header>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="max-w-2xl space-y-4">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700">
            <Lock className="h-3.5 w-3.5" /> Multi-tenant RLS • Cloudflare R2 Privado • Outbox Transacional
          </span>
          <h1 className="text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
            Assinatura eletrônica segura e auditável para sua operação.
          </h1>
          <p className="text-lg text-slate-600">
            Envie PDFs imutáveis, autentique signatários por OTP de uso único, consolide evidências com hash SHA-256 e
            acompanhe toda a trilha de auditoria append-only.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/dashboard"
              className="rounded-md bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
            >
              Acessar Painel
            </Link>
            <Link
              href="/verify"
              className="rounded-md border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              Verificar Autenticidade
            </Link>
          </div>
        </div>

        <div className="mt-14 grid gap-6 md:grid-cols-3">
          <Card>
            <CardHeader>
              <FileSignature className="mb-2 h-5 w-5 text-slate-800" />
              <CardTitle className="text-base">Fluxo Completo de Envelopes</CardTitle>
              <CardDescription>
                Ordem sequencial ou paralela, campos normalizados sobre PDF e consolidação com folha de evidências.
              </CardDescription>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader>
              <ShieldCheck className="mb-2 h-5 w-5 text-slate-800" />
              <CardTitle className="text-base">Isolamento Multi-Tenant Real</CardTitle>
              <CardDescription>
                PostgreSQL 16 com FORCE ROW LEVEL SECURITY, FKs compostas e auditoria encadeada por SHA-256.
              </CardDescription>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader>
              <CheckCircle2 className="mb-2 h-5 w-5 text-slate-800" />
              <CardTitle className="text-base">Transparência Jurídica</CardTitle>
              <CardDescription>
                Assinatura eletrônica simples (Lei nº 14.063/2020) com consentimento versionado e verificação pública sem PII.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>

        <Card className="mt-10 border-slate-200 bg-white">
          <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4 text-xs text-slate-500">
            <span>API Versionada: <code>/api/v1</code></span>
            <span>Healthcheck: <code>/api/v1/health</code></span>
            <span>StackInfra Sign — Protótipo MVP Integrado</span>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
