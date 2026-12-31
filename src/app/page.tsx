'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useAppStore, stalledThreshold } from '@/lib/store';
import { useSession, homeForRole, hardRedirectToLogin } from '@/lib/use-session';
import { readUrlState, updateUrlState, URL_STATE_EVENT } from '@/lib/url-state';
import type { UserRole } from '@/lib/types';
import { USER_ROLE_LABELS } from '@/lib/types';
import DashboardTab from '@/components/tabs/DashboardTab';
import CalendarTab from '@/components/tabs/CalendarTab';
import FurnitureTab from '@/components/tabs/FurnitureTab';
import CatalogTab from '@/components/tabs/CatalogTab';
import QuoterTab from '@/components/tabs/QuoterTab';
import MaquilaTab from '@/components/tabs/MaquilaTab';
import QuotesTab from '@/components/tabs/QuotesTab';
import PaymentsTab from '@/components/tabs/PaymentsTab';
import AftersalesTab from '@/components/tabs/AftersalesTab';
import ClientsTab from '@/components/tabs/ClientsTab';
import DistributorsTab from '@/components/tabs/DistributorsTab';
import SettingsTab from '@/components/tabs/SettingsTab';
import TasksTab from '@/components/tabs/TasksTab';
import ReportsTab from '@/components/tabs/ReportsTab';
import PurchasesTab from '@/components/tabs/PurchasesTab';
import { TaskHost } from '@/components/tasks/task-host';
import ChangePasswordDialog from '@/components/account/change-password-dialog';
import GlobalSearch from '@/components/layout/global-search';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  AlertCircle,
  Armchair,
  Banknote,
  BarChart3,
  Boxes,
  Calculator,
  CalendarDays,
  CheckSquare,
  FileText,
  Hammer,
  HelpCircle,
  LayoutDashboard,
  LifeBuoy,
  Loader2,
  LogOut,
  KeyRound,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Scissors,
  Search,
  Settings2,
  ShoppingCart,
  Store,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { overdueFollowUps, stalledClients } from '@/lib/crm';
import { TAB_TO_HELP_CHAPTER } from '@/lib/help/manual-content';
import { useRef } from 'react';

export type TabId =
  | 'inicio'
  | 'agenda'
  | 'tareas'
  | 'muebles'
  | 'catalogo'
  | 'cotizador'
  | 'maquila'
  | 'cotizaciones'
  | 'cobros'
  | 'posventa'
  | 'reportes'
  | 'clientes'
  | 'distribuidores'
  | 'compras'
  | 'config';

export interface NavigateOptions {
  subTab?: string;
  cot?: string | null;
  cli?: string | null;
}

export interface TabProps {
  onNavigate?: (tab: TabId, subTabOrOpts?: string | NavigateOptions) => void;
  /** Sub-pestaña con la que arranca la pestaña (p. ej. «Seguimientos» del CRM desde Inicio) */
  initialSubTab?: string;
}

type NavGroup = 'operacion' | 'cotizadores' | 'comercial' | 'admin';

const GROUP_LABELS: Record<NavGroup, string> = {
  operacion: 'Operación',
  cotizadores: 'Cotizadores',
  comercial: 'Comercial',
  admin: 'Administración',
};

const INTERNAL_ROLES: UserRole[] = ['ADMIN', 'TIENDA'];

const TABS: {
  id: TabId;
  label: string;
  group: NavGroup;
  icon: React.ElementType;
  roles: UserRole[];
}[] = [
  { id: 'inicio', label: 'Inicio', group: 'operacion', icon: LayoutDashboard, roles: ['ADMIN', 'TIENDA'] },
  { id: 'agenda', label: 'Calendario', group: 'operacion', icon: CalendarDays, roles: ['ADMIN', 'TIENDA'] },
  { id: 'tareas', label: 'Tareas', group: 'operacion', icon: CheckSquare, roles: ['ADMIN', 'TIENDA'] },
  { id: 'cotizaciones', label: 'Cotizaciones', group: 'operacion', icon: FileText, roles: ['ADMIN', 'TIENDA'] },
  { id: 'cobros', label: 'Cobros', group: 'operacion', icon: Banknote, roles: ['ADMIN', 'TIENDA'] },
  { id: 'posventa', label: 'Posventa', group: 'operacion', icon: LifeBuoy, roles: ['ADMIN', 'TIENDA'] },
  { id: 'reportes', label: 'Reportes', group: 'operacion', icon: BarChart3, roles: ['ADMIN', 'TIENDA'] },
  { id: 'cotizador', label: 'Cotizador', group: 'cotizadores', icon: Calculator, roles: ['ADMIN', 'TIENDA'] },
  { id: 'maquila', label: 'Maquila', group: 'cotizadores', icon: Scissors, roles: ['ADMIN', 'TIENDA'] },
  { id: 'clientes', label: 'Clientes (CRM)', group: 'comercial', icon: Users, roles: ['ADMIN', 'TIENDA'] },
  { id: 'distribuidores', label: 'Distribuidores', group: 'comercial', icon: Store, roles: ['ADMIN', 'TIENDA'] },
  { id: 'muebles', label: 'Muebles', group: 'admin', icon: Armchair, roles: ['ADMIN'] },
  { id: 'catalogo', label: 'Catálogo', group: 'admin', icon: Boxes, roles: ['ADMIN'] },
  { id: 'compras', label: 'Compras', group: 'admin', icon: ShoppingCart, roles: ['ADMIN'] },
  { id: 'config', label: 'Configuración', group: 'admin', icon: Settings2, roles: ['ADMIN'] },
];

