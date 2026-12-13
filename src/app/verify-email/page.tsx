"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";

function VerifyEmailContent() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [status, setStatus] = useState<"idle" | "ok" | "error">("idle");
  const [message, setMessage] = useState("Validando token de confirmação...");

  useEffect(() => {
    if (!token) {
      setStatus("error");
      setMessage("Token de verificação ausente na URL.");
      return;
    }
    fetch("/api/v1/auth/verify-email/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = (await res.json()) as { message?: string };
        if (res.ok) {
          setStatus("ok");
          setMessage("E-mail da conta verificado com sucesso! Você já pode aceitar convites de organização.");
        } else {
          setStatus("error");
          setMessage(data.message ?? "Não foi possível confirmar o e-mail.");
        }
      })
      .catch(() => {
        setStatus("error");
        setMessage("Erro de rede ao confirmar e-mail.");
      });
  }, [token]);

  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Confirmação de E-mail — StackSign</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className={status === "error" ? "text-red-700" : status === "ok" ? "text-emerald-700" : "text-slate-600"}>
          {message}
        </p>
        <Link
          href="/dashboard"
          className="inline-block rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800"
        >
          Ir para o Painel
        </Link>
      </CardContent>
    </Card>
  );
}

export default function VerifyEmailPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <Suspense fallback={<div className="text-sm text-slate-600">Carregando...</div>}>
        <VerifyEmailContent />
      </Suspense>
    </main>
  );
}
