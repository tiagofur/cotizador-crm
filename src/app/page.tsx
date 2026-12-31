'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useAppStore } from '@/lib/store';
import { useSession, homeForRole, hardRedirectToLogin } from '@/lib/use-session';
import type { UserRole } from '@/lib/types';
import { USER_ROLE_LABELS } from '@/lib/types';
import DashboardTab from '@/components/tabs/DashboardTab';
import FurnitureTab from '@/components/tabs/FurnitureTab';
import CatalogTab from '@/components/tabs/CatalogTab';
import QuoterTab from '@/components/tabs/QuoterTab';
import MaquilaTab from '@/components/tabs/MaquilaTab';
import OptimizationTab from '@/components/tabs/OptimizationTab';
import QuotesTab from '@/components/tabs/QuotesTab';
import PaymentsTab from '@/components/tabs/PaymentsTab';
import AftersalesTab from '@/components/tabs/AftersalesTab';
import ClientsTab from '@/components/tabs/ClientsTab';
import DistributorsTab from '@/components/tabs/DistributorsTab';
import SettingsTab from '@/components/tabs/SettingsTab';
import ChangePasswordDialog from '@/components/account/change-password-dialog';
import { Toaster } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import {
  LayoutDashboard,
  Armchair,
  Boxes,
  Calculator,
  Scissors,
  Layers,
  FileText,
  Banknote,
  LifeBuoy,
  Users,
  Store,
  Settings2,
  Hammer,
  Loader2,
  LogOut,
  KeyRound,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { overdueFollowUps, stalledClients } from '@/lib/crm';
import { stalledThreshold } from '@/lib/store';

export type TabId = 'inicio' | 'muebles' | 'catalogo' | 'cotizador' | 'maquila' | 'optimizacion' | 'cotizaciones' | 'cobros' | 'posventa' | 'clientes' | 'distribuidores' | 'config';

export interface TabProps {
  onNavigate?: (tab: TabId, subTab?: string) => void;
  /** Sub-pestaña con la que arranca la pestaña (p. ej. «Seguimientos» del CRM desde Inicio) */
  initialSubTab?: string;
}

/* Solo los roles internos usan esta pantalla; el portal (CLIENTE y DISTRIBUIDOR) vive en /portal */
const INTERNAL_ROLES: UserRole[] = ['ADMIN', 'TIENDA'];

/* Orden lógico: trabajo diario primero; lo que se configura una vez (muebles,
   catálogo, parámetros) al final, tras el separador del nav. `roles` define
   quién la ve: TIENDA opera el día a día; lo estructural es de ADMIN. */
const TABS: { id: TabId; label: string; icon: React.ElementType; roles: UserRole[] }[] = [
  { id: 'inicio', label: 'Inicio', icon: LayoutDashboard, roles: ['ADMIN', 'TIENDA'] },
  { id: 'cotizador', label: 'Cocinas', icon: Calculator, roles: ['ADMIN', 'TIENDA'] },
  { id: 'maquila', label: 'Maquila', icon: Scissors, roles: ['ADMIN', 'TIENDA'] },
  { id: 'optimizacion', label: 'Optimización', icon: Layers, roles: ['ADMIN', 'TIENDA'] },
  { id: 'cotizaciones', label: 'Cotizaciones', icon: FileText, roles: ['ADMIN', 'TIENDA'] },
  { id: 'cobros', label: 'Cobros', icon: Banknote, roles: ['ADMIN', 'TIENDA'] },
  { id: 'posventa', label: 'Posventa', icon: LifeBuoy, roles: ['ADMIN', 'TIENDA'] },
  { id: 'clientes', label: 'Clientes (CRM)', icon: Users, roles: ['ADMIN', 'TIENDA'] },
  { id: 'distribuidores', label: 'Distribuidores', icon: Store, roles: ['ADMIN', 'TIENDA'] },
  { id: 'muebles', label: 'Muebles', icon: Armchair, roles: ['ADMIN'] },
  { id: 'catalogo', label: 'Catálogo', icon: Boxes, roles: ['ADMIN'] },
  { id: 'config', label: 'Configuración', icon: Settings2, roles: ['ADMIN'] },
];

/* La pestaña va en la URL (#cotizaciones): al recargar o volver con el navegador se conserva.
   Se lee una sola vez al arrancar; si el rol no la permite, la pantalla cae a Inicio. */
function tabFromHash(): TabId | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.replace('#', '');
  return TABS.some((t) => t.id === hash) ? (hash as TabId) : null;
}

