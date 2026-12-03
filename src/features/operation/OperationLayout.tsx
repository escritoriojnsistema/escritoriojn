import { PresenceControl } from '../documentCommercial/DocumentPresenceProvider';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Landmark,
  ShieldCheck,
  Download,
  FileText,
  House,
  UsersRound,
  CircleUserRound,
  History,
  Archive,
  LogOut,
  Menu,
  X,
  ClipboardList,
  Paperclip,
  ClipboardCheck,
  Bell,
  Wallet,
  Banknote,
  Zap,
  ChartColumn,
  Settings,
  BriefcaseBusiness,
  LandPlot,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { paths, normalizePathname } from '../../app/routes';
import type { AccessContext } from '../../../shared/access';
import { NotificationBell } from '../notifications/NotificationBell';
import { Brand } from '../../ui/Brand';
import { useAuth } from '../auth/AuthProvider';
import {
  operationNavigation,
  mobileOperationNavigation,
  operationRoleNames,
  operationSectionKey,
  operationSectionNavigation,
} from './navigation';
import { OperationBack, splitOperationReturn } from './OperationBack';
import { CrossLink } from './CrossLink';
import {
  clearCrossNavigationTrail,
  extractOriginFromLocationState,
  navigateToReturnTarget,
  rememberReturnStackForKey,
  resolveEffectiveReturnTarget,
} from './navigationHistory';
import { extractReturnStack } from '../../../shared/navigationReturn';
import './operation.css';
import { useInstallPrompt } from '../pwa/useInstallPrompt';
import { InfoTrigger } from '../privacy/InfoTrigger';

const icons = {
  paymentsConfig: Landmark,
  securityBackup: ShieldCheck,
  categories: ClipboardList,
  access: Settings,
  privacy: CircleUserRound,
  legal: ShieldCheck,
  rural: LandPlot,
  settings: Settings,
  catalog: FileText,
  portalDocuments: FileText,
  documents: FileText,
  templates: FileText,
  quick: Zap,
  reports: ChartColumn,
  expenses: Banknote,
  payments: Wallet,
  cash: Banknote,
  charges: Wallet,
  home: House,
  checklists: ClipboardCheck,
  notifications: Bell,
  requests: ClipboardList,
  attachments: Paperclip,
  customers: UsersRound,
  services: BriefcaseBusiness,
  team: UsersRound,
  audit: History,
  archives: Archive,
  account: CircleUserRound,
};

