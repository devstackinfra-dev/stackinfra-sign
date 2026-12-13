"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  Building2,
  Download,
  FileSignature,
  FileText,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  Webhook,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

interface Identity {
  user: { id: string; name: string; email: string };
  tenant: { id: string; name: string; slug: string; role: string };
}

interface TenantOption {
  id: string;
  name: string;
  slug: string;
  role: string;
}

interface DocumentItem {
  id: string;
  originalFilename?: string;
  original_filename?: string;
  status: string;
  sizeBytes?: number;
  size_bytes?: number;
  envelopeId?: string | null;
  envelope_id?: string | null;
}

interface EnvelopeSummary {
  id: string;
  title: string;
  status: string;
  signing_order: string;
  created_at: string;
}

interface EnvelopeDetail extends EnvelopeSummary {
  verification_code?: string | null;
  documents: Array<{ id: string; original_filename: string; status: string }>;
  signers: Array<{ id: string; name: string; email: string; order: number; status: string }>;
  fields: Array<{
    id: string;
    document_id: string;
    signer_id: string;
    field_type: string;
    page_number: number;
    position_x: number;
    position_y: number;
    width: number;
    height: number;
  }>;
  artifacts: Array<{ id: string; artifact_type: string; sha256_hash: string; size_bytes: number }>;
}

interface AuditItem {
  id: string;
  event_type: string;
  occurred_at: string;
  actor_type: string;
  event_hash: string;
}

interface MemberItem {
  id: string;
  name?: string;
  email?: string;
  role: string;
  status: string;
}

interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix?: string;
  key_prefix?: string;
  scopes: string[];
  revokedAt?: string | null;
}

interface WebhookItem {
  id: string;
  url: string;
  events: string[];
  status: string;
}

type TabKey = "envelopes" | "documents" | "org";

