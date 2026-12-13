import { ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl items-center justify-center p-6">
      <Card className="w-full">
        <CardHeader>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <ShieldCheck className="h-4 w-4" />
            <span>StackInfra Sign</span>
          </div>
          <CardTitle className="text-2xl">StackSign — Fase 0 (Scaffold)</CardTitle>
          <CardDescription>
            Monólito modular inicializado conforme os contratos em <code>docs/</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            API base prevista: <code>/api/v1</code>
          </p>
          <p>
            Healthcheck disponível em: <code>/api/v1/health</code>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