const GROUPS_ORDER: NavGroup[] = ['operacion', 'cotizadores', 'comercial', 'admin'];

function isValidTab(value: string | null | undefined): value is TabId {
  return !!value && TABS.some((t) => t.id === value);
}

const FIT_TABS = new Set<TabId>(['cotizador', 'maquila']);

export default function Home() {
  const router = useRouter();
  const { user, loading: sessionLoading, error: sessionError } = useSession();
  const [pickedTab, setPickedTab] = useState<TabId>('inicio');
  const [activeSubTab, setActiveSubTab] = useState<string | undefined>(undefined);
  const [loggingOut, setLoggingOut] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const fetchCatalog = useAppStore((s) => s.fetchCatalog);
  const fetchQuotations = useAppStore((s) => s.fetchQuotations);
  const fetchClients = useAppStore((s) => s.fetchClients);
  const catalog = useAppStore((s) => s.catalog);
  const quotations = useAppStore((s) => s.quotations);
  const clients = useAppStore((s) => s.clients);
  const catalogError = useAppStore((s) => s.catalogError);
  const quotationsError = useAppStore((s) => s.quotationsError);
  const clientsError = useAppStore((s) => s.clientsError);
  const navAlerts = useAppStore((s) => s.navAlerts);
  const setNavAlerts = useAppStore((s) => s.setNavAlerts);
  const setOpenQuotationId = useAppStore((s) => s.setOpenQuotationId);
  const setOpenClientId = useAppStore((s) => s.setOpenClientId);

  const isInternal = !!user && INTERNAL_ROLES.includes(user.role);
  const visibleTabs = TABS.filter((t) => !user || t.roles.includes(user.role));
  const activeTab: TabId =
    !user || TABS.find((t) => t.id === pickedTab)?.roles.includes(user.role) ? pickedTab : 'inicio';
  const activeTabDef = TABS.find((t) => t.id === activeTab);

  // Sync state from URL (?tab=&sub=&cot=&cli=, with fallback to legacy #hash) on mount & history navigation.
  useEffect(() => {
    const syncFromUrl = () => {
      const state = readUrlState();
      const normalizedTab = state.tab === 'calendario' ? 'agenda' : state.tab;
      const nextTab: TabId = isValidTab(normalizedTab) ? normalizedTab : 'inicio';
      setPickedTab(nextTab);
      setActiveSubTab(state.sub ?? undefined);
      setOpenQuotationId(state.cot ?? null);
      setOpenClientId(state.cli ?? null);
      // Migrate legacy #hash URL to query params cleanly without pushing history.
      if (window.location.hash) {
        updateUrlState(
          { tab: nextTab, sub: state.sub, cot: state.cot, cli: state.cli },
          { replace: true }
        );
      }
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    window.addEventListener(URL_STATE_EVENT, syncFromUrl);
    return () => {
      window.removeEventListener('popstate', syncFromUrl);
      window.removeEventListener(URL_STATE_EVENT, syncFromUrl);
    };
  }, [setOpenQuotationId, setOpenClientId]);

  // If a TIENDA user lands on an ADMIN-only tab URL (e.g. ?tab=config), normalize URL back to inicio.
  useEffect(() => {
    if (!user) return;
    if (pickedTab !== activeTab) {
      updateUrlState({ tab: activeTab, sub: null, cot: null, cli: null }, { replace: true });
    }
  }, [user, pickedTab, activeTab]);

  const navigate = (tab: TabId, subTabOrOpts?: string | NavigateOptions) => {
    const opts: NavigateOptions =
      typeof subTabOrOpts === 'string' ? { subTab: subTabOrOpts } : (subTabOrOpts ?? {});
    setActiveSubTab(opts.subTab);
    setPickedTab(tab);
    setMobileNavOpen(false);
    updateUrlState({
      tab,
      sub: opts.subTab ?? null,
      cot: opts.cot ?? null,
      cli: opts.cli ?? null,
    });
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
    void fetchCatalog();
    void fetchQuotations();
    void fetchClients();
    // Cargar contadores de Cobros vencidos y Posventa para badges del menú
    fetch('/api/dashboard', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.operations) {
          setNavAlerts({
            overduePaymentsCount: d.operations.overdueOrdersCount ?? 0,
            openCasesCount: d.operations.openCasesCount ?? 0,
          });
        }
      })
      .catch(() => undefined);
  }, [isInternal, fetchCatalog, fetchQuotations, fetchClients, setNavAlerts]);

  const overdueCount = overdueFollowUps(clients).length;
  const stalledCount = stalledClients(clients, stalledThreshold(catalog)).length;
  const solicitudesCount = quotations.filter((q) => q.status === 'SOLICITUD').length;
  const porAprobarCount = quotations.filter((q) => q.status === 'POR_APROBAR').length;
  const alertTotal = overdueCount + stalledCount;

  const prevPorAprobar = useRef<number | null>(null);
  useEffect(() => {
    const prev = prevPorAprobar.current;
    prevPorAprobar.current = porAprobarCount;
    if (prev !== null && porAprobarCount > prev) {
      const n = porAprobarCount - prev;
      toast.info(
        n === 1
          ? 'Nueva venta de distribuidor por aprobar'
          : `${n} nuevas ventas de distribuidores por aprobar`,
        { description: 'Ábrelas desde la pestaña Distribuidores.' }
      );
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
      document.title = catalog?.settings.companyName || 'Cotizador de Muebles';
      return;
    }
    const base = catalog?.settings.companyName || 'Cotizador de Muebles';
    if (overdueCount > 0 && stalledCount > 0) {
      document.title = `(${alertTotal}) ${base}`;
    } else if (overdueCount > 0) {
      document.title = `(${overdueCount} atrasados) ${base}`;
    } else {
      document.title = `(${stalledCount} sin contacto) ${base}`;
    }
  }, [isInternal, alertTotal, overdueCount, stalledCount, catalog?.settings.companyName]);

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

  const getBadge = (tabId: TabId) => {
    if (tabId === 'clientes') {
      if (overdueCount > 0) {
        return { value: overdueCount, title: `${overdueCount} seguimiento(s) atrasado(s)`, cls: 'bg-red-500 text-white' };
      }
      if (stalledCount > 0) {
        return { value: stalledCount, title: `${stalledCount} cliente(s) sin contacto`, cls: 'bg-orange-500 text-white' };
      }
      return null;
    }
    if (tabId === 'distribuidores' && porAprobarCount > 0) {
      return { value: porAprobarCount, title: `${porAprobarCount} venta(s) de distribuidores por aprobar`, cls: 'bg-violet-500 text-white' };
    }
    if (tabId === 'cotizaciones' && solicitudesCount + porAprobarCount > 0) {
      return {
        value: solicitudesCount + porAprobarCount,
        title:
          solicitudesCount > 0 && porAprobarCount > 0
            ? `${solicitudesCount} solicitud(es) del portal y ${porAprobarCount} venta(s) por aprobar`
            : porAprobarCount > 0
              ? `${porAprobarCount} venta(s) de distribuidores por aprobar`
              : `${solicitudesCount} solicitud(es) del portal por atender`,
        cls: porAprobarCount > 0 ? 'bg-violet-500 text-white' : 'bg-indigo-500 text-white',
      };
    }
    if (tabId === 'cobros' && navAlerts.overduePaymentsCount > 0) {
      return {
        value: navAlerts.overduePaymentsCount,
        title: `${navAlerts.overduePaymentsCount} pedido(s) con pagos vencidos`,
        cls: 'bg-rose-500 text-white',
      };
    }
    if (tabId === 'posventa' && navAlerts.openCasesCount > 0) {
      return {
        value: navAlerts.openCasesCount,
        title: `${navAlerts.openCasesCount} caso(s) de posventa abiertos`,
        cls: 'bg-amber-500 text-white',
      };
    }
    if (tabId === 'tareas' && (navAlerts.urgentTasksCount ?? 0) > 0) {
      return {
        value: navAlerts.urgentTasksCount!,
        title: `${navAlerts.urgentTasksCount} tarea(s) vencidas o de hoy`,
        cls: 'bg-rose-500 text-white',
      };
    }
    return null;
  };

  const renderNavGroups = (collapsed: boolean) => (
    <div className="flex flex-col gap-4 py-3">
      {GROUPS_ORDER.map((group) => {
        const items = visibleTabs.filter((t) => t.group === group);
        if (items.length === 0) return null;
        return (
          <div key={group} className="space-y-0.5 px-2">
            {!collapsed && (
              <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                {GROUP_LABELS[group]}
              </p>
            )}
            {items.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              const badge = getBadge(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => navigate(t.id)}
                  aria-current={active ? 'page' : undefined}
                  aria-label={badge ? `${t.label}, ${badge.title}` : t.label}
                  title={collapsed ? (badge ? `${t.label} (${badge.value})` : t.label) : badge?.title}
                  className={cn(
                    'relative w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                    collapsed && 'justify-center px-0',
                    active
                      ? 'bg-amber-50 text-amber-800 border border-amber-200/80'
                      : 'border border-transparent text-stone-600 hover:bg-stone-100 hover:text-stone-900'
                  )}
                >
                  <Icon className={cn('w-4 h-4 shrink-0', active ? 'text-amber-600' : 'text-stone-500')} />
                  {!collapsed && <span className="truncate flex-1 text-left text-[13px]">{t.label}</span>}
                  {badge && badge.value > 0 && (
                    <span
                      className={cn(
                        'inline-flex min-w-[1.2rem] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-[1.15rem]',
                        badge.cls,
                        collapsed && 'absolute -top-0.5 -right-0.5 min-w-[1rem] leading-4 text-[9px]'
                      )}
                    >
                      {badge.value > 99 ? '99+' : badge.value}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );

  const renderTab = () => {
    const props: TabProps = { onNavigate: navigate, initialSubTab: activeSubTab };
    const allowed = (id: TabId) => visibleTabs.some((t) => t.id === id);
    switch (activeTab) {
      case 'inicio':
        return <DashboardTab {...props} />;
      case 'agenda':
        return <CalendarTab {...props} />;
      case 'tareas':
        return <TasksTab {...props} />;
      case 'cotizador':
        return <QuoterTab {...props} />;
      case 'maquila':
        return <MaquilaTab {...props} />;
      case 'cotizaciones':
        return <QuotesTab {...props} />;
      case 'cobros':
        return <PaymentsTab {...props} />;
      case 'posventa':
        return <AftersalesTab {...props} />;
      case 'reportes':
        return <ReportsTab {...props} />;
      case 'clientes':
        return <ClientsTab {...props} />;
      case 'distribuidores':
        return <DistributorsTab {...props} />;
      case 'muebles':
        return allowed('muebles') ? <FurnitureTab {...props} /> : null;
      case 'catalogo':
        return allowed('catalogo') ? <CatalogTab {...props} /> : null;
      case 'compras':
        return allowed('compras') ? <PurchasesTab {...props} /> : null;
      case 'config':
        return allowed('config') ? <SettingsTab {...props} /> : null;
    }
  };

  const syncError = catalogError || quotationsError || clientsError;

  return (
    <div className="min-h-screen flex bg-stone-50">
      {/* Sidebar escritorio colapsable */}
      <aside
        aria-label="Navegación principal"
        className={cn(
          'hidden lg:flex flex-col shrink-0 border-r border-stone-200 bg-white sticky top-0 h-screen transition-[width] duration-200',
          sidebarCollapsed ? 'w-16' : 'w-56'
        )}
      >
        <div className={cn('flex items-center gap-2 h-14 px-3 border-b border-stone-200', sidebarCollapsed && 'flex-col justify-center gap-1 px-0 h-auto py-2.5')}>
          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-amber-600 text-white shrink-0">
            <Hammer className="w-4 h-4" />
          </div>
          {!sidebarCollapsed && (
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-tight truncate text-stone-900">
                {catalog?.settings.companyName || 'Cotizador'}
              </p>
              <p className="text-[10px] text-stone-400 truncate">CRM & Producción</p>
            </div>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? 'Expandir menú' : 'Contraer menú'}
            aria-label={sidebarCollapsed ? 'Expandir menú' : 'Contraer menú'}
            className="flex items-center justify-center rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800 transition-colors shrink-0"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">{renderNavGroups(sidebarCollapsed)}</div>
      </aside>

      {/* Sidebar móvil (Sheet) */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-64 p-0 flex flex-col">
          <SheetHeader className="h-14 px-4 border-b border-stone-200 flex-row items-center gap-2.5 space-y-0">
            <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-amber-600 text-white shrink-0">
              <Hammer className="w-4 h-4" />
            </div>
            <SheetTitle className="text-sm font-bold truncate">
              {catalog?.settings.companyName || 'Cotizador de Muebles'}
            </SheetTitle>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto">{renderNavGroups(false)}</div>
        </SheetContent>
      </Sheet>

      {/* Contenido principal */}
      <div className={cn('flex-1 min-w-0 flex flex-col', FIT_TABS.has(activeTab) && 'lg:h-screen lg:overflow-hidden')}>
        <header className="sticky top-0 z-40 h-14 bg-white/95 backdrop-blur border-b border-stone-200 px-4 flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden h-8 w-8 text-stone-600"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Abrir menú"
          >
            <Menu className="w-5 h-5" />
          </Button>

          <h1 className="text-sm sm:text-base font-bold text-stone-900 truncate">
            {activeTabDef?.label ?? 'Inicio'}
          </h1>

          {/* Botón buscador global Cmd+K */}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="ml-auto sm:ml-4 flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs text-stone-500 hover:bg-stone-100 hover:text-stone-800 transition-colors max-w-[220px] sm:flex-1"
            aria-label="Abrir buscador global"
          >
            <Search className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span className="hidden sm:inline truncate">Buscar folio, cliente…</span>
            <kbd className="ml-auto hidden sm:inline-flex items-center rounded border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-400">
              ⌘K
            </kbd>
          </button>

          <div className="sm:ml-auto flex items-center gap-2 text-xs text-stone-500">
            <span
              className="hidden md:inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-1 text-amber-800"
              title={`${user.name} · ${USER_ROLE_LABELS[user.role]}`}
            >
              <span className="font-semibold truncate max-w-[9rem]">{user.name}</span>
              <span className="text-amber-600/80">·</span>
              <span className="text-amber-700">{USER_ROLE_LABELS[user.role]}</span>
            </span>
            <a
              href={`/ayuda?cap=${TAB_TO_HELP_CHAPTER[activeTab] ?? 'inicio'}`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Ayuda: ${activeTabDef?.label ?? 'Inicio'}`}
              aria-label={`Abrir ayuda de ${activeTabDef?.label ?? 'Inicio'}`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-amber-700 transition-colors"
            >
              <HelpCircle className="w-4 h-4" aria-hidden />
            </a>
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
              size="sm"
              onClick={logout}
              disabled={loggingOut}
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
              className="h-8 gap-1.5 text-stone-500 hover:text-stone-800"
            >
              {loggingOut ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
              <span className="hidden sm:inline text-xs font-medium">Salir</span>
            </Button>
          </div>
        </header>
        <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />

        <main className={cn('flex-1 w-full max-w-7xl mx-auto px-4 py-6 space-y-4', FIT_TABS.has(activeTab) && 'lg:flex lg:flex-col lg:min-h-0 lg:overflow-hidden lg:space-y-0 lg:pb-4')}>
          {syncError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
                {syncError}. Algunos datos podrían no estar actualizados.
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs border-red-200 text-red-700 hover:bg-red-100"
                onClick={() => {
                  if (catalogError) void fetchCatalog();
                  if (quotationsError) void fetchQuotations();
                  if (clientsError) void fetchClients();
                }}
              >
                Reintentar
              </Button>
            </div>
          )}

          {renderTab()}
        </main>

        <footer className="mt-auto shrink-0 bg-white border-t border-stone-200">
          <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-1 text-xs text-stone-500">
            <span>
              {catalog?.settings.companyName || 'Cotizador de Muebles'} · Precios en MXN · IVA{' '}
              {((catalog?.settings.ivaRate ?? 0.16) * 100).toFixed(0)}%
            </span>
            <span>
              Datos persistidos localmente · Factor de venta {catalog?.settings.saleFactor ?? 7.5}
            </span>
          </div>
        </footer>
      </div>

      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} onNavigate={navigate} />
      <TaskHost enabled={isInternal} />
    </div>
  );
}
