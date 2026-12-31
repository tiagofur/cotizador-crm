'use client';

import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { Bot, Check, Copy, ShieldCheck, Terminal, Wrench } from 'lucide-react';
import {
  MCP_CLIENTS,
  MCP_DISCOVERY_PATHS,
  MCP_ENDPOINT_PATH,
  MCP_SECURITY_POINTS,
  MCP_TOOL_GROUPS,
} from '@/lib/help/mcp-manual-data';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useState } from 'react';

const emptySubscribe = () => () => {};
const getOriginSnapshot = () => window.location.origin;
const getServerOriginSnapshot = () => 'https://crm.nahucocinas.mx';

export function McpHelpArea() {
  const origin = useSyncExternalStore(emptySubscribe, getOriginSnapshot, getServerOriginSnapshot);
  const mcpUrl = `${origin}${MCP_ENDPOINT_PATH}`;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = async (value: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success(`${label} copiado`);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      toast.error('No se pudo copiar al portapapeles');
    }
  };

  return (
    <div className="space-y-6">
      {/* Intro & Live Endpoint */}
      <Card className="help-section-card border-amber-200 bg-amber-50/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg text-stone-900">
            <Bot className="h-5 w-5 text-amber-600" aria-hidden />
            Asistente IA (MCP + OAuth 2.1)
          </CardTitle>
          <CardDescription className="text-stone-600">
            Conecta Claude, ChatGPT o Gemini directamente al sistema de Nahú Cocinas usando el endpoint
            embebido con 28 herramientas operativas y comerciales protegidas por OAuth 2.1 + PKCE.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-white p-3">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">
                URL del servidor MCP
              </p>
              <code className="block truncate text-sm font-semibold text-stone-900">{mcpUrl}</code>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="help-no-print h-8 gap-1.5"
              onClick={() => void copyText(mcpUrl, 'url', 'URL MCP')}
            >
              {copiedKey === 'url' ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              Copiar URL
            </Button>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] text-stone-500">
            <span className="font-medium text-stone-600">Rutas OAuth publicadas:</span>
            {MCP_DISCOVERY_PATHS.map((p) => (
              <code key={p} className="rounded bg-white px-1.5 py-0.5 border border-stone-200">
                {p}
              </code>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Setup Cards per Client */}
      <div className="grid gap-4 md:grid-cols-2">
        {MCP_CLIENTS.map((client) => {
          const cmd = client.commandTemplate?.replace('{{URL}}', mcpUrl);
          return (
            <Card key={client.id} className="help-section-card">
              <CardHeader className="pb-2">
                <CardTitle className="text-base text-stone-900">{client.name}</CardTitle>
                <CardDescription className="text-xs">{client.subtitle}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm text-stone-700">
                <ol className="list-decimal pl-5 space-y-1.5 text-xs leading-relaxed">
                  {client.steps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
                {cmd && (
                  <div className="rounded-lg border border-stone-200 bg-stone-900 text-stone-100 p-2.5 flex items-center gap-2">
                    <Terminal className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden />
                    <code className="text-[11px] flex-1 overflow-x-auto whitespace-nowrap">{cmd}</code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="help-no-print h-6 w-6 text-stone-300 hover:text-white hover:bg-stone-800 shrink-0"
                      onClick={() => void copyText(cmd, client.id, 'Comando')}
                      aria-label={`Copiar comando para ${client.name}`}
                    >
                      {copiedKey === client.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Security Model */}
      <Card className="help-section-card">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4 text-emerald-700" aria-hidden />
            Modelo de seguridad y trazabilidad
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2 sm:grid-cols-2 text-xs text-stone-700">
            {MCP_SECURITY_POINTS.map((point, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 p-2.5"
              >
                <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" aria-hidden />
                <span>{point}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {/* Tool Groups */}
      <div className="space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <Wrench className="h-4 w-4 text-amber-600" aria-hidden />
          Referencia rápida de las 28 herramientas
        </h3>
        <div className="grid gap-3 md:grid-cols-2">
          {MCP_TOOL_GROUPS.map((group) => (
            <Card key={group.title} className="help-section-card">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{group.title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {group.tools.map((tool) => (
                    <Badge
                      key={tool}
                      variant="secondary"
                      className="font-mono text-[11px] bg-stone-100 text-stone-800 border border-stone-200"
                    >
                      {tool}
                    </Badge>
                  ))}
                </div>
                <p className="text-xs italic text-stone-500 border-l-2 border-amber-300 pl-2.5">
                  Ejemplo: «{group.examplePrompt}»
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