export default function Home() {
  const router = useRouter();
  const { user, loading: sessionLoading, error: sessionError } = useSession();
  const [pickedTab, setPickedTab] = useState<TabId>(() => tabFromHash() ?? 'inicio');
  const [activeSubTab, setActiveSubTab] = useState<string | undefined>(undefined);
  const [loggingOut, setLoggingOut] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const activeNavRef = useRef<HTMLButtonElement | null>(null);
  const fetchCatalog = useAppStore((s) => s.fetchCatalog);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const fetchClients = useAppStore((s) => s.fetchClients);
  const catalog = useAppStore((s) => s.catalog);
  const quotations = useAppStore((s) => s.quotations);
  const clients = useAppStore((s) => s.clients);

  // Solo ADMIN y TIENDA ven la app interna. Antes solo se excluye a CLIENTE, así que un
  // distribuidor que abría / veía el cascarón vacío con errores en vez de su portal.
  const isInternal = !!user && INTERNAL_ROLES.includes(user.role);
  const visibleTabs = TABS.filter((t) => !user || t.roles.includes(user.role));
  // Una pestaña pedida que el rol no ve (p. ej. #muebles siendo TIENDA) cae a Inicio
  const activeTab: TabId =
    !user || TABS.find((t) => t.id === pickedTab)?.roles.includes(user.role) ? pickedTab : 'inicio';

  useEffect(() => {
    if (activeTab !== 'inicio' || window.location.hash) {
      window.history.replaceState(null, '', `#${activeTab}`);
    }
    // En pantallas angostas el menú se desplaza: la pestaña activa siempre queda a la vista
    activeNavRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  const navigate = (tab: TabId, subTab?: string) => {
    setActiveSubTab(subTab);
    setPickedTab(tab);
  };

  useEffect(() => {
    if (sessionLoading || sessionError) return;
    if (!user) {
      router.replace('/login');
      const fallback = setTimeout(hardRedirectToLogin, 2500);
      return () => clearTimeout(fallback);
    } else if (!isInternal) {
      router.replace(homeForRole(user.role));
    }
  }, [sessionLoading, sessionError, user, isInternal, router]);

  useEffect(() => {
    if (!isInternal) return;
    fetchCatalog();
    fetchQuotations();
    fetchClients();
  }, [isInternal, fetchCatalog, fetchQuotations, fetchClients]);

  const overdueCount = overdueFollowUps(clients).length;
  const stalledCount = stalledClients(clients, stalledThreshold(catalog)).length;
  const solicitudesCount = quotations.filter((q) => q.status === 'SOLICITUD').length;
  // Ventas de distribuidores esperando revisión de la fábrica
  const porAprobarCount = quotations.filter((q) => q.status === 'POR_APROBAR').length;
  const alertTotal = overdueCount + stalledCount;

  /* Las ventas del portal pueden llegar mientras trabajas: refresco ligero cada 30 s
     y al volver a la pestaña, con un aviso cuando entra una nueva. */
  const prevPorAprobar = useRef<number | null>(null);
  useEffect(() => {
    const prev = prevPorAprobar.current;
    prevPorAprobar.current = porAprobarCount;
    if (prev !== null && porAprobarCount > prev) {
      const n = porAprobarCount - prev;
      toast.info(n === 1 ? 'Nueva venta de distribuidor por aprobar' : `${n} nuevas ventas de distribuidores por aprobar`, {
        description: 'Ábrelas desde la pestaña Distribuidores.',
      });
    }
  }, [porAprobarCount]);

  useEffect(() => {
    if (!isInternal) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchQuotations();
    };
    const id = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [isInternal, fetchQuotations]);

  useEffect(() => {
    if (!isInternal || alertTotal === 0) {
      document.title = 'Cotizador de Muebles';
      return;
    }
    if (overdueCount > 0 && stalledCount > 0) {
      document.title = `(${alertTotal}) Cotizador de Muebles`;
    } else if (overdueCount > 0) {
      document.title = `(${overdueCount} atrasados) Cotizador de Muebles`;
    } else {
      document.title = `(${stalledCount} sin contacto) Cotizador de Muebles`;
    }
  }, [isInternal, alertTotal, overdueCount, stalledCount]);

  const logout = async () => {
    setLoggingOut(true);
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST' });
      if (!res.ok) throw new Error();
      router.replace('/login');
    } catch {
      toast.error('No se pudo cerrar la sesión. Intenta de nuevo.');
    } finally {
      setLoggingOut(false);
    }
  };

  if (sessionError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-stone-50 px-6 text-center">
        <p className="text-sm text-stone-600">No se pudo comprobar tu sesión. Revisa la conexión e intenta de nuevo.</p>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => window.location.reload()} className="bg-brand-600 text-white hover:bg-brand-700">
            Reintentar
          </Button>
          <Button size="sm" variant="outline" onClick={hardRedirectToLogin}>
            Ir a iniciar sesión
          </Button>
        </div>
      </div>
    );
  }

  if (sessionLoading || !user || !isInternal) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50">
        <Loader2 className="w-6 h-6 animate-spin text-stone-400" aria-label="Cargando" />
      </div>
    );
  }

  const renderTab = () => {
    const props: TabProps = { onNavigate: navigate, initialSubTab: activeSubTab };
    const allowed = (id: TabId) => visibleTabs.some((t) => t.id === id);
    switch (activeTab) {
      case 'inicio':
        return <DashboardTab {...props} />;
      case 'cotizador':
        return <QuoterTab {...props} />;
      case 'maquila':
        return <MaquilaTab {...props} />;
      case 'optimizacion':
        return <OptimizationTab {...props} />;
      case 'cotizaciones':
        return <QuotesTab {...props} />;
      case 'cobros':
        return <PaymentsTab {...props} />;
      case 'posventa':
        return <AftersalesTab {...props} />;
      case 'clientes':
        return <ClientsTab {...props} />;
      case 'distribuidores':
        return <DistributorsTab {...props} />;
      case 'muebles':
        return allowed('muebles') ? <FurnitureTab {...props} /> : null;
      case 'catalogo':
        return allowed('catalogo') ? <CatalogTab {...props} /> : null;
      case 'config':
        return allowed('config') ? <SettingsTab {...props} /> : null;
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Toaster richColors position="bottom-right" />

      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-stone-200">
        <div className="max-w-7xl mx-auto px-4">
          <div className="flex items-center gap-3 h-14">
            <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-amber-600 text-white shrink-0">
              <Hammer className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold leading-tight truncate">
                {catalog?.settings.companyName || 'Cotizador de Muebles'}
              </h1>
              <p className="text-[11px] sm:text-xs text-stone-500 leading-tight hidden sm:block">
                Despieces · Herrajes · Cotizaciones · Producción
              </p>
            </div>
            <div className="ml-auto flex items-center gap-2 text-xs text-stone-500">
              <span className="hidden md:inline rounded-full bg-stone-100 px-2.5 py-1">
                {catalog ? catalog.furniture.filter((f) => f.active).length : '—'} muebles
              </span>
              <span className="hidden md:inline rounded-full bg-stone-100 px-2.5 py-1">
                {quotations.length} cotizaci{quotations.length === 1 ? 'ón' : 'ones'}
              </span>
              <span
                className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-1 text-amber-800"
                title={`${user.name} · ${USER_ROLE_LABELS[user.role]}`}
              >
                <span className="font-semibold truncate max-w-[10rem]">{user.name}</span>
                <span className="text-amber-600/80">·</span>
                <span className="text-amber-700">{USER_ROLE_LABELS[user.role]}</span>
              </span>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setPasswordOpen(true)}
                title="Cambiar contraseña"
                aria-label="Cambiar contraseña"
                className="h-8 w-8 text-stone-500 hover:text-stone-800"
              >
                <KeyRound className="w-4 h-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={logout}
                disabled={loggingOut}
                title="Cerrar sesión"
                aria-label="Cerrar sesión"
                className="h-8 w-8 text-stone-500 hover:text-stone-800"
              >
                {loggingOut ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
              </Button>
              <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
            </div>
          </div>
          <nav aria-label="Navegación principal" className="flex gap-1 overflow-x-auto no-scrollbar -mb-px pb-0">
            {visibleTabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              const badge =
                t.id === 'clientes'
                  ? overdueCount > 0
                    ? { value: overdueCount, title: `${overdueCount} seguimiento(s) atrasado(s)`, cls: 'bg-red-500 text-white' }
                    : stalledCount > 0
                      ? { value: stalledCount, title: `${stalledCount} cliente(s) sin contacto`, cls: 'bg-orange-500 text-white' }
                      : null
                  : t.id === 'distribuidores' && porAprobarCount > 0
                    ? { value: porAprobarCount, title: `${porAprobarCount} venta(s) de distribuidores por aprobar`, cls: 'bg-violet-500 text-white' }
                    : t.id === 'cotizaciones' && solicitudesCount > 0
                      ? { value: solicitudesCount, title: `${solicitudesCount} solicitud(es) del portal por atender`, cls: 'bg-indigo-500 text-white' }
                      : null;
              return (
                <Fragment key={t.id}>
                  {t.id === 'muebles' && (
                    <span
                      aria-hidden="true"
                      className="mx-1.5 h-6 w-px shrink-0 self-center bg-stone-200"
                    />
                  )}
                  <button
                    type="button"
                    ref={active ? activeNavRef : undefined}
                    onClick={() => navigate(t.id)}
                    aria-current={active ? 'page' : undefined}
                    aria-label={badge ? `${t.label}, ${badge.title}` : undefined}
                    title={badge?.title}
                    className={cn(
                      'flex items-center gap-1.5 px-3 sm:px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded-t-md shrink-0',
                      active
                        ? 'border-amber-600 text-amber-700 bg-amber-50/60'
                        : 'border-transparent text-stone-500 hover:text-stone-800 hover:bg-stone-50'
                    )}
                  >
                    <Icon className="w-4 h-4" />
                    {t.label}
                    {badge && badge.value > 0 && (
                      <span
                        className={cn(
                          'ml-0.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold leading-5',
                          badge.cls
                        )}
                      >
                        {badge.value > 99 ? '99+' : badge.value}
                      </span>
                    )}
                  </button>
                </Fragment>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 py-6">{renderTab()}</main>

      <footer className="mt-auto bg-white border-t border-stone-200">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-1 text-xs text-stone-500">
          <span>
            {catalog?.settings.companyName || 'Cotizador de Muebles'} · Precios en MXN · IVA {((catalog?.settings.ivaRate ?? 0.16) * 100).toFixed(0)}%
          </span>
          <span>Datos persistidos localmente · Factor de venta {catalog?.settings.saleFactor ?? 6.7}</span>
        </div>
      </footer>
    </div>
  );
}
