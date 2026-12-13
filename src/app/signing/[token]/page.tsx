"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, FileText, KeyRound, ShieldCheck, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

interface SigningSessionData {
  envelope: { id: string; title: string; status: string; signing_order: string; expires_at: string | null };
  signer: {
    id: string;
    name: string;
    order: number;
    status: string;
    authenticated_at: string | null;
    signed_at: string | null;
    rejected_at: string | null;
  };
  can_sign_now: boolean;
  is_expired: boolean;
  signature_classification: string;
  consent: { version: string; text: string };
  documents: Array<{ id: string; original_filename: string; size_bytes: number; sha256_hash: string | null }>;
  fields: Array<{ id: string; document_id: string; field_type: string; page_number: number }>;
}

export default function PublicSigningPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;

  const [session, setSession] = useState<SigningSessionData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [consentChecked, setConsentChecked] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [showReject, setShowReject] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/signing/${encodeURIComponent(token)}`);
      const data = (await res.json()) as SigningSessionData & { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Link de assinatura inválido ou expirado.");
        return;
      }
      setSession(data);
    } catch {
      setError("Erro ao carregar documento para assinatura.");
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void loadSession();
    void fetch(`/api/v1/signing/${encodeURIComponent(token)}/view`, { method: "POST" });
  }, [token, loadSession]);

  async function handleRequestOtp() {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch(`/api/v1/signing/${encodeURIComponent(token)}/otp`, {
        method: "POST",
        headers: { "Idempotency-Key": `otp-${crypto.randomUUID()}` },
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Erro ao solicitar código OTP.");
        return;
      }
      setInfo("Código OTP enviado para o seu e-mail. Válido por 10 minutos.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch(`/api/v1/signing/${encodeURIComponent(token)}/authenticate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: otpCode.trim() }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Código inválido ou expirado.");
        return;
      }
      setInfo("Código verificado com sucesso! Agora leia o termo de consentimento e assine.");
      await loadSession();
    } finally {
      setBusy(false);
    }
  }

  async function handleSign() {
    if (!session) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch(`/api/v1/signing/${encodeURIComponent(token)}/sign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `sign-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          consent_accepted: consentChecked,
          consent_version: session.consent.version,
        }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Não foi possível registrar a assinatura.");
        return;
      }
      setInfo("Assinatura registrada com sucesso!");
      await loadSession();
    } finally {
      setBusy(false);
    }
  }

  async function handleReject(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/signing/${encodeURIComponent(token)}/reject`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `reject-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ reason: rejectReason }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Não foi possível registrar a recusa.");
        return;
      }
      setInfo("Recusa registrada e envelope encerrado.");
      setShowReject(false);
      await loadSession();
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-2xl space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <ShieldCheck className="h-5 w-5" />
            <span>StackSign — Assinatura Eletrônica</span>
          </div>
          <span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-medium text-slate-700">
            Assinatura Eletrônica Simples
          </span>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {info && (
          <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{info}</span>
          </div>
        )}

        {!session ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-slate-600">
              {error ? "Não foi possível abrir este link de assinatura." : "Carregando documento..."}
            </CardContent>
          </Card>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle>{session.envelope.title}</CardTitle>
                <CardDescription>
                  Signatário: <strong>{session.signer.name}</strong> (Ordem #{session.signer.order}) • Estado:{" "}
                  <code>{session.signer.status}</code>
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Documentos incluídos ({session.documents.length})
                  </p>
                  {session.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 p-3 text-sm"
                    >
                      <div className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-slate-600" />
                        <div>
                          <p className="font-medium text-slate-900">{doc.original_filename}</p>
                          <p className="text-xs text-slate-500">
                            {(doc.size_bytes / 1024).toFixed(1)} KB • SHA-256: {doc.sha256_hash?.slice(0, 16)}…
                          </p>
                        </div>
                      </div>
                      <a
                        href={`/api/v1/signing/${encodeURIComponent(token)}/documents/${doc.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100"
                      >
                        Visualizar PDF
                      </a>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {session.signer.status === "signed" ? (
              <Card className="border-emerald-200 bg-emerald-50">
                <CardContent className="flex items-center gap-3 py-6 text-emerald-900">
                  <CheckCircle2 className="h-6 w-6 text-emerald-700" />
                  <div>
                    <p className="font-semibold">Documento assinado com sucesso!</p>
                    <p className="text-xs text-emerald-800">Registrado em {session.signer.signed_at}</p>
                  </div>
                </CardContent>
              </Card>
            ) : session.signer.status === "rejected" || session.envelope.status === "rejected" ? (
              <Card className="border-red-200 bg-red-50">
                <CardContent className="flex items-center gap-3 py-6 text-red-900">
                  <XCircle className="h-6 w-6 text-red-700" />
                  <p className="font-semibold">Este envelope foi recusado e encerrado.</p>
                </CardContent>
              </Card>
            ) : !session.can_sign_now ? (
              <Card>
                <CardContent className="py-6 text-sm text-slate-600">
                  {session.is_expired
                    ? "Este link de assinatura expirou."
                    : "Aguardando a vez na ordem sequencial ou envelope indisponível para assinatura."}
                </CardContent>
              </Card>
            ) : (
              <>
                {session.signer.status !== "authenticated" ? (
                  <Card>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-base">
                        <KeyRound className="h-4 w-4" />
                        Etapa 1 — Verificação por Código OTP
                      </CardTitle>
                      <CardDescription>
                        Solicite um código de 6 dígitos enviado ao seu e-mail para liberar a assinatura.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <button
                        type="button"
                        onClick={handleRequestOtp}
                        disabled={busy}
                        className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Enviar Código OTP por E-mail
                      </button>

                      <form onSubmit={handleVerifyOtp} className="flex gap-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="\d{6}"
                          maxLength={6}
                          required
                          value={otpCode}
                          onChange={(e) => setOtpCode(e.target.value)}
                          placeholder="000000"
                          className="w-40 rounded-md border border-slate-300 px-3 py-2 text-center text-base tracking-widest"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          Validar Código
                        </button>
                      </form>
                    </CardContent>
                  </Card>
                ) : (
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">Etapa 2 — Consentimento e Assinatura</CardTitle>
                      <CardDescription>Versão do termo: {session.consent.version}</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                        {session.consent.text}
                      </div>

                      <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-800">
                        <input
                          type="checkbox"
                          checked={consentChecked}
                          onChange={(e) => setConsentChecked(e.target.checked)}
                          className="mt-1"
                        />
                        <span>Li e concordo com o termo de consentimento acima e desejo assinar eletronicamente.</span>
                      </label>

                      <div className="flex flex-wrap gap-3">
                        <button
                          type="button"
                          onClick={handleSign}
                          disabled={busy || !consentChecked}
                          className="rounded-md bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          Confirmar Assinatura
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowReject((v) => !v)}
                          disabled={busy}
                          className="rounded-md border border-red-300 bg-white px-4 py-2.5 text-sm font-medium text-red-700 hover:bg-red-50"
                        >
                          Recusar Assinatura
                        </button>
                      </div>

                      {showReject && (
                        <form onSubmit={handleReject} className="space-y-2 border-t border-slate-200 pt-4">
                          <label className="text-xs font-medium text-slate-700">Motivo da recusa</label>
                          <textarea
                            required
                            rows={2}
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            className="w-full rounded-md border border-slate-300 p-2 text-sm"
                            placeholder="Descreva o motivo..."
                          />
                          <button
                            type="submit"
                            disabled={busy}
                            className="rounded-md bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700"
                          >
                            Confirmar Recusa
                          </button>
                        </form>
                      )}
                    </CardContent>
                  </Card>
                )}
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
