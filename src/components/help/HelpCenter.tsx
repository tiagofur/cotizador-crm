'use client';

import './manual.css';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  BookOpen,
  Bot,
  ChevronRight,
  Lightbulb,
  Loader2,
  Menu,
  Printer,
  Search,
  X,
} from 'lucide-react';
import { useSession, homeForRole } from '@/lib/use-session';
import {
  HELP_CHAPTERS,
  HELP_GROUP_LABELS,
  HELP_GROUP_ORDER,
  highlightRanges,
  searchHelpManual,
  type HelpChapter,
  type HelpSearchMatch,
} from '@/lib/help/manual-content';
import { McpHelpArea } from '@/components/help/McpHelpArea';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

type HelpArea = 'manual' | 'mcp';

function HighlightedText({ text, query }: { text: string; query: string }) {
  const parts = highlightRanges(text, query);
  return (
    <>
      {parts.map((part, idx) =>
        part.match ? (
          <mark key={idx} className="help-mark">
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        )
      )}
    </>
  );
}

function readHelpLocation(): { area: HelpArea; cap: string; hash: string } {
  if (typeof window === 'undefined') return { area: 'manual', cap: 'inicio', hash: '' };
  const params = new URLSearchParams(window.location.search);
  const area: HelpArea = params.get('area') === 'mcp' ? 'mcp' : 'manual';
  const cap = params.get('cap')?.trim() || 'inicio';
  const hash = window.location.hash.replace(/^#/, '').trim();
  return { area, cap, hash };
}

function pushHelpLocation(area: HelpArea, cap: string, hash = '') {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams();
  if (area === 'mcp') {
    params.set('area', 'mcp');
  } else {
    params.set('cap', cap);
  }
  const suffix = hash ? `#${hash}` : '';
  const next = `/ayuda?${params.toString()}${suffix}`;
  window.history.replaceState(null, '', next);
}

export default function HelpCenter() {
  const router = useRouter();
  const { user, loading: sessionLoading, error: sessionError } = useSession();

  const [area, setArea] = useState<HelpArea>(() => readHelpLocation().area);
  const [chapterId, setChapterId] = useState<string>(() => readHelpLocation().cap);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeHighlight, setActiveHighlight] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isInternal = Boolean(user && (user.role === 'ADMIN' || user.role === 'TIENDA'));

  useEffect(() => {
    if (sessionLoading || sessionError) return;
    if (!user) {
      router.replace('/login');
    } else if (!isInternal) {
      router.replace(homeForRole(user.role));
    }
  }, [sessionLoading, sessionError, user, isInternal, router]);

  // Sync on browser back/forward
  useEffect(() => {
    const onPop = () => {
      const loc = readHelpLocation();
      setArea(loc.area);
      setChapterId(loc.cap);
      if (loc.hash) {
        requestAnimationFrame(() => {
          document.getElementById(loc.hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Scroll to initial URL hash after content mounts
  useEffect(() => {
    if (!isInternal) return;
    const { hash } = readHelpLocation();
    if (!hash) return;
    const timer = window.setTimeout(() => {
      document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [isInternal]);

  const visibleChapters: HelpChapter[] = useMemo(() => {
    if (!user) return [];
    return user.role === 'ADMIN'
      ? HELP_CHAPTERS
      : HELP_CHAPTERS.filter((ch) => !ch.adminOnly);
  }, [user]);

  const activeChapter = useMemo(() => {
    if (visibleChapters.length === 0) return null;
    return visibleChapters.find((c) => c.id === chapterId) ?? visibleChapters[0];
  }, [visibleChapters, chapterId]);

  const searchResults = useMemo(
    () => searchHelpManual(searchQuery, visibleChapters),
    [searchQuery, visibleChapters]
  );

  const selectChapter = (id: string, sectionId?: string) => {
    setArea('manual');
    setChapterId(id);
    setMobileMenuOpen(false);
    pushHelpLocation('manual', id, sectionId);
    if (sectionId) {
      window.setTimeout(() => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const selectArea = (nextArea: HelpArea) => {
    setArea(nextArea);
    setMobileMenuOpen(false);
    pushHelpLocation(nextArea, activeChapter?.id ?? 'inicio');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectSearchMatch = (match: HelpSearchMatch) => {
    setActiveHighlight(searchQuery);
    setSearchQuery('');
    selectChapter(match.chapterId, match.sectionId);
  };

  const renderChapterNav = () => (
    <nav aria-label="Capítulos del manual" className="space-y-4 py-2">
      {HELP_GROUP_ORDER.map((group) => {
        const items = visibleChapters.filter((ch) => ch.group === group);
        if (items.length === 0) return null;
        return (
          <div key={group} className="space-y-1">
            <p className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
              {HELP_GROUP_LABELS[group]}
            </p>
            {items.map((ch) => {
              const selected = area === 'manual' && activeChapter?.id === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => selectChapter(ch.id)}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors',
                    selected
                      ? 'bg-amber-50 text-amber-900 border border-amber-200'
                      : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 border border-transparent'
                  )}
                >
                  <span className="truncate">{ch.title}</span>
                  {selected && <ChevronRight className="h-3.5 w-3.5 text-amber-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  if (sessionLoading || !user || !isInternal) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50">
        <Loader2 className="h-6 w-6 animate-spin text-amber-600" aria-label="Cargando ayuda" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-50 flex flex-col">
      {/* Header */}
      <header className="help-no-print sticky top-0 z-40 border-b border-stone-200 bg-white/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 h-14 flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="lg:hidden h-8 w-8 text-stone-600"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Abrir índice del manual"
          >
            <Menu className="h-5 w-5" />
          </Button>

          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 hover:text-stone-900 shrink-0"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Volver al sistema</span>
          </Link>

          <div className="h-5 w-px bg-stone-200 hidden sm:block" />

          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="h-4 w-4 text-amber-600 shrink-0" aria-hidden />
            <h1 className="text-sm sm:text-base font-bold text-stone-900 truncate">
              Centro de Ayuda
            </h1>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <div className="hidden md:flex rounded-lg bg-stone-100 p-1 gap-1">
              <button
                type="button"
                onClick={() => selectArea('manual')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
                  area === 'manual' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
                )}
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden />
                Manual del sistema
              </button>
              <button
                type="button"
                onClick={() => selectArea('mcp')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
                  area === 'mcp' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
                )}
              >
                <Bot className="h-3.5 w-3.5" aria-hidden />
                Asistente IA (MCP)
              </button>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs gap-1.5 bg-white"
              onClick={() => window.print()}
            >
              <Printer className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden sm:inline">Imprimir</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Mobile Drawer */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="w-72 p-4 overflow-y-auto">
          <SheetHeader className="pb-3 border-b border-stone-200">
            <SheetTitle className="text-sm font-bold">Índice de Ayuda</SheetTitle>
          </SheetHeader>
          <div className="flex flex-col gap-1.5 py-3 border-b border-stone-200">
            <Button
              type="button"
              variant={area === 'manual' ? 'default' : 'outline'}
              size="sm"
              className={cn('justify-start h-8 text-xs', area === 'manual' && 'bg-amber-600 hover:bg-amber-700')}
              onClick={() => selectArea('manual')}
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden />
              Manual del sistema
            </Button>
            <Button
              type="button"
              variant={area === 'mcp' ? 'default' : 'outline'}
              size="sm"
              className={cn('justify-start h-8 text-xs', area === 'mcp' && 'bg-amber-600 hover:bg-amber-700')}
              onClick={() => selectArea('mcp')}
            >
              <Bot className="h-3.5 w-3.5" aria-hidden />
              Asistente IA (MCP)
            </Button>
          </div>
          {renderChapterNav()}
        </SheetContent>
      </Sheet>

      {/* Search & Main Grid */}
      <div className="help-shell mx-auto w-full max-w-7xl px-4 py-6 flex flex-col lg:flex-row gap-6 flex-1">
        {/* Desktop Sidebar */}
        <aside className="help-no-print hidden lg:block w-64 shrink-0">
          <div className="sticky top-20 space-y-3">
            <div className="rounded-xl border border-stone-200 bg-white p-3">
              {renderChapterNav()}
            </div>
          </div>
        </aside>

        <main className="flex-1 min-w-0 space-y-5">
          {/* Mobile area switcher */}
          <div className="help-no-print flex md:hidden rounded-lg bg-stone-100 p-1 gap-1 w-full">
            <button
              type="button"
              onClick={() => selectArea('manual')}
              className={cn(
                'flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                area === 'manual' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500'
              )}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Manual
            </button>
            <button
              type="button"
              onClick={() => selectArea('mcp')}
              className={cn(
                'flex-1 inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                area === 'mcp' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500'
              )}
            >
              <Bot className="h-3.5 w-3.5" />
              Asistente IA (MCP)
            </button>
          </div>

          {/* Accent-insensitive Search Bar */}
          <div className="help-no-print relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400 pointer-events-none" aria-hidden />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar en el manual (sin acentos, ej. cotizacion, configuracion, garantia)…"
              aria-label="Buscar en el manual"
              className="pl-9 pr-9 h-10 bg-white border-stone-200 shadow-xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
                aria-label="Limpiar búsqueda"
              >
                <X className="h-4 w-4" />
              </button>
            )}

            {searchQuery.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-11 z-30 rounded-xl border border-stone-200 bg-white shadow-lg max-h-80 overflow-y-auto p-2 space-y-1">
                {searchResults.length === 0 ? (
                  <p className="py-4 text-center text-xs text-stone-500">
                    Sin coincidencias para «{searchQuery}».
                  </p>
                ) : (
                  searchResults.map((m) => (
                    <button
                      key={`${m.chapterId}-${m.sectionId}`}
                      type="button"
                      onClick={() => handleSelectSearchMatch(m)}
                      className="w-full rounded-lg p-2.5 text-left hover:bg-amber-50 transition-colors"
                    >
                      <div className="flex items-center gap-2 text-xs">
                        <Badge variant="outline" className="text-[10px] border-amber-200 bg-amber-50 text-amber-800">
                          {m.chapterTitle}
                        </Badge>
                        <span className="font-semibold text-stone-900">
                          <HighlightedText text={m.sectionTitle} query={searchQuery} />
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-stone-600 line-clamp-2">
                        <HighlightedText text={m.snippet} query={searchQuery} />
                      </p>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {activeHighlight && area === 'manual' && (
            <div className="help-no-print flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
              <span>
                Resaltando coincidencias para <strong>«{activeHighlight}»</strong>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-amber-900 hover:bg-amber-100"
                onClick={() => setActiveHighlight('')}
              >
                Quitar resaltado
              </Button>
            </div>
          )}

          {area === 'mcp' ? (
            <McpHelpArea />
          ) : activeChapter ? (
            <article className="space-y-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="bg-stone-200/70 text-stone-700 text-[11px]">
                    {HELP_GROUP_LABELS[activeChapter.group]}
                  </Badge>
                  {activeChapter.adminOnly && (
                    <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800 text-[11px]">
                      Solo ADMIN
                    </Badge>
                  )}
                </div>
                <h2 className="text-2xl font-bold text-stone-900">
                  <HighlightedText text={activeChapter.title} query={activeHighlight} />
                </h2>
                <p className="text-sm text-stone-600 leading-relaxed max-w-3xl">
                  <HighlightedText text={activeChapter.summary} query={activeHighlight} />
                </p>

                {activeChapter.sections.length > 1 && (
                  <div className="help-no-print flex flex-wrap gap-1.5 pt-2">
                    {activeChapter.sections.map((sec) => (
                      <a
                        key={sec.id}
                        href={`#${sec.id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          pushHelpLocation('manual', activeChapter.id, sec.id);
                          document.getElementById(sec.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }}
                        className="rounded-full border border-stone-200 bg-white px-3 py-1 text-xs text-stone-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900 transition-colors"
                      >
                        {sec.title}
                      </a>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-4">
                {activeChapter.sections.map((sec) => (
                  <Card key={sec.id} id={sec.id} className="help-section-card">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base text-stone-900">
                        <HighlightedText text={sec.title} query={activeHighlight} />
                      </CardTitle>
                      <CardDescription className="text-sm text-stone-600 leading-relaxed">
                        <HighlightedText text={sec.summary} query={activeHighlight} />
                      </CardDescription>
                    </CardHeader>
                    {(sec.steps?.length || sec.tips?.length) && (
                      <CardContent className="space-y-3 text-sm text-stone-700">
                        {sec.steps && sec.steps.length > 0 && (
                          <ol className="list-decimal pl-5 space-y-1.5 text-sm leading-relaxed">
                            {sec.steps.map((step, i) => (
                              <li key={i}>
                                <HighlightedText text={step} query={activeHighlight} />
                              </li>
                            ))}
                          </ol>
                        )}
                        {sec.tips && sec.tips.length > 0 && (
                          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-1 text-xs text-amber-950">
                            <p className="font-semibold flex items-center gap-1.5">
                              <Lightbulb className="h-3.5 w-3.5 text-amber-600" aria-hidden />
                              Consejo
                            </p>
                            {sec.tips.map((tip, i) => (
                              <p key={i} className="leading-relaxed">
                                <HighlightedText text={tip} query={activeHighlight} />
                              </p>
                            ))}
                          </div>
                        )}
                      </CardContent>
                    )}
                  </Card>
                ))}
              </div>
            </article>
          ) : null}
        </main>
      </div>
    </div>
  );
}
