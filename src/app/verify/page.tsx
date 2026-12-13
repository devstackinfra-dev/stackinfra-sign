"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, Search, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

interface VerificationResponse {
  valid: boolean;
  code: string;
  envelope_status: string;
  final_pdf_sha256: string;
  completed_at: string;
}

export default function VerifyDocumentPage() {
  const [code, setCode] = useState("");
  const [result, setResult] = useState<VerificationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/verification/${encodeURIComponent(code.trim())}`);
      const data = (await res.json()) as VerificationResponse & { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Código de verificação não encontrado.");
        return;
      }
      setResult(data);
    } catch {
      setError("Erro ao consultar verificação.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-6">
      <div className="mx-auto max-w-xl pt-10">
        <div className="mb-6 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 font-semibold text-slate-900">
            <ShieldCheck className="h-5 w-5" />
            <span>StackSign</span>
          </Link>
          <Link href="/login" className="text-sm text-slate-600 hover:underline">
            Acessar Painel
          </Link>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Verificação Pública de Documento</CardTitle>
            <CardDescription>
              Consulte a integridade do hash SHA-256 de um documento concluído no StackSign. Por privacidade, nenhum dado
              pessoal ou conteúdo do documento é exposto nesta consulta.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleVerify} className="flex gap-2">
              <input
                type="text"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Ex.: STK-A1B2-C3D4-E5F6"
                className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm uppercase"
              />
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Search className="h-4 w-4" />
                {loading ? "Buscando..." : "Verificar"}
              </button>
            </form>

            {error && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
            )}

            {result && (
              <div className="space-y-2 rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
                <div className="flex items-center gap-2 font-semibold text-emerald-800">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Registro Válido Confirmado</span>
                </div>
                <p><strong>Código:</strong> <code>{result.code}</code></p>
                <p><strong>Estado do Envelope:</strong> <code>{result.envelope_status}</code></p>
                <p><strong>Concluído em (UTC):</strong> {result.completed_at}</p>
                <p className="break-all">
                  <strong>SHA-256 do PDF Final:</strong> <code className="text-xs">{result.final_pdf_sha256}</code>
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