export default function DashboardPage() {
  const router = useRouter();
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [tab, setTab] = useState<TabKey>("envelopes");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Envelopes state
  const [envelopesList, setEnvelopesList] = useState<EnvelopeSummary[]>([]);
  const [selectedEnv, setSelectedEnv] = useState<EnvelopeDetail | null>(null);
  const [selectedAudit, setSelectedAudit] = useState<AuditItem[]>([]);
  const [newEnvTitle, setNewEnvTitle] = useState("");
  const [newEnvOrder, setNewEnvOrder] = useState<"sequential" | "parallel">("sequential");
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [attachDocId, setAttachDocId] = useState("");
  const [fieldDocId, setFieldDocId] = useState("");
  const [fieldSignerId, setFieldSignerId] = useState("");

  // Documents state
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [uploading, setUploading] = useState(false);

  // Org state
  const [members, setMembers] = useState<MemberItem[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [newKeyName, setNewKeyName] = useState("");
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [newWebhookUrl, setNewWebhookUrl] = useState("");
  const [devEmails, setDevEmails] = useState<Array<{ id: string; to: string; template: string; subject: string; text: string; sentAt: string }>>([]);
  const [devModeAvailable, setDevModeAvailable] = useState(false);

  const loadAll = useCallback(async () => {
    const meRes = await fetch("/api/v1/auth/me");
    if (meRes.status === 401) {
      router.push("/login");
      return;
    }
    const meData = (await meRes.json()) as Identity;
    setIdentity(meData);

    const [tRes, eRes, dRes] = await Promise.all([
      fetch("/api/v1/tenants"),
      fetch("/api/v1/envelopes"),
      fetch("/api/v1/documents"),
    ]);

    if (tRes.ok) {
      const td = (await tRes.json()) as { tenants?: TenantOption[]; items?: TenantOption[] };
      setTenants(td.tenants ?? td.items ?? []);
    }
    if (eRes.ok) {
      const ed = (await eRes.json()) as { items?: EnvelopeSummary[] };
      setEnvelopesList(ed.items ?? []);
    }
    if (dRes.ok) {
      const dd = (await dRes.json()) as { documents?: DocumentItem[]; items?: DocumentItem[] };
      setDocs(dd.documents ?? dd.items ?? []);
    }

    if (meData.tenant.role === "owner" || meData.tenant.role === "admin") {
      const [mRes, kRes, wRes] = await Promise.all([
        fetch("/api/v1/members"),
        fetch("/api/v1/api-keys"),
        fetch("/api/v1/webhooks"),
      ]);
      if (mRes.ok) {
        const md = (await mRes.json()) as { members?: MemberItem[]; items?: MemberItem[] };
        setMembers(md.members ?? md.items ?? []);
      }
      if (kRes.ok) {
        const kd = (await kRes.json()) as { apiKeys?: ApiKeyItem[]; items?: ApiKeyItem[] };
        setApiKeys(kd.apiKeys ?? kd.items ?? []);
      }
      if (wRes.ok) {
        const wd = (await wRes.json()) as { items?: WebhookItem[] };
        setWebhooks(wd.items ?? []);
      }
    }

    const devMailRes = await fetch("/api/v1/dev/emails");
    if (devMailRes.ok) {
      setDevModeAvailable(true);
      const dm = (await devMailRes.json()) as {
        items?: Array<{ id: string; to: string; template: string; subject: string; text: string; sentAt: string }>;
      };
      setDevEmails(dm.items ?? []);
    }
  }, [router]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function openEnvelope(id: string) {
    setError(null);
    const [dRes, aRes] = await Promise.all([
      fetch(`/api/v1/envelopes/${id}`),
      fetch(`/api/v1/envelopes/${id}/audit`),
    ]);
    if (dRes.ok) {
      const detail = (await dRes.json()) as EnvelopeDetail;
      setSelectedEnv(detail);
      setFieldDocId(detail.documents[0]?.id ?? "");
      setFieldSignerId(detail.signers[0]?.id ?? "");
    }
    if (aRes.ok) {
      const ad = (await aRes.json()) as { events?: AuditItem[] };
      setSelectedAudit(ad.events ?? []);
    }
  }

  async function handleLogout() {
    await fetch("/api/v1/auth/logout", { method: "POST" });
    router.push("/login");
  }

  async function handleSwitchTenant(tenantId: string) {
    const res = await fetch("/api/v1/tenants/switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId }),
    });
    if (res.ok) {
      setSelectedEnv(null);
      await loadAll();
    }
  }

  async function handleCreateEnvelope(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/v1/envelopes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `env-create-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ title: newEnvTitle, signing_order: newEnvOrder }),
    });
    const data = (await res.json()) as { id?: string; message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao criar envelope.");
      return;
    }
    setNewEnvTitle("");
    setNotice("Envelope criado em rascunho.");
    await loadAll();
    if (data.id) await openEnvelope(data.id);
  }

  async function handleUploadPdf(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/v1/documents", {
        method: "POST",
        headers: { "Idempotency-Key": `doc-up-${crypto.randomUUID()}` },
        body: form,
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Falha no upload do PDF.");
        return;
      }
      setNotice("PDF enviado e validado com sucesso.");
      await loadAll();
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  async function handleAttachDoc() {
    if (!selectedEnv || !attachDocId) return;
    setError(null);
    const res = await fetch(`/api/v1/envelopes/${selectedEnv.id}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document_id: attachDocId }),
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao associar documento.");
      return;
    }
    setAttachDocId("");
    await openEnvelope(selectedEnv.id);
    await loadAll();
  }

  async function handleAddSigner(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEnv) return;
    setError(null);
    const res = await fetch(`/api/v1/envelopes/${selectedEnv.id}/signers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: signerName, email: signerEmail, auth_method: "email_otp" }),
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao adicionar signatário.");
      return;
    }
    setSignerName("");
    setSignerEmail("");
    await openEnvelope(selectedEnv.id);
  }

  async function handleCanvasPlaceField(e: React.MouseEvent<HTMLDivElement>) {
    if (!selectedEnv || selectedEnv.status !== "draft" || !fieldDocId || !fieldSignerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = Math.max(0, Math.min(0.7, (e.clientX - rect.left) / rect.width));
    const clickY = Math.max(0, Math.min(0.9, (e.clientY - rect.top) / rect.height));
    const res = await fetch(`/api/v1/envelopes/${selectedEnv.id}/fields`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        document_id: fieldDocId,
        signer_id: fieldSignerId,
        field_type: "signature",
        page_number: 1,
        position_x: Number(clickX.toFixed(4)),
        position_y: Number(clickY.toFixed(4)),
        width: 0.28,
        height: 0.08,
        required: true,
      }),
    });
    if (res.ok) {
      await openEnvelope(selectedEnv.id);
    }
  }

  async function handleSendEnvelope() {
    if (!selectedEnv) return;
    setError(null);
    const res = await fetch(`/api/v1/envelopes/${selectedEnv.id}/send`, {
      method: "POST",
      headers: { "Idempotency-Key": `env-send-${crypto.randomUUID()}` },
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao enviar envelope.");
      return;
    }
    setNotice("Envelope enviado! Convites enfileirados na Outbox.");
    await loadAll();
    await openEnvelope(selectedEnv.id);
  }

  async function handleCancelEnvelope() {
    if (!selectedEnv) return;
    setError(null);
    const res = await fetch(`/api/v1/envelopes/${selectedEnv.id}/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `env-cancel-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({ reason: "Cancelado pelo painel" }),
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao cancelar envelope.");
      return;
    }
    setNotice("Envelope cancelado.");
    await loadAll();
    await openEnvelope(selectedEnv.id);
  }

  async function handleDownloadFinal() {
    if (!selectedEnv) return;
    const res = await fetch(`/api/v1/envelopes/${selectedEnv.id}/download`);
    const data = (await res.json()) as { download_url?: string; message?: string };
    if (!res.ok || !data.download_url) {
      setError(data.message ?? "Download indisponível.");
      return;
    }
    window.open(data.download_url, "_blank", "noopener,noreferrer");
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch("/api/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newKeyName,
        scopes: ["envelopes:read", "envelopes:write", "documents:read", "documents:write"],
      }),
    });
    const data = (await res.json()) as { secret?: string; rawKey?: string; message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao criar API Key.");
      return;
    }
    setRevealedSecret(data.secret ?? data.rawKey ?? null);
    setNewKeyName("");
    await loadAll();
  }

  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch("/api/v1/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: newWebhookUrl,
        events: ["envelope.sent", "signer.signed", "envelope.completed"],
      }),
    });
    const data = (await res.json()) as { signing_secret?: string; message?: string };
    if (!res.ok) {
      setError(data.message ?? "Erro ao cadastrar webhook.");
      return;
    }
    if (data.signing_secret) {
      setRevealedSecret(data.signing_secret);
    }
    setNewWebhookUrl("");
    await loadAll();
  }

  if (!identity) {
    return <main className="flex min-h-screen items-center justify-center text-sm text-slate-600">Carregando painel...</main>;
  }

  const availableDocs = docs.filter((d) => d.status === "available" && !(d.envelopeId ?? d.envelope_id));

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-3">
          <div className="flex items-center gap-3">
            <Link href="/" className="flex items-center gap-2 font-semibold">
              <ShieldCheck className="h-5 w-5" />
              <span>StackSign</span>
            </Link>
            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
              {identity.tenant.name} ({identity.tenant.role})
            </span>
          </div>

          <div className="flex items-center gap-3 text-sm">
            {tenants.length > 1 && (
              <select
                value={identity.tenant.id}
                onChange={(e) => handleSwitchTenant(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.role})
                  </option>
                ))}
              </select>
            )}
            <span className="text-xs text-slate-600">{identity.user.email}</span>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" /> Sair
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setTab("envelopes")}
            className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium ${
              tab === "envelopes" ? "bg-slate-900 text-white" : "bg-white text-slate-700 border border-slate-200"
            }`}
          >
            <FileSignature className="h-4 w-4" /> Envelopes ({envelopesList.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("documents")}
            className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium ${
              tab === "documents" ? "bg-slate-900 text-white" : "bg-white text-slate-700 border border-slate-200"
            }`}
          >
            <FileText className="h-4 w-4" /> Documentos ({docs.length})
          </button>
          {(identity.tenant.role === "owner" || identity.tenant.role === "admin") && (
            <button
              type="button"
              onClick={() => setTab("org")}
              className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium ${
                tab === "org" ? "bg-slate-900 text-white" : "bg-white text-slate-700 border border-slate-200"
              }`}
            >
              <Building2 className="h-4 w-4" /> Organização, API Keys e Webhooks
            </button>
          )}
        </div>

        {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
        {notice && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>
        )}
        {revealedSecret && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            <strong>Segredo exibido apenas uma vez — copie agora:</strong>{" "}
            <code className="break-all font-mono">{revealedSecret}</code>
          </div>
        )}

        {tab === "envelopes" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Novo Envelope</CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleCreateEnvelope} className="space-y-3">
                    <input
                      type="text"
                      required
                      value={newEnvTitle}
                      onChange={(e) => setNewEnvTitle(e.target.value)}
                      placeholder="Título do contrato ou documento"
                      className="w-full rounded border border-slate-300 px-3 py-2 text-sm"
                    />
                    <div className="flex gap-2">
                      <select
                        value={newEnvOrder}
                        onChange={(e) => setNewEnvOrder(e.target.value as "sequential" | "parallel")}
                        className="rounded border border-slate-300 px-2 py-2 text-sm"
                      >
                        <option value="sequential">Sequencial</option>
                        <option value="parallel">Paralelo</option>
                      </select>
                      <button
                        type="submit"
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"
                      >
                        <Plus className="h-4 w-4" /> Criar Rascunho
                      </button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Seus Envelopes</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {envelopesList.length === 0 ? (
                    <p className="text-sm text-slate-500">Nenhum envelope criado ainda.</p>
                  ) : (
                    envelopesList.map((env) => (
                      <button
                        key={env.id}
                        type="button"
                        onClick={() => openEnvelope(env.id)}
                        className={`flex w-full items-center justify-between rounded border p-3 text-left text-sm ${
                          selectedEnv?.id === env.id
                            ? "border-slate-900 bg-slate-100"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div>
                          <p className="font-medium">{env.title}</p>
                          <p className="text-xs text-slate-500">{env.signing_order}</p>
                        </div>
                        <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-medium">{env.status}</span>
                      </button>
                    ))
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="space-y-4 lg:col-span-7">
              {!selectedEnv ? (
                <Card>
                  <CardContent className="py-12 text-center text-sm text-slate-500">
                    Selecione um envelope à esquerda para editar rascunho, posicionar campos, enviar ou auditar.
                  </CardContent>
                </Card>
              ) : (
                <Card>
                  <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <CardTitle>{selectedEnv.title}</CardTitle>
                        <CardDescription>
                          ID: <code>{selectedEnv.id}</code> • Status: <strong>{selectedEnv.status}</strong>
                          {selectedEnv.verification_code && (
                            <>
                              {" "}• Código de verificação:{" "}
                              <Link href="/verify" className="font-mono font-semibold text-emerald-700 underline">
                                {selectedEnv.verification_code}
                              </Link>
                            </>
                          )}
                        </CardDescription>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {selectedEnv.status === "draft" && (
                          <button
                            type="button"
                            onClick={handleSendEnvelope}
                            className="inline-flex items-center gap-1 rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
                          >
                            <Send className="h-3.5 w-3.5" /> Enviar Envelope
                          </button>
                        )}
                        {selectedEnv.status === "completed" && (
                          <button
                            type="button"
                            onClick={handleDownloadFinal}
                            className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
                          >
                            <Download className="h-3.5 w-3.5" /> Baixar PDF Final
                          </button>
                        )}
                        {selectedEnv.status === "finalizing" && (
                          <button
                            type="button"
                            onClick={async () => {
                              await fetch(`/api/v1/envelopes/${selectedEnv.id}/finalize/retry`, {
                                method: "POST",
                                headers: { "Idempotency-Key": `fin-${crypto.randomUUID()}` },
                              });
                              setNotice("Reprocessamento de finalização enfileirado.");
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 px-3 py-1.5 text-xs"
                          >
                            <RefreshCw className="h-3.5 w-3.5" /> Reprocessar Finalização
                          </button>
                        )}
                        {(identity.tenant.role === "owner" || identity.tenant.role === "admin") &&
                          ["draft", "pending", "partially_signed"].includes(selectedEnv.status) && (
                            <button
                              type="button"
                              onClick={handleCancelEnvelope}
                              className="inline-flex items-center gap-1 rounded border border-red-300 px-3 py-1.5 text-xs text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Cancelar
                            </button>
                          )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-6 text-sm">
                    {/* Documentos do envelope */}
                    <div className="space-y-2">
                      <h3 className="font-semibold">Documentos ({selectedEnv.documents.length})</h3>
                      {selectedEnv.documents.map((d) => (
                        <div key={d.id} className="flex items-center justify-between rounded border border-slate-200 p-2 text-xs">
                          <span>{d.original_filename}</span>
                          <code>{d.status}</code>
                        </div>
                      ))}
                      {selectedEnv.status === "draft" && (
                        <div className="flex gap-2">
                          <select
                            value={attachDocId}
                            onChange={(e) => setAttachDocId(e.target.value)}
                            className="flex-1 rounded border border-slate-300 px-2 py-1.5 text-xs"
                          >
                            <option value="">Selecione um PDF available...</option>
                            {availableDocs.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.originalFilename ?? d.original_filename}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={handleAttachDoc}
                            className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white"
                          >
                            Anexar
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Signatários */}
                    <div className="space-y-2">
                      <h3 className="font-semibold">Signatários ({selectedEnv.signers.length})</h3>
                      {selectedEnv.signers.map((s) => (
                        <div key={s.id} className="flex items-center justify-between rounded border border-slate-200 p-2 text-xs">
                          <span>
                            #{s.order} <strong>{s.name}</strong> ({s.email})
                          </span>
                          <span className="rounded bg-slate-100 px-2 py-0.5">{s.status}</span>
                        </div>
                      ))}
                      {selectedEnv.status === "draft" && (
                        <form onSubmit={handleAddSigner} className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            required
                            value={signerName}
                            onChange={(e) => setSignerName(e.target.value)}
                            placeholder="Nome do signatário"
                            className="flex-1 rounded border border-slate-300 px-2 py-1.5 text-xs"
                          />
                          <input
                            type="email"
                            required
                            value={signerEmail}
                            onChange={(e) => setSignerEmail(e.target.value)}
                            placeholder="email@exemplo.com"
                            className="flex-1 rounded border border-slate-300 px-2 py-1.5 text-xs"
                          />
                          <button type="submit" className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white">
                            Adicionar
                          </button>
                        </form>
                      )}
                    </div>

                    {/* Posicionamento Visual de Campos (Coordenadas normalizadas 0..1) */}
                    {selectedEnv.status === "draft" &&
                      selectedEnv.documents.length > 0 &&
                      selectedEnv.signers.length > 0 && (
                        <div className="space-y-2">
                          <h3 className="font-semibold">
                            Posicionamento de Campos (clique na página A4 abaixo para posicionar)
                          </h3>
                          <div className="flex gap-2 text-xs">
                            <select
                              value={fieldDocId}
                              onChange={(e) => setFieldDocId(e.target.value)}
                              className="rounded border border-slate-300 px-2 py-1"
                            >
                              {selectedEnv.documents.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.original_filename}
                                </option>
                              ))}
                            </select>
                            <select
                              value={fieldSignerId}
                              onChange={(e) => setFieldSignerId(e.target.value)}
                              className="rounded border border-slate-300 px-2 py-1"
                            >
                              {selectedEnv.signers.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div
                            onClick={handleCanvasPlaceField}
                            className="relative h-64 w-48 cursor-crosshair rounded border-2 border-dashed border-slate-300 bg-white shadow-inner"
                            title="Clique para adicionar campo de assinatura (0..1)"
                          >
                            {selectedEnv.fields.map((f) => (
                              <div
                                key={f.id}
                                style={{
                                  left: `${f.position_x * 100}%`,
                                  top: `${f.position_y * 100}%`,
                                  width: `${f.width * 100}%`,
                                  height: `${f.height * 100}%`,
                                }}
                                className="absolute flex items-center justify-center rounded border border-slate-900 bg-slate-900/10 text-[9px] font-semibold text-slate-900"
                              >
                                Assinatura
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {/* Trilha de Auditoria */}
                    <div className="space-y-2">
                      <h3 className="font-semibold">Trilha de Auditoria ({selectedAudit.length})</h3>
                      <div className="max-h-48 space-y-1 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-2 text-xs">
                        {selectedAudit.map((ev) => (
                          <div key={ev.id} className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1 last:border-0">
                            <span>
                              <code>{ev.event_type}</code> ({ev.actor_type})
                            </span>
                            <span className="text-slate-500">{ev.occurred_at.slice(0, 19)}Z</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        )}

        {tab === "documents" && (
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Biblioteca de Documentos (PDF)</CardTitle>
                  <CardDescription>Original imutável armazenado em bucket privado com SHA-256.</CardDescription>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
                  <Upload className="h-4 w-4" />
                  <span>{uploading ? "Enviando..." : "Enviar PDF"}</span>
                  <input type="file" accept="application/pdf" onChange={handleUploadPdf} className="hidden" />
                </label>
              </div>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {docs.length === 0 ? (
                <p className="text-slate-500">Nenhum documento enviado ainda.</p>
              ) : (
                docs.map((d) => (
                  <div key={d.id} className="flex items-center justify-between rounded border border-slate-200 p-3">
                    <div>
                      <p className="font-medium">{d.originalFilename ?? d.original_filename}</p>
                      <p className="text-xs text-slate-500">
                        Status: <code>{d.status}</code> • {((d.sizeBytes ?? d.size_bytes ?? 0) / 1024).toFixed(1)} KB
                      </p>
                    </div>
                    {d.status === "available" && (
                      <button
                        type="button"
                        onClick={async () => {
                          const r = await fetch(`/api/v1/documents/${d.id}/download`);
                          const j = (await r.json()) as { downloadUrl?: string; download_url?: string };
                          const url = j.downloadUrl ?? j.download_url;
                          if (url) window.open(url, "_blank", "noopener,noreferrer");
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-50"
                      >
                        <Download className="h-3.5 w-3.5" /> Baixar
                      </button>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        )}

        {tab === "org" && (
          <div className="grid gap-6 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4" /> Membros ({members.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {members.map((m) => (
                  <div key={m.id} className="flex justify-between rounded border border-slate-200 p-2">
                    <span>{m.name ?? m.email ?? m.id}</span>
                    <code>{m.role}</code>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <KeyRound className="h-4 w-4" /> API Keys ({apiKeys.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <form onSubmit={handleCreateApiKey} className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder="Nome da chave"
                    className="flex-1 rounded border border-slate-300 px-2 py-1"
                  />
                  <button type="submit" className="rounded bg-slate-900 px-2.5 py-1 text-white">
                    Criar
                  </button>
                </form>
                {apiKeys.map((k) => (
                  <div key={k.id} className="flex justify-between rounded border border-slate-200 p-2">
                    <span>{k.name}</span>
                    <code>{k.keyPrefix ?? k.key_prefix}</code>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Webhook className="h-4 w-4" /> Webhooks ({webhooks.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <form onSubmit={handleCreateWebhook} className="flex gap-2">
                  <input
                    type="url"
                    required
                    value={newWebhookUrl}
                    onChange={(e) => setNewWebhookUrl(e.target.value)}
                    placeholder="https://seu-dominio.com/webhook"
                    className="flex-1 rounded border border-slate-300 px-2 py-1"
                  />
                  <button type="submit" className="rounded bg-slate-900 px-2.5 py-1 text-white">
                    Salvar
                  </button>
                </form>
                {webhooks.map((w) => (
                  <div key={w.id} className="flex items-center justify-between gap-2 rounded border border-slate-200 p-2">
                    <span className="truncate">{w.url}</span>
                    <code>{w.status}</code>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        )}

        {devModeAvailable && (
          <Card className="border-dashed border-slate-300 bg-white">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">Ferramentas Locais de Teste (Dev — desabilitadas em produção)</CardTitle>
                  <CardDescription className="text-xs">
                    Permite processar a Outbox manualmente e inspecionar links/OTPs capturados sem SMTP real e sem expor segredos em logs.
                  </CardDescription>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const r = await fetch("/api/v1/dev/process-outbox", { method: "POST" });
                    const d = (await r.json()) as { claimed?: number; processed?: number; failed?: number; message?: string };
                    if (r.ok) {
                      setNotice(`Outbox processada: claimed=${d.claimed ?? 0}, processed=${d.processed ?? 0}, failed=${d.failed ?? 0}`);
                      await loadAll();
                      if (selectedEnv) await openEnvelope(selectedEnv.id);
                    } else {
                      setError(d.message ?? "Erro ao processar Outbox.");
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Processar Outbox (Dev)
                </button>
              </div>
            </CardHeader>
            {devEmails.length > 0 && (
              <CardContent className="space-y-2 text-xs">
                <p className="font-semibold text-slate-700">Caixa de E-mails de Teste ({devEmails.length})</p>
                <div className="max-h-56 space-y-2 overflow-y-auto">
                  {devEmails.slice(0, 10).map((m) => (
                    <div key={m.id} className="rounded border border-slate-200 bg-slate-50 p-2">
                      <div className="flex justify-between font-medium text-slate-800">
                        <span>{m.template} → {m.to}</span>
                        <span className="text-slate-500">{m.sentAt.slice(11, 19)}Z</span>
                      </div>
                      <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-slate-700">{m.text}</pre>
                    </div>
                  ))}
                </div>
              </CardContent>
            )}
          </Card>
        )}
      </main>
    </div>
  );
}