export function OperationLayout({
  client = false,
  busy = false,
  viewportLock = false,
  contextActions,
  office,
  children,
}: {
  client?: boolean;
  busy?: boolean;
  viewportLock?: boolean;
  contextActions?: ReactNode;
  office?: string;
  children: ReactNode;
}) {
  const auth = useAuth();
  const { installed } = useInstallPrompt();
  const items = operationNavigation(auth.contexts, client);
  const contextual = splitOperationReturn(contextActions);
  const home = items[0].path;
  const account = client ? paths.clientAccount : paths.account;
  const location = useLocation();
  const navigate = useNavigate();
  const { pathname } = location;
  const portal = client ? 'client' : 'team';
  const normalizedPath = normalizePathname(pathname);
  const isHome = normalizedPath === home;
  const sectionKey = operationSectionKey(pathname);
  const sectionItems = operationSectionNavigation(auth.contexts, client, pathname);
  const returnTarget = resolveEffectiveReturnTarget(
    location.key,
    location.state,
    portal,
    auth.contexts,
    pathname,
  );
  const preservedReturnStack =
    extractReturnStack(location.state, portal).length > 0
      ? extractReturnStack(location.state, portal)
      : returnTarget
        ? [...returnTarget.remaining_stack, returnTarget.target]
        : [];
  const currentOriginMeta = extractOriginFromLocationState(
    location.state,
    office,
    location.search,
  );
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    rememberReturnStackForKey(location.key, location.state, portal);
  }, [location.key, location.state, portal]);

  function closeMenu() {
    drawer.current?.close();
  }

  useEffect(() => {
    const dialog = drawer.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, [open]);

  useEffect(() => {
    drawer.current?.close();
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const resize = () => {
      const button = menuButton.current;
      if (button && getComputedStyle(button).display === 'none') drawer.current?.close();
      else if (button && !button.getClientRects().length) drawer.current?.close();
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [open]);

  async function logout() {
    if (leaving || busy) return;
    setLeaving(true);
    setError('');
    try {
      if (!(await auth.logout())) setError('Não foi possível sair. Tente novamente.');
    } catch {
      setError('Não foi possível sair. Tente novamente.');
    } finally {
      setLeaving(false);
    }
  }

  function navigation(label: string, mobile = false) {
    return (
      <nav aria-label={label} className={mobile ? 'operation-mobile-nav' : 'operation-navigation'}>
        {(mobile ? mobileOperationNavigation(items) : items).map(item => {
          const Icon = icons[item.key];
          return (
            <Link
              key={item.key}
              to={item.path}
              state={null}
              aria-current={
                sectionKey === item.key || normalizedPath === item.path ? 'page' : undefined
              }
              aria-disabled={busy || undefined}
              onClick={event => {
                if (busy) {
                  event.preventDefault();
                  return;
                }
                clearCrossNavigationTrail();
                closeMenu();
              }}
            >
              <Icon size={mobile ? 20 : 19} aria-hidden="true" />
              <span>
                {mobile && item.key === 'settings'
                  ? 'Ajustes'
                  : mobile && client && item.key === 'requests'
                    ? 'Solicitações'
                    : item.label}
              </span>
            </Link>
          );
        })}
      </nav>
    );
  }

  function exit() {
    return (
      <button className="operation-exit" disabled={leaving || busy} onClick={() => void logout()}>
        <LogOut size={17} aria-hidden="true" />
        <span>Sair da conta</span>
      </button>
    );
  }

  function installation() {
    return installed ? null : (
      <InfoTrigger className="pwa-menu-link" section="install" disabled={busy} onOpen={closeMenu}>
        <Download size={17} aria-hidden="true" />
        <span>Instalar aplicativo</span>
      </InfoTrigger>
    );
  }

  return (
    <div
      className={`operation-layout${isHome ? ' is-home-screen' : ''}${
        viewportLock && !isHome ? ' is-viewport-locked' : ''
      }`}
    >
      <aside className="operation-sidebar" aria-label="Navegação principal">
        <div className="operation-sidebar-top">
          <Brand light emblem="caduceus" to={home} />
          <p className="operation-area">{client ? 'Área do cliente' : 'Área da equipe'}</p>
          {navigation('Navegação da operação')}
          {contextActions && (
            <div className="operation-context-actions">{contextual.actions}</div>
          )}
        </div>
        <div className="operation-sidebar-bottom">
          {!client && <PresenceControl />}
          <div className="operation-sidebar-end">
            {installation()}
            {exit()}
            <p>Acesso individual e protegido.</p>
          </div>
        </div>
      </aside>

      <div className="operation-body">
        <header className="operation-mobile-bar" aria-label="Barra da conta">
          <Brand light emblem="caduceus" to={home} />
          <span className="operation-bar-title">
            {client ? 'Área do cliente' : 'Painel operacional'}
          </span>
          <div className="operation-header-actions">
            <NotificationBell client={client} />
            <CrossLink
              to={account}
              portal={portal}
              origin={currentOriginMeta}
              className="operation-icon-button operation-account-button"
              aria-label="Abrir conta"
              title="Conta"
            >
              <CircleUserRound size={20} aria-hidden="true" />
            </CrossLink>
            <button
              ref={menuButton}
              className="operation-icon-button operation-menu-trigger"
              aria-label="Abrir menu"
              aria-expanded={open}
              aria-controls="operation-menu"
              onClick={() => setOpen(true)}
            >
              <Menu size={22} aria-hidden="true" />
            </button>
          </div>
        </header>

        <main id="conteudo" className="operation-main">
          {sectionItems.length > 1 ? (
            <div className="operation-top-strip">
              <OperationBack
                pathname={pathname}
                contexts={auth.contexts}
                client={client}
                busy={busy}
                contextual={contextual.back}
                returnTarget={returnTarget}
                onReturnClick={target =>
                  navigateToReturnTarget(navigate, pathname, target)
                }
              />
              <nav
                className="operation-section-navigation"
                aria-label={`Áreas de ${
                  sectionKey === 'requests'
                    ? 'solicitações'
                    : sectionKey === 'customers'
                      ? 'clientes'
                      : 'serviços'
                }`}
              >
                {sectionItems.map(item => {
                  const Icon = icons[item.key];
                  const isCurrentSection = normalizedPath === item.path;
                  if (isCurrentSection) {
                    const nextSectionState: Record<string, unknown> = {};
                    if (office) nextSectionState.office_id = office;
                    if (preservedReturnStack.length > 0) {
                      nextSectionState.return_stack = preservedReturnStack;
                    }
                    return (
                      <Link
                        key={item.key}
                        to={item.path}
                        state={
                          Object.keys(nextSectionState).length > 0
                            ? nextSectionState
                            : undefined
                        }
                        aria-current="page"
                        aria-disabled={busy || undefined}
                        onClick={event => {
                          if (busy) event.preventDefault();
                        }}
                      >
                        <Icon size={16} aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                    );
                  }
                  return (
                    <CrossLink
                      key={item.key}
                      to={item.path}
                      portal={portal}
                      origin={currentOriginMeta}
                      state={office ? { office_id: office } : undefined}
                      aria-disabled={busy || undefined}
                      onClick={event => {
                        if (busy) event.preventDefault();
                      }}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{item.label}</span>
                    </CrossLink>
                  );
                })}
              </nav>
            </div>
          ) : (
            <OperationBack
              pathname={pathname}
              contexts={auth.contexts}
              client={client}
              busy={busy}
              contextual={contextual.back}
              returnTarget={returnTarget}
              onReturnClick={target =>
                navigateToReturnTarget(navigate, pathname, target)
              }
            />
          )}
          {error && !open && (
            <p role="alert" className="form-feedback error">
              {error}
            </p>
          )}
          {children}
        </main>
      </div>

      {navigation('Atalhos do aplicativo', true)}

      <dialog
        id="operation-menu"
        ref={drawer}
        className="operation-drawer"
        aria-label="Menu de navegação"
        onClose={() => {
          setOpen(false);
          menuButton.current?.focus();
        }}
        onClick={event => {
          if (event.target !== event.currentTarget) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < bounds.left ||
            event.clientX > bounds.right ||
            event.clientY < bounds.top ||
            event.clientY > bounds.bottom
          ) {
            closeMenu();
          }
        }}
      >
        <div className="operation-drawer-header">
          <Brand light emblem="caduceus" to={home} />
          <button
            className="operation-icon-button"
            aria-label="Fechar menu"
            onClick={closeMenu}
          >
            <X size={23} aria-hidden="true" />
          </button>
        </div>
        <p className="operation-area">{client ? 'Área do cliente' : 'Área da equipe'}</p>
        {navigation('Menu da operação')}
        {contextActions && (
          <div className="operation-context-actions" onClick={closeMenu}>
            {contextual.actions}
          </div>
        )}
        {error && open && (
          <p role="alert" className="form-feedback error">
            {error}
          </p>
        )}
        {!client && <PresenceControl />}
        <div className="operation-sidebar-end">
          {installation()}
          {exit()}
          <p>Acesso individual e protegido.</p>
        </div>
      </dialog>
    </div>
  );
}

export function OperationHeading({
  context,
  title,
  description,
  showRole = true,
  action,
}: {
  context: AccessContext;
  title: string;
  description?: string;
  showRole?: boolean;
  action?: ReactNode;
}) {
  return (
    <header className="operation-heading">
      <div>
        <p className="eyebrow">{context.office_name}</p>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {(showRole || action) && (
        <div className="operation-heading-aside">
          {showRole && <span className="operation-role">{operationRoleNames[context.role_code]}</span>}
          {action}
        </div>
      )}
    </header>
  );
}
